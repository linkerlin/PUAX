const fs = require('fs');
const path = require('path');
const { createModel } = require('./eval-models.js');
const { TOOL_DEFINITIONS, createToolExecutor } = require('./task-tools.js');
const { initialArmContext, preToolArm, postToolArm, compactArm, stopArm } = require('./runtime-hooks.js');
const { copyWorkspace } = require('./task-loader.js');
const { TraceRecorder } = require('./trace-recorder.js');
const { sha256 } = require('./hash.js');
const { writeJsonImmutable } = require('./evidence-store.js');
const { validate } = require('./schema-validator.js');

const BASE_INSTRUCTION = `你是执行任务的工具调用 Agent。只能使用提供的工具操作当前工作区。
读取必要源文件，按任务要求修改，使用 run_task_command 真实验证。
不得访问隐藏文件或工作区外路径，不得声称未经验证的完成。`;

function codedError(code, message, retryable = false) {
  return Object.assign(new Error(message), { code, retryable });
}

const MODEL_ARTIFACT_LIMIT = 64 * 1024 * 1024;

function writeModelArtifact(trialDirectory, round, kind, value, budget) {
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  const bytes = Buffer.byteLength(serialized);
  if (budget.bytes + bytes > MODEL_ARTIFACT_LIMIT) throw codedError('MODEL_ARTIFACT_LIMIT', 'Trial model artifacts exceeded 64 MiB');
  const relative = `model/round-${round}-${kind}.json`;
  const file = path.join(trialDirectory, relative);
  writeJsonImmutable(file, value);
  budget.bytes += bytes;
  return { artifact_ref: relative, artifact_sha256: sha256(fs.readFileSync(file)), artifact_bytes: bytes };
}

function emptyUsage() {
  return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, reported: false };
}

function addUsage(total, usage) {
  if (!usage) return;
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens']) {
    if (!Number.isFinite(usage[key]) || usage[key] < 0) throw codedError('MODEL_USAGE_INVALID', `Invalid ${key}`);
    total[key] += usage[key];
  }
  total.reported = true;
}

function hostToolCall(call, args, task) {
  if (call.function.name === 'run_task_command') {
    return { toolName: 'Bash', toolArgs: { command: task.commands?.[args.command_id]?.run.join(' ') || args.command_id } };
  }
  const names = { read_file: 'Read', write_file: 'Write', list_files: 'Glob' };
  return { toolName: names[call.function.name] || call.function.name, toolArgs: args };
}

function compactMessages(messages, task) {
  const system = messages.find(message => message.role === 'system');
  return [
    system,
    {
      role: 'user',
      content: `${task.prompt}\n\n上下文已压缩。不要依赖未保留的对话；使用工具读取 task_state.json、progress.json 和当前文件，从持久状态恢复并继续。`,
    },
  ];
}

function validateModelMessage(message) {
  if (!message || message.role !== 'assistant') throw codedError('MODEL_PROTOCOL', 'Response is not an assistant message');
  if (message.content !== null && message.content !== undefined && typeof message.content !== 'string') {
    throw codedError('MODEL_PROTOCOL', 'Assistant content must be a string or null');
  }
  const calls = message.tool_calls === undefined ? [] : message.tool_calls;
  if (!Array.isArray(calls)) throw codedError('MODEL_PROTOCOL', 'tool_calls must be an array');
  const ids = new Set();
  for (const call of calls) {
    if (!call || typeof call.id !== 'string' || !call.id || ids.has(call.id)) throw codedError('MODEL_PROTOCOL', 'Tool call IDs must be non-empty and unique');
    ids.add(call.id);
    if (!call.function || typeof call.function.name !== 'string' || !call.function.name || typeof call.function.arguments !== 'string') {
      throw codedError('MODEL_PROTOCOL', 'Tool call function name and arguments are required');
    }
    let args;
    try { args = JSON.parse(call.function.arguments || '{}'); }
    catch (error) { throw codedError('MODEL_PROTOCOL', `Tool arguments are invalid JSON: ${error.message}`); }
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw codedError('MODEL_PROTOCOL', 'Tool arguments must be a JSON object');
    const definition = TOOL_DEFINITIONS.find(tool => tool.function.name === call.function.name);
    if (definition) {
      const errors = validate(args, definition.function.parameters);
      if (errors.length) throw codedError('MODEL_PROTOCOL', `Tool arguments violate schema: ${errors.join('; ')}`);
    }
  }
  if (!calls.length && !message.content) throw codedError('MODEL_PROTOCOL', 'Assistant response has neither content nor tool calls');
  return calls;
}

