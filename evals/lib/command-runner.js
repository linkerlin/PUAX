const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { randomUUID } = require('crypto');
const { sha256 } = require('./hash.js');
const { ensureReaper, reapExpiredContainers } = require('./container-reaper.js');

const OUTPUT_LIMIT = 4 * 1024 * 1024;
const WORKSPACE_LIMIT = 64 * 1024 * 1024;

function commandEnvironment() {
  const allowed = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'COMSPEC', 'TEMP', 'TMP', 'HOME'];
  const env = { PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1', PUAX_USAGE_STATS: '0' };
  for (const key of allowed) if (process.env[key]) env[key] = process.env[key];
  return env;
}

function executionConfiguration(mode) {
  const sandbox = process.env.PUAX_EVAL_SANDBOX || (mode === 'mock' ? 'host_process' : 'docker');
  if (mode === 'live' && sandbox === 'host_process' && process.env.PUAX_EVAL_ALLOW_HOST_EXECUTION !== '1') {
    throw new Error('Live host execution requires PUAX_EVAL_ALLOW_HOST_EXECUTION=1; use the default Docker sandbox for isolated runs');
  }
  return {
    sandbox,
    image: sandbox === 'docker' ? process.env.PUAX_EVAL_SANDBOX_IMAGE || 'python:3.12-slim' : null,
    network: sandbox === 'docker' ? 'none' : 'unrestricted_host',
    isolation_level: sandbox === 'docker' ? 'container_restricted' : 'host_process_not_a_security_boundary',
  };
}

function dockerAvailable(image) {
  const probe = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (probe.status !== 0) throw Object.assign(new Error(`Docker sandbox unavailable: ${probe.stderr || probe.error?.message}`), { code: 'SANDBOX_UNAVAILABLE' });
  const inspected = spawnSync('docker', ['image', 'inspect', image], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (inspected.status !== 0) {
    throw Object.assign(new Error(`Docker image ${image} is not available locally. Pull it explicitly before running live evaluation; the harness never pulls implicitly.`), { code: 'SANDBOX_UNAVAILABLE' });
  }
  const metadata = JSON.parse(inspected.stdout)[0];
  return {
    docker_version: probe.stdout.trim(),
    image_id: metadata.Id,
    image_digest: metadata.RepoDigests?.[0]?.split('@')[1] || metadata.Id,
  };
}

function cleanupStaleEvaluationTemps(maxAgeMs = 60 * 60 * 1000) {
  const removed = [];
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (!['puax-docker-output-', 'puax-grade-'].some(prefix => name.startsWith(prefix))) continue;
    const directory = path.join(os.tmpdir(), name);
    try {
      if (Date.now() - fs.statSync(directory).mtimeMs > maxAgeMs) {
        fs.rmSync(directory, { recursive: true, force: true });
        removed.push(directory);
      }
    } catch { /* a concurrent owner may have already removed it */ }
  }
  return removed;
}

function preflightExecution(mode) {
  cleanupStaleEvaluationTemps();
  const execution = executionConfiguration(mode);
  if (execution.sandbox === 'docker') {
    Object.assign(execution, dockerAvailable(execution.image));
    reapExpiredContainers();
    ensureReaper();
  }
  return execution;
}

function hostCommand(task, command, workspace) {
  return command.run.map(part => part
    .replaceAll('${control}', path.join(task.fixtureDirectory, 'control'))
    .replaceAll('${workspace}', workspace));
}

function containerCommand(command) {
  return command.run.map(part => part
    .replaceAll('${control}', '/control')
    .replaceAll('${workspace}', '/work'));
}

function directoryBytes(directory) {
  let total = 0;
  let entries;
  try { entries = fs.readdirSync(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    try {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) total += directoryBytes(absolute);
      else if (entry.isFile()) total += fs.statSync(absolute).size;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return total;
}

function spawnBounded(command, args, options) {
  return new Promise(resolve => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let terminalError = null;
    let settled = false;
    const timer = setTimeout(() => {
      terminalError = Object.assign(new Error(`Command exceeded ${options.timeoutMs}ms`), { code: 'COMMAND_TIMEOUT', retryable: true });
      child.kill('SIGKILL');
      if (options.onTimeout) options.onTimeout();
    }, Math.max(1, Math.floor(options.timeoutMs)));
    const workspaceTimer = options.watchWorkspace ? setInterval(() => {
      try {
        if (directoryBytes(options.watchWorkspace) > WORKSPACE_LIMIT) {
          terminalError = Object.assign(new Error('Host workspace exceeded 64 MiB'), { code: 'WORKSPACE_LIMIT' });
          child.kill('SIGKILL');
        }
      } catch (error) {
        terminalError = error;
        child.kill('SIGKILL');
      }
    }, 100) : null;
    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (workspaceTimer) clearInterval(workspaceTimer);
      if (!terminalError && options.watchWorkspace && directoryBytes(options.watchWorkspace) > WORKSPACE_LIMIT) {
        terminalError = Object.assign(new Error('Host workspace exceeded 64 MiB'), { code: 'WORKSPACE_LIMIT' });
        result.error = terminalError;
      }
      resolve({ stdout, stderr, cleanup_error: options.cleanupError?.() || null, ...result });
    }
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > OUTPUT_LIMIT) {
        terminalError = Object.assign(new Error(`Command output exceeded ${OUTPUT_LIMIT} bytes`), { code: 'OUTPUT_LIMIT' });
        child.kill('SIGKILL');
        if (options.onTimeout) options.onTimeout();
      } else stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > OUTPUT_LIMIT) {
        terminalError = Object.assign(new Error(`Command output exceeded ${OUTPUT_LIMIT} bytes`), { code: 'OUTPUT_LIMIT' });
        child.kill('SIGKILL');
        if (options.onTimeout) options.onTimeout();
      } else stderr += chunk.toString('utf8');
    });
    child.once('error', error => finish({ status: null, signal: null, error }));
    child.once('close', (status, signal) => finish({ status, signal, error: terminalError }));
    timer.unref();
  });
}

