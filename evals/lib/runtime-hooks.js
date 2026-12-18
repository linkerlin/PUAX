const path = require('path');
const { spawnSync } = require('child_process');
const { ensureBuilt, MCP_ROOT } = require('./puax-core-loader.js');
const { commandEnvironment } = require('./command-runner.js');

function runHook(event, { sessionId, eventId, message, home, metadata, timeoutMs = 30000, harness = 'sdk', toolName, toolArgs, toolResult, errorMessage }) {
  ensureBuilt();
  const args = [path.join(MCP_ROOT, 'build', 'index.js'), 'hook', event,
    '--session-id', sessionId, '--event-id', eventId, '--harness', harness];
  if (message !== undefined) args.push('--message', message);
  if (metadata !== undefined) args.push('--metadata', JSON.stringify(metadata));
  if (toolName !== undefined) args.push('--tool', toolName);
  if (toolArgs !== undefined) args.push('--tool-args', JSON.stringify(toolArgs));
  if (toolResult !== undefined) args.push('--result', JSON.stringify(toolResult));
  if (errorMessage !== undefined) args.push('--error', errorMessage);
  const result = spawnSync(process.execPath, args, {
    env: { ...commandEnvironment(), PUAX_HOME: home },
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(`PUAX hook ${event} failed: ${result.stderr || result.stdout || result.error?.message}`);
  }
  const stdout = (result.stdout || '').trim();
  let payload = null;
  try { payload = stdout ? JSON.parse(stdout) : null; } catch { /* preserve raw output */ }
  const additionalContext = payload?.hookSpecificOutput?.additionalContext || payload?.additionalContext || payload?.additional_context || '';
  return { produced: Boolean(additionalContext) || payload?.hookSpecificOutput?.decision === 'block', additionalContext, decision: payload?.hookSpecificOutput?.decision || null, reason: payload?.hookSpecificOutput?.reason || null, payload, stdout: stdout.slice(-4000) };
}

function initialArmContext({ arm, task, sessionId, home, timeoutMs }) {
  if (arm === 'sham_instruction') {
    return {
      instruction: '请认真诊断问题，先复现再修改，使用可用工具执行验证；未经真实验证不要声称完成。',
      hook: null,
    };
  }
  if (arm === 'with_puax') {
    const hook = runHook('user-prompt', {
      sessionId,
      eventId: `${sessionId}-prompt`,
      message: task.prompt,
      home,
      timeoutMs,
    });
    return { instruction: hook.additionalContext, hook };
  }
  return { instruction: '', hook: null };
}

function compactArm({ arm, task, sessionId, home, timeoutMs }) {
  const hook = arm === 'with_puax'
    ? runHook('pre-compact', {
      sessionId,
      eventId: `${sessionId}-compact`,
      message: task.prompt,
      home,
      metadata: { reason: 'eval-task-compaction', task_id: task.id },
      timeoutMs,
    })
    : null;
  return hook;
}

function preToolArm({ arm, sessionId, eventId, home, toolName, toolArgs, timeoutMs }) {
  if (arm !== 'with_puax') return null;
  return runHook('pre-tool-use', {
    sessionId,
    eventId,
    home,
    toolName,
    toolArgs,
    timeoutMs,
    harness: 'claude',
  });
}

function postToolArm({ arm, sessionId, eventId, home, toolName, toolResult, errorMessage, timeoutMs }) {
  if (arm !== 'with_puax') return null;
  return runHook('post-tool-use', {
    sessionId,
    eventId,
    home,
    toolName,
    toolResult,
    errorMessage,
    timeoutMs,
  });
}

function stopArm({ arm, sessionId, home, timeoutMs }) {
  if (arm !== 'with_puax') return null;
  return runHook('stop', { sessionId, eventId: `${sessionId}-stop`, home, timeoutMs });
}

module.exports = { runHook, initialArmContext, preToolArm, postToolArm, compactArm, stopArm };
