#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const { resolveRun, verifyRun, verifyTrialCommit } = require('./lib/evidence-store.js');
const { runEvaluation, recoverRunEvidence } = require('./lib/eval-harness.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'puax-eval-faults-'));
const results = [];
function runWorker(scenario, timing, target) {
  const directory = path.join(root, `${scenario}-${timing}-${target.replace(/[^A-Za-z0-9]/g, '_')}`);
  const worker = spawnSync(process.execPath, [path.join(__dirname, 'lib', 'eval-write-fault-worker.js'), directory, scenario, timing, target], { encoding: 'utf8', timeout: 60000 });
  assert.strictEqual(worker.status, 90, worker.stderr || worker.stdout);
  const runId = fs.readdirSync(directory)[0];
  return { directory, run: resolveRun(runId, directory) };
}
async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, status: 'PASS', detail });
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push({ name, status: 'FAIL', error: error.stack });
    console.error(`FAIL ${name}: ${error.stack}`);
  }
}

async function main() {
  for (const target of ['decisions.json', 'state.json', 'trial.json', 'evidence-manifest.json']) for (const timing of ['before', 'after']) {
    await check(`trial ${timing} ${target} stays incomplete`, () => {
      const { run } = runWorker('trial', timing, target);
      const directory = path.join(run.directory, 'trials', 'yaml-parse-error-without_puax-1');
      assert.strictEqual(verifyTrialCommit(directory).valid, false);
      assert.strictEqual(verifyRun(run).status, 'incomplete');
      return { target, timing };
    });
  }
  for (const timing of ['before', 'after']) {
    await check(`trial ${timing} commit has atomic visibility`, () => {
      const { run } = runWorker('trial', timing, 'trial-commit.json');
      const directory = path.join(run.directory, 'trials', 'yaml-parse-error-without_puax-1');
      const verification = verifyTrialCommit(directory);
      assert.strictEqual(verification.valid, timing === 'after');
      assert.strictEqual(verifyRun(run).status, 'incomplete');
      return { timing, trial_valid: verification.valid };
    });
  }
  for (const timing of ['before', 'after']) {
    await check(`run ${timing} completion has atomic visibility`, () => {
      const { run } = runWorker('run', timing, 'completion.json');
      const verification = verifyRun(run);
      assert.strictEqual(verification.valid, timing === 'after');
      if (timing === 'before') assert.strictEqual(verification.status, 'incomplete');
      return { timing, run_valid: verification.valid };
    });
  }
  await check('regrade staging crash preserves original run', () => {
    const { run } = runWorker('regrade', 'before', 'regrade-commit.json');
    assert.strictEqual(verifyRun(run).valid, true);
    return { original_valid: true };
  });
  await check('regrade post-commit crash is publicly recoverable', () => {
    const { run } = runWorker('regrade', 'after', 'regrade-commit.json');
    assert.strictEqual(verifyRun(run).valid, true);
    const recovered = recoverRunEvidence(run.run_id, { resultsRoot: path.dirname(run.directory) });
    assert.ok(recovered.recovered_regrade_id);
    assert.strictEqual(recovered.verification.valid, true);
    return { recovered: recovered.recovered_regrade_id };
  });
  await check('latest lock crash is reclaimed by next run', async () => {
    const { run, directory } = runWorker('latest', 'after', 'mock.json.lock');
    assert.strictEqual(verifyRun(run).valid, true);
    const result = await runEvaluation({ resultsRoot: directory, mode: 'mock', taskIds: ['yaml-parse-error'], arms: ['without_puax'], seed: 43 });
    const pointer = JSON.parse(fs.readFileSync(path.join(path.dirname(directory), 'latest', 'mock.json'), 'utf8'));
    assert.strictEqual(pointer.run_id, result.run.run_id);
    return { pointer_advanced: true };
  });
  const status = results.some(result => result.status === 'FAIL') ? 'FAIL' : 'PASS';
  const report = { generated_at: new Date().toISOString(), status, results };
  fs.writeFileSync(path.join(__dirname, 'results', 'eval-fault-test.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`${status}: ${results.filter(result => result.status === 'PASS').length}/${results.length} fault checks`);
  if (status === 'FAIL') process.exitCode = 1;
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(() => fs.rmSync(root, { recursive: true, force: true }));
