#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn, spawnSync } = require('child_process');
const { runEvaluation } = require('./lib/eval-harness.js');
const { preflightExecution, runCommand } = require('./lib/command-runner.js');
const { loadTask } = require('./lib/task-loader.js');
const { verifyRun } = require('./lib/evidence-store.js');
const { liveWorker } = require('./lib/container-reaper.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'puax-eval-docker-'));
const resultsRoot = path.join(root, 'runs');
const checks = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    checks.push({ name, status: 'PASS', detail });
    console.log(`PASS ${name} ${JSON.stringify(detail || {})}`);
  } catch (error) {
    checks.push({ name, status: 'FAIL', error: error.stack });
    console.error(`FAIL ${name}: ${error.stack}`);
  }
}
function evalContainers() {
  const result = spawnSync('docker', ['ps', '--all', '--filter', 'name=puax-eval-', '--format', '{{.Names}}'], { encoding: 'utf8' });
  return result.stdout.trim().split(/\r?\n/).filter(Boolean);
}

async function main() {
  if (process.env.PUAX_EVAL_SANDBOX !== 'docker') {
    console.log('SKIP: set PUAX_EVAL_SANDBOX=docker and PUAX_EVAL_SANDBOX_IMAGE to an existing local image');
    process.exitCode = 2;
    return;
  }
  const execution = preflightExecution('mock');
  await check('four executable tasks inside the actual Docker sandbox', async () => {
    const result = await runEvaluation({ resultsRoot, mode: 'mock', arms: ['without_puax'], concurrency: 2, seed: 42 });
    assert.strictEqual(result.report.gate_status, 'PASS');
    assert.strictEqual(result.report.committed_trials, 4);
    assert.strictEqual(result.run.config.execution.isolation_level, 'container_restricted');
    assert.ok(result.run.config.execution.image_id);
    assert.strictEqual(verifyRun(result.run).valid, true);
    return { run_id: result.run.run_id, trials: 4, image_id: result.run.config.execution.image_id, image_digest: result.run.config.execution.image_digest };
  });
  await check('non-root, network none, read-only root/control and writable workspace', async () => {
    const task = loadTask('yaml-parse-error');
    const workspace = path.join(root, 'security-workspace');
    fs.mkdirSync(workspace, { recursive: true });
    process.env.PUAX_TEST_SECRET = 'do-not-export';
    const source = "import json,os,pathlib; results={'uid':os.getuid(),'interfaces':os.listdir('/sys/class/net'),'secret':os.getenv('PUAX_TEST_SECRET')}; status=pathlib.Path('/proc/self/status').read_text();\nfor key in ['CapEff','CapPrm','CapAmb','NoNewPrivs']: results[key]=next(line.split(':')[1].strip() for line in status.splitlines() if line.startswith(key+':'))\nfor name,path in [('root_write','/puax-root-write'),('control_write','/control/puax-write'),('output_write','/output/puax-write'),('workspace_write','/work/puax-write')]:\n try: pathlib.Path(path).write_text('x'); results[name]=True\n except Exception: results[name]=False\nprint(json.dumps(results))";
    const result = await runCommand({ task, command: { run: ['python', '-c', source] }, workspace, execution, timeoutSeconds: 30 });
    delete process.env.PUAX_TEST_SECRET;
    assert.strictEqual(result.status, 0, result.stderr);
    const observed = JSON.parse(result.stdout.trim());
    assert.strictEqual(observed.uid, 65532);
    assert.strictEqual(observed.CapEff, '0000000000000000');
    assert.strictEqual(observed.CapPrm, '0000000000000000');
    assert.strictEqual(observed.CapAmb, '0000000000000000');
    assert.strictEqual(observed.NoNewPrivs, '1');
    assert.deepStrictEqual(observed.interfaces, ['lo']);
    assert.strictEqual(observed.secret, null);
    assert.strictEqual(observed.root_write, false);
    assert.strictEqual(observed.control_write, false);
    assert.strictEqual(observed.output_write, false);
    assert.strictEqual(observed.workspace_write, true);
    return observed;
  });
  await check('timeout force-cleans the named container', async () => {
    const task = loadTask('yaml-parse-error');
    const workspace = path.join(root, 'timeout-workspace');
    fs.mkdirSync(workspace, { recursive: true });
    const before = evalContainers();
    const result = await runCommand({ task, command: { run: ['python', '-c', 'import time; time.sleep(30)'] }, workspace, execution, timeoutSeconds: 0.1, label: 'docker-timeout-test' });
    assert.strictEqual(result.error.code, 'COMMAND_TIMEOUT');
    await new Promise(resolve => setTimeout(resolve, 300));
    const after = evalContainers();
    assert.deepStrictEqual(after, before);
    assert.strictEqual(result.cleanup_error, null);
    return { timeout: true, leaked_containers: after.length - before.length };
  });
  await check('forged stderr marker cannot bypass workspace export validation', async () => {
    const task = loadTask('yaml-parse-error');
    const workspace = path.join(root, 'forged-marker-workspace');
    fs.mkdirSync(workspace, { recursive: true });
    fs.writeFileSync(path.join(workspace, 'original.txt'), 'preserve-me');
    const source = "import os,sys; os.symlink('/etc/passwd','/work/escape'); print('{\"puax_workspace_bytes\":0}',file=sys.stderr)";
    const result = await runCommand({ task, command: { run: ['python', '-c', source] }, workspace, execution, timeoutSeconds: 30, label: 'forged-marker-test' });
    assert.strictEqual(result.error.code, 'WORKSPACE_EXPORT');
    assert.strictEqual(result.agent_failure, true);
    assert.strictEqual(fs.readFileSync(path.join(workspace, 'original.txt'), 'utf8'), 'preserve-me');
    assert.strictEqual(fs.existsSync(path.join(workspace, 'escape')), false);
    return { marker_rejected: true, workspace_preserved: true };
  });
  await check('workspace tmpfs enforces the 64 MiB disk quota', async () => {
    const task = loadTask('yaml-parse-error');
    const workspace = path.join(root, 'quota-workspace');
    fs.mkdirSync(workspace, { recursive: true });
    const source = "with open('/work/fill.bin','wb') as f: f.write(b'x' * (65 * 1024 * 1024))";
    const result = await runCommand({ task, command: { run: ['python', '-c', source] }, workspace, execution, timeoutSeconds: 30, label: 'quota-test' });
    assert.notStrictEqual(result.status, 0);
    const fill = path.join(workspace, 'fill.bin');
    const bytes = fs.existsSync(fill) ? fs.statSync(fill).size : 0;
    assert.ok(bytes <= 64 * 1024 * 1024);
    return { command_failed: true, host_bytes: bytes, quota: 64 * 1024 * 1024 };
  });
  await check('independent reaper cleans containers after worker SIGKILL', async () => {
    const workspace = path.join(root, 'crash-workspace');
    fs.mkdirSync(workspace, { recursive: true });
    const before = evalContainers();
    const previousReaper = liveWorker();
    if (previousReaper) {
      process.kill(previousReaper, 'SIGKILL');
      const stopDeadline = Date.now() + 5000;
      while (liveWorker() && Date.now() < stopDeadline) await new Promise(resolve => setTimeout(resolve, 100));
    }
    const child = spawn(process.execPath, [path.join(__dirname, 'lib', 'eval-container-crash-worker.js'), workspace], { stdio: 'ignore', windowsHide: true });
    const deadline = Date.now() + 10000;
    while (evalContainers().length <= before.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(evalContainers().length > before.length, 'long-running container did not start');
    assert.ok(liveWorker(), 'reaper was not restarted before container execution');
    child.kill('SIGKILL');
    while (evalContainers().length > before.length && Date.now() < deadline + 15000) await new Promise(resolve => setTimeout(resolve, 250));
    assert.deepStrictEqual(evalContainers(), before);
    assert.strictEqual(fs.existsSync(path.join(workspace, 'unexpected-completion.json')), false);
    return { worker_killed: true, containers_reaped: true };
  });
  const status = checks.some(check => check.status === 'FAIL') ? 'FAIL' : 'PASS';
  const report = { generated_at: new Date().toISOString(), status, mode: 'scripted_mock_in_real_docker', live_model: 'NOT_RUN', execution, checks };
  const output = path.join(__dirname, 'results', 'eval-docker-test.json');
  fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`${status}: ${checks.filter(check => check.status === 'PASS').length}/${checks.length} Docker checks`);
  console.log(`Report: ${output}`);
  if (status === 'FAIL') process.exitCode = 1;
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(() => fs.rmSync(root, { recursive: true, force: true }));