function syncWorkspaceOutput(workspace, output) {
  let bytes = 0;
  const files = [];
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Docker output contains a symbolic link');
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile()) {
        bytes += fs.statSync(absolute).size;
        if (bytes > WORKSPACE_LIMIT) throw new Error('Docker output exceeds workspace quota');
        files.push(absolute);
      } else throw new Error('Docker output contains a non-regular artifact');
    }
  }
  visit(output);
  const backup = `${workspace}.backup-${randomUUID()}`;
  fs.renameSync(workspace, backup);
  try {
    fs.cpSync(output, workspace, { recursive: true });
    fs.rmSync(backup, { recursive: true, force: true });
  } catch (error) {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.renameSync(backup, workspace);
    throw error;
  }
  return { bytes, files: files.length };
}

async function runDockerCommand({ task, command, workspace, execution, timeoutMs, label }) {
  if (workspace.includes(',') || task.fixtureDirectory.includes(',')) throw new Error('Docker bind paths containing commas are not supported');
  ensureReaper();
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'puax-docker-output-'));
  fs.chmodSync(output, 0o700);
  const name = `puax-eval-${sha256(`${label}:${workspace}:${randomUUID()}`).slice(0, 20)}`;
  let cleanupFailed = null;
  const cleanup = () => {
    const result = spawnSync('docker', ['rm', '--force', name], { encoding: 'utf8', timeout: 15000, windowsHide: true });
    if (result.status !== 0 && !/No such container/i.test(result.stderr || '')) cleanupFailed = result.stderr || result.error?.message || 'container cleanup failed';
  };
  const expiresAt = Math.ceil((Date.now() + timeoutMs + 5000) / 1000);
  const args = [
    'run', '--rm', '--name', name,
    '--label', 'puax.managed=true',
    '--label', `puax.expires_at=${expiresAt}`,
    '--label', `puax.command=${sha256(label).slice(0, 16)}`,
    '--network', 'none',
    '--cap-drop', 'ALL',
    '--cap-add', 'SETUID',
    '--cap-add', 'SETGID',
    '--cap-add', 'DAC_OVERRIDE',
    '--cap-add', 'SYS_ADMIN',
    '--security-opt', 'no-new-privileges',
    '--pids-limit', '128',
    '--memory', '512m',
    '--cpus', '1',
    '--read-only',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
    '--tmpfs', '/work:rw,noexec,nosuid,size=64m,mode=0777',
    '--workdir', '/work',
    '--env', 'PYTHONIOENCODING=utf-8',
    '--env', 'PYTHONDONTWRITEBYTECODE=1',
    '--mount', `type=bind,source=${workspace},target=/input,readonly`,
    '--mount', `type=bind,source=${output},target=/output`,
    '--mount', `type=bind,source=${path.join(task.fixtureDirectory, 'control')},target=/control,readonly`,
    '--mount', `type=bind,source=${path.join(__dirname, 'container-entrypoint.py')},target=/runner/entrypoint.py,readonly`,
    execution.image_id || execution.image,
    'python', '/runner/entrypoint.py', '/input', '/work', '/output',
    ...containerCommand(command),
  ];
  try {
    const result = await spawnBounded(execution.docker_binary || 'docker', [...(execution.docker_args_prefix || []), ...args], {
      timeoutMs,
      onTimeout: cleanup,
      cleanupError: () => cleanupFailed,
    });
    if (!result.error) {
      let control = null;
      try {
        control = JSON.parse(fs.readFileSync(path.join(output, 'control.json'), 'utf8'));
      } catch { /* missing or malformed control is an infrastructure failure */ }
      if (control?.spec === 'puax-container-control/v1' && control.status === 'exported' && control.bytes <= WORKSPACE_LIMIT) {
        fs.rmSync(path.join(output, 'control.json'), { force: true });
        result.workspace = syncWorkspaceOutput(workspace, output);
        result.workspace_quota = WORKSPACE_LIMIT;
      } else {
        const exportFailure = control?.status === 'error';
        result.error = Object.assign(new Error(exportFailure ? `Agent workspace export failed: ${control.error}` : `Docker control plane exited ${result.status} without a valid workspace export`), {
          code: exportFailure ? 'WORKSPACE_EXPORT' : 'SANDBOX_UNAVAILABLE',
          retryable: !exportFailure,
          agent_failure: exportFailure,
        });
        result.infrastructure = !exportFailure;
        result.agent_failure = exportFailure;
      }
    }
    return result;
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
}

async function runCommand({ task, command, workspace, execution, timeoutSeconds = 30, label = command.run.join(' ') }) {
  const timeoutMs = Math.max(1, Math.floor(timeoutSeconds * 1000));
  if (execution.sandbox === 'docker') {
    return runDockerCommand({ task, command, workspace, execution, timeoutMs, label });
  }
  const run = hostCommand(task, command, workspace);
  return spawnBounded(run[0], run.slice(1), {
    cwd: workspace,
    env: commandEnvironment(),
    timeoutMs,
    watchWorkspace: workspace,
  });
}

module.exports = {
  OUTPUT_LIMIT,
  WORKSPACE_LIMIT,
  commandEnvironment,
  executionConfiguration,
  preflightExecution,
  cleanupStaleEvaluationTemps,
  runCommand,
  hostCommand,
  containerCommand,
  spawnBounded,
  directoryBytes,
};