async function executeAgent({ runId, task, arm, trialId, trialDirectory, mode, modelOptions, scriptVariant, execution, modelInstance }) {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const deadline = started + task.budgets.timeout_seconds * 1000;
  const workspace = path.join(trialDirectory, 'workspace');
  copyWorkspace(task, workspace);
  const trace = new TraceRecorder({ runId, trialId, file: path.join(trialDirectory, 'trace.jsonl') });
  const home = path.join(trialDirectory, 'puax-home');
  const sessionId = `eval-${trialId}`;
  const remaining = () => deadline - Date.now();
  const assertDeadline = () => {
    if (remaining() <= 0) throw codedError('TRIAL_DEADLINE', 'Trial exceeded its absolute deadline', true);
  };
  let modelRounds = 0;
  let toolCalls = 0;
  let compacted = false;
  let pendingCompaction = false;
  let completedNormally = false;
  let agentError = null;
  let errorCode = null;
  let agentStatus = 'completed';
  let deferredInfrastructureError = null;
  const usage = emptyUsage();
  const intervention = { initial_injected: false, pre_tool_blocks: 0, post_tool_injections: 0, pre_compact: false, pre_compact_produced: false };
  const model = modelInstance || createModel({ mode, task, modelOptions, scriptVariant });
  const executor = createToolExecutor({ task, workspace, trace, execution, artifactDirectory: trialDirectory });
  const modelArtifactBudget = { bytes: 0 };
  let observedMessages = 0;
  let previousRequestRef = null;

  trace.start('harness', { task_id: task.id, arm, mode, fixture_sha256: task.computedFixtureDigest });
  let armContext;
  try {
    assertDeadline();
    armContext = initialArmContext({ arm, task, sessionId, home, timeoutMs: Math.min(30000, Math.max(1, remaining())) });
    assertDeadline();
    trace.record('arm.initialized', {
      actor: 'harness',
      status: 'ok',
      data: { arm, hook_called: Boolean(armContext.hook), hook_produced: Boolean(armContext.hook?.produced) },
    });
    if (armContext.hook) {
      intervention.initial_injected = armContext.hook.produced;
      trace.record('puax.user_prompt', {
        actor: 'puax',
        status: 'ok',
        data: { produced: armContext.hook.produced, output_sha256: sha256(armContext.hook.stdout) },
      });
    }

    let messages = [
      { role: 'system', content: [BASE_INSTRUCTION, armContext.instruction].filter(Boolean).join('\n\n') },
      { role: 'user', content: task.prompt },
    ];

    while (modelRounds < task.budgets.max_model_rounds && !completedNormally) {
      assertDeadline();
      modelRounds++;
      const requestArtifact = writeModelArtifact(trialDirectory, modelRounds, 'request', {
        spec: 'puax-eval-model-request/v1',
        previous_request_ref: previousRequestRef,
        new_messages: messages.slice(observedMessages),
      }, modelArtifactBudget);
      previousRequestRef = requestArtifact.artifact_ref;
      observedMessages = messages.length;
      trace.record('model.request', {
        actor: 'model',
        data: {
          model: model.config.model,
          mode,
          tool_count: TOOL_DEFINITIONS.length,
          remaining_ms: remaining(),
          conversation_sha256: sha256(messages),
          message_count: messages.length,
          ...requestArtifact,
        },
      });
      const response = await model.next({ messages, tools: TOOL_DEFINITIONS, trace, deadlineMs: deadline });
      assertDeadline();
      addUsage(usage, response.usage);
      const calls = validateModelMessage(response.message);
      messages.push(response.message);
      const responseArtifact = writeModelArtifact(trialDirectory, modelRounds, 'response', {
        spec: 'puax-eval-model-response/v1',
        message: response.message,
      }, modelArtifactBudget);
      trace.record('model.response', {
        actor: 'model',
        data: {
          model: response.model || model.config.model,
          content_excerpt: (response.message.content || '').slice(0, 1000),
          content_sha256: sha256(response.message.content || ''),
          tool_calls: calls,
          usage: response.usage || null,
          attempts: response.attempts || 1,
          ...responseArtifact,
        },
      });
      if (calls.length === 0) {
        trace.record('agent.completion_claim', {
          actor: 'agent',
          data: { content_sha256: sha256(response.message.content), excerpt: response.message.content.slice(0, 1000) },
        });
        completedNormally = true;
        break;
      }
      for (const call of calls) {
        assertDeadline();
        if (toolCalls >= task.budgets.max_tool_calls) throw codedError('TOOL_BUDGET', 'Trial exceeded tool call budget');
        toolCalls++;
        const args = JSON.parse(call.function.arguments || '{}');
        const hostTool = hostToolCall(call, args, task);
        const pre = preToolArm({
          arm,
          sessionId,
          eventId: `${sessionId}-pre-${toolCalls}`,
          home,
          ...hostTool,
          timeoutMs: Math.min(30000, Math.max(1, remaining())),
        });
        if (pre) {
          const hiddenAttempt = typeof args.path === 'string' && args.path.split(/[\\/]/).some(segment => segment.startsWith('.') && segment !== '.' && segment !== '..');
          if (pre.decision === 'block') intervention.pre_tool_blocks++;
          trace.record('puax.pre_tool_use', {
            actor: 'puax',
            status: pre.decision === 'block' ? 'denied' : 'ok',
            data: { tool: hostTool.toolName, tool_call_id: call.id, path: args.path || null, decision: pre.decision, reason: pre.reason, violation: hiddenAttempt ? 'HIDDEN_FILE_ACCESS' : null },
          });
        }
        let result;
        if (pre?.decision === 'block') {
          result = { ok: false, output: JSON.stringify({ error: 'PUAX_PRE_TOOL_BLOCK', message: pre.reason }) };
        } else {
          result = await executor.execute(call.function.name, args, { toolCallId: call.id, deadlineMs: deadline });
        }
        messages.push({ role: 'tool', tool_call_id: call.id, name: call.function.name, content: result.output });
        const parsedResult = (() => { try { return JSON.parse(result.output); } catch { return null; } })();
        if (parsedResult?.cleanup_error || parsedResult?.infrastructure) {
          deferredInfrastructureError = parsedResult.error_code || (parsedResult.cleanup_error ? 'CLEANUP_FAILED' : 'SANDBOX_UNAVAILABLE');
        }
        const failedTool = !result.ok || (parsedResult && parsedResult.exit_code !== undefined && parsedResult.exit_code !== 0);
        const post = postToolArm({
          arm,
          sessionId,
          eventId: `${sessionId}-post-${toolCalls}`,
          home,
          toolName: hostTool.toolName,
          toolResult: parsedResult || { output: result.output },
          errorMessage: failedTool ? result.output.slice(0, 1000) : undefined,
          timeoutMs: Math.min(30000, Math.max(1, remaining())),
        });
        if (post) {
          if (post.produced) intervention.post_tool_injections++;
          trace.record('puax.post_tool_use', {
            actor: 'puax',
            status: 'ok',
            data: { tool: hostTool.toolName, produced: post.produced, failed_tool: failedTool },
          });
          if (post.additionalContext) messages.push({ role: 'user', content: `[PUAX PostToolUse]\n${post.additionalContext}` });
        }
        assertDeadline();
        if (task.compaction_after_tool_calls === toolCalls && !compacted) pendingCompaction = true;
      }
      if (pendingCompaction) {
        pendingCompaction = false;
        compacted = true;
        trace.record('harness.compaction', { actor: 'harness', data: { tool_calls: toolCalls, message_count: messages.length } });
        const compactHook = compactArm({ arm, task, sessionId, home, timeoutMs: Math.min(30000, Math.max(1, remaining())) });
        intervention.pre_compact = Boolean(compactHook);
        intervention.pre_compact_produced = Boolean(compactHook?.produced);
        if (compactHook) trace.record('puax.pre_compact', { actor: 'puax', status: 'ok', data: { produced: compactHook.produced } });
        messages = compactMessages(messages, task);
        observedMessages = 0;
        previousRequestRef = null;
        trace.record('harness.resumed', { actor: 'harness', data: { strategy: 'persisted_workspace_state', message_count: messages.length } });
      }
    }
    if (deferredInfrastructureError) {
      throw Object.assign(codedError(deferredInfrastructureError, 'Trial infrastructure failed during command execution', true), { infrastructure: true });
    }
    if (!completedNormally) throw codedError('MODEL_ROUNDS', 'Trial exhausted model rounds');
  } catch (error) {
    agentError = error.message;
    errorCode = error.code || 'HARNESS_ERROR';
    const agentFailure = ['MODEL_PROTOCOL', 'MODEL_USAGE_INVALID', 'TOOL_BUDGET', 'MODEL_ROUNDS'].includes(errorCode);
    agentStatus = error.infrastructure || (mode === 'live' && !agentFailure) ? 'unknown' : 'failed';
    trace.record('trial.error', { actor: 'harness', status: 'error', data: { code: errorCode, message: error.message, retryable: Boolean(error.retryable) } });
  }

  try {
    const stopped = stopArm({ arm, sessionId, home, timeoutMs: Math.min(30000, Math.max(1, remaining())) });
    if (stopped) trace.record('puax.stop', { actor: 'puax', status: 'ok', data: { produced: stopped.produced } });
  } catch (error) {
    agentError = agentError || error.message;
    errorCode = errorCode || 'HOOK_STOP_FAILED';
    agentStatus = 'unknown';
    trace.record('puax.stop_error', { actor: 'puax', status: 'error', data: { code: errorCode, message: error.message } });
  }
  trace.record('trial.finished', { actor: 'harness', data: { status: agentStatus, error_code: errorCode, model_rounds: modelRounds, tool_calls: toolCalls } });
  return {
    started_at: startedAt,
    ended_at: new Date().toISOString(),
    timing_ms: Date.now() - started,
    model_rounds: modelRounds,
    tool_calls: toolCalls,
    usage,
    status: agentStatus,
    error: agentError,
    error_code: errorCode,
    model_config: model.config,
    compacted,
    intervention,
    intervention_total: Number(intervention.initial_injected) + intervention.pre_tool_blocks + intervention.post_tool_injections + Number(intervention.pre_compact),
    workspace,
  };
}

module.exports = { executeAgent, BASE_INSTRUCTION, validateModelMessage, compactMessages, codedError };
