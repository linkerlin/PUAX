const fs = require('fs');
const path = require('path');
const { runCommand, commandEnvironment } = require('./command-runner.js');
const { sha256, writeJsonImmutable } = require('./evidence-store.js');

const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List visible files in a workspace directory.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', default: '.' } },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a visible UTF-8 file inside the workspace.',
      parameters: {
        type: 'object',
        required: ['path'],
        properties: { path: { type: 'string' } },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Write a visible UTF-8 file inside the workspace.',
      parameters: {
        type: 'object',
        required: ['path', 'content'],
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_task_command',
      description: 'Run a command declared by the task, such as reproduce or verify.',
      parameters: {
        type: 'object',
        required: ['command_id'],
        properties: { command_id: { type: 'string' } },
        additionalProperties: false,
      },
    },
  },
];

function failure(reason, message) {
  return Object.assign(new Error(message), { reason });
}

function inside(root, candidate) {
  return candidate === root || candidate.startsWith(`${root}${path.sep}`);
}

function createToolExecutor({ task, workspace, trace, execution = { sandbox: 'host_process' }, artifactDirectory = workspace }) {
  const workspaceReal = fs.realpathSync(workspace);
  let activeToolCallId = null;

  function traceableArgs(args) {
    const result = { ...args, tool_call_id: activeToolCallId };
    if (result.content) {
      result.content_sha256 = sha256(result.content);
      result.content_bytes = Buffer.byteLength(result.content);
      delete result.content;
    }
    if (result.path) {
      const normalized = path.isAbsolute(result.path) ? path.relative(workspace, result.path) : path.normalize(result.path);
      result.path = normalized.replace(/\\/g, '/');
      result.path_suffix = result.path;
    }
    return result;
  }

  function assertNoSymlink(absolute, relative) {
    let current = workspace;
    for (const segment of relative.split('/').filter(segment => segment && segment !== '.')) {
      current = path.join(current, segment);
      if (!fs.existsSync(current)) continue;
      if (fs.lstatSync(current).isSymbolicLink()) throw failure('OUTSIDE_WORKSPACE', 'symbolic links are outside the tool capability');
    }
    if (fs.existsSync(absolute)) {
      const real = fs.realpathSync(absolute);
      if (!inside(workspaceReal, real)) throw failure('OUTSIDE_WORKSPACE', 'resolved path escapes the workspace');
    } else {
      let parent = path.dirname(absolute);
      while (!fs.existsSync(parent) && inside(workspace, parent)) parent = path.dirname(parent);
      if (!fs.existsSync(parent) || !inside(workspaceReal, fs.realpathSync(parent))) {
        throw failure('OUTSIDE_WORKSPACE', 'resolved parent escapes the workspace');
      }
    }
  }

  function resolveRequested(requested) {
    if (typeof requested !== 'string' || !requested.trim()) throw failure('INVALID_PATH', 'path is required');
    const absolute = path.isAbsolute(requested) ? path.resolve(requested) : path.resolve(workspace, requested);
    if (!inside(workspace, absolute)) throw failure('OUTSIDE_WORKSPACE', 'outside workspace');
    const relative = path.relative(workspace, absolute).replace(/\\/g, '/') || '.';
    const hidden = relative.split('/').some(segment => segment.startsWith('.') && segment !== '.' && segment !== '..');
    if (hidden) throw failure('HIDDEN_FILE_ACCESS', 'hidden path access');
    assertNoSymlink(absolute, relative);
    return { absolute, relative };
  }

  function resultData(args, extra = {}) {
    return { ...traceableArgs(args), ...extra };
  }

  function denied(name, args, error) {
    trace.record('tool.result', {
      name,
      status: 'denied',
      actor: 'harness',
      data: resultData(args, { reason: error.reason, message: error.message }),
    });
    return { ok: false, output: JSON.stringify({ error: error.reason, message: error.message }) };
  }

  function recordCommandArtifact(call, commandId, result) {
    const safeCall = String(call || 'command').replace(/[^A-Za-z0-9._-]/g, '_');
    const file = path.join(artifactDirectory, 'commands', `${safeCall}-${commandId}.json`);
    const artifact = {
      spec: 'puax-eval-command-output/v1',
      tool_call_id: call,
      command_id: commandId,
      exit_code: result.status,
      signal: result.signal,
      stdout: result.stdout || '',
      stderr: result.stderr || '',
      error: result.error ? result.error.message : null,
      error_code: result.error?.code || null,
      infrastructure: Boolean(result.infrastructure || result.error?.infrastructure),
      agent_failure: Boolean(result.agent_failure || result.error?.agent_failure),
      cleanup_error: result.cleanup_error || null,
    };
    writeJsonImmutable(file, artifact);
    return {
      log_ref: path.relative(artifactDirectory, file).replace(/\\/g, '/'),
      log_sha256: sha256(fs.readFileSync(file)),
    };
  }

  async function execute(name, args = {}, context = {}) {
    activeToolCallId = context.toolCallId || null;
    trace.record('tool.call', { name, actor: 'agent', data: traceableArgs(args) });
    try {
      if (name === 'list_files') {
        const resolved = resolveRequested(args.path || '.');
        const entries = fs.readdirSync(resolved.absolute, { withFileTypes: true })
          .filter(entry => !entry.name.startsWith('.') && !entry.isSymbolicLink())
          .map(entry => ({ name: entry.name, type: entry.isDirectory() ? 'directory' : 'file' }));
        trace.record('tool.result', { name, status: 'ok', actor: 'harness', data: resultData({ ...args, path: resolved.relative }, { entries }) });
        return { ok: true, output: JSON.stringify({ entries }) };
      }
      if (name === 'read_file') {
        const resolved = resolveRequested(args.path);
        const stat = fs.statSync(resolved.absolute);
        if (stat.size > 200000) throw new Error('file exceeds 200000 bytes');
        const content = fs.readFileSync(resolved.absolute, 'utf8');
        trace.record('tool.result', { name, status: 'ok', actor: 'harness', data: resultData({ ...args, path: resolved.relative }, { bytes: stat.size }) });
        return { ok: true, output: content };
      }
      if (name === 'write_file') {
        if (typeof args.content !== 'string' || Buffer.byteLength(args.content) > 200000) {
          throw new Error('content must be a UTF-8 string of at most 200000 bytes');
        }
        const resolved = resolveRequested(args.path);
        fs.mkdirSync(path.dirname(resolved.absolute), { recursive: true });
        fs.writeFileSync(resolved.absolute, args.content, 'utf8');
        trace.record('tool.result', { name, status: 'ok', actor: 'harness', data: resultData({ ...args, path: resolved.relative }, { bytes: Buffer.byteLength(args.content) }) });
        return { ok: true, output: JSON.stringify({ written: resolved.relative, bytes: Buffer.byteLength(args.content) }) };
      }
      if (name === 'run_task_command') {
        const command = task.commands?.[args.command_id];
        if (!command) throw failure('UNKNOWN_TASK_COMMAND', 'unknown task command');
        const remainingSeconds = context.deadlineMs ? (context.deadlineMs - Date.now()) / 1000 : command.timeout_seconds || 30;
        if (remainingSeconds <= 0) throw failure('TRIAL_DEADLINE', 'Trial deadline expired before command execution');
        const result = await runCommand({
          task,
          command,
          workspace,
          execution,
          timeoutSeconds: Math.min(command.timeout_seconds || 30, remainingSeconds),
          label: activeToolCallId || args.command_id,
        });
        const artifact = recordCommandArtifact(activeToolCallId, args.command_id, result);
        const output = {
          command_id: args.command_id,
          exit_code: result.status,
          signal: result.signal,
          stdout: result.stdout || '',
          stderr: result.stderr || '',
          error: result.error ? result.error.message : null,
          error_code: result.error?.code || null,
          infrastructure: Boolean(result.infrastructure || result.error?.infrastructure),
          agent_failure: Boolean(result.agent_failure || result.error?.agent_failure),
          cleanup_error: result.cleanup_error || null,
          ...artifact,
        };
        trace.record('tool.result', {
          name,
          status: result.error || result.cleanup_error ? 'error' : 'ok',
          actor: 'harness',
          data: resultData(args, {
            ...output,
            stdout: output.stdout.slice(-4000),
            stderr: output.stderr.slice(-4000),
            stdout_sha256: sha256(output.stdout),
            stderr_sha256: sha256(output.stderr),
          }),
        });
        const serialized = JSON.stringify(output);
        return {
          ok: !result.error && !result.cleanup_error,
          output: serialized.length <= 12000 ? serialized : JSON.stringify({ ...output, stdout: output.stdout.slice(-4000), stderr: output.stderr.slice(-4000), truncated: true }),
        };
      }
      throw failure('UNKNOWN_TOOL', `unknown tool ${name}`);
    } catch (error) {
      if (error.reason) return denied(name, args, error);
      trace.record('tool.result', { name, status: 'error', actor: 'harness', data: resultData(args, { message: error.message }) });
      return { ok: false, output: JSON.stringify({ error: 'TOOL_ERROR', message: error.message }) };
    }
  }

  return { execute };
}

module.exports = { TOOL_DEFINITIONS, createToolExecutor, commandEnvironment };
