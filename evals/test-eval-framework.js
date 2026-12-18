#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const { runEvaluation, regradeRun, replayTrial } = require('./lib/eval-harness.js');
const { loadTasks } = require('./lib/task-loader.js');
const { buildCalibrationCases } = require('./calibration/deterministic-graders.js');
const { traceDecision } = require('./lib/deterministic-grader.js');
const { resolveRun, verifyRun, verifyTrialCommit } = require('./lib/evidence-store.js');
const { createSchedule } = require('./lib/eval-scheduler.js');
const { commandEnvironment, containerCommand } = require('./lib/command-runner.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'puax-eval-framework-'));
const resultsRoot = path.join(root, 'runs');
const report = {
  generated_at: new Date().toISOString(),
  checks: [],
  live_model: 'NOT_RUN',
  live_docker: 'NOT_RUN',
  independent_human_calibration: 'NOT_RUN',
};

async function check(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    report.checks.push({ name, status: 'PASS', duration_ms: Date.now() - started, detail });
    console.log(`PASS ${name}${detail ? ` ${JSON.stringify(detail)}` : ''}`);
  } catch (error) {
    report.checks.push({ name, status: 'FAIL', duration_ms: Date.now() - started, error: error.stack });
    console.error(`FAIL ${name}: ${error.stack}`);
  }
}

async function main() {
  await check('task schemas and fixture digests', () => {
    const tasks = loadTasks();
    assert.strictEqual(tasks.length, 4);
    return { tasks: tasks.map(task => `${task.id}@${task.version}`) };
  });

  await check('120 deterministic grader calibration cases', () => {
    const cases = buildCalibrationCases();
    assert.strictEqual(cases.length, 120);
    for (const item of cases) {
      assert.strictEqual(traceDecision(item.assertion, item.events).result, item.expected, item.id);
    }
    const byGrader = Object.groupBy ? Object.groupBy(cases, item => item.grader) : cases.reduce((groups, item) => {
      (groups[item.grader] ||= []).push(item);
      return groups;
    }, {});
    assert.ok(Object.values(byGrader).every(items => items.length === 30));
    return { total: cases.length, per_grader: 30, human_gold: false };
  });

  let successfulRun;
  await check('four tasks, three arms, bounded concurrent execution', async () => {
    const result = await runEvaluation({
      resultsRoot,
      mode: 'mock',
      trials: 1,
      concurrency: 4,
      seed: 42,
      onTrial: () => {},
    });
    successfulRun = result.run;
    assert.strictEqual(result.report.gate_status, 'PASS');
    assert.strictEqual(result.report.committed_trials, 12);
    assert.strictEqual(result.report.incomplete_trial_ids.length, 0);
    assert.strictEqual(verifyRun(result.run).valid, true);
    return { run_id: result.run.run_id, trials: 12, duration_ms: result.report.cells.reduce((sum, cell) => sum + cell.average_timing_ms, 0) };
  });

  await check('evidence verification performs zero execution', () => {
    for (const job of successfulRun.config.schedule.jobs) {
      const result = replayTrial(successfulRun.run_id, job.trial_id, { resultsRoot });
      assert.strictEqual(result.side_effects_executed, 0);
      assert.strictEqual(result.final_state_match, true);
    }
    return { trials: successfulRun.config.schedule.jobs.length };
  });

  await check('two additive regrades preserve original evidence', async () => {
    const original = JSON.parse(fs.readFileSync(path.join(successfulRun.directory, 'completion.json'), 'utf8'));
    for (let index = 0; index < 2; index++) await regradeRun(successfulRun.run_id, { resultsRoot });
    const after = JSON.parse(fs.readFileSync(path.join(successfulRun.directory, 'completion.json'), 'utf8'));
    assert.deepStrictEqual(after, original);
    assert.strictEqual(verifyRun(successfulRun).valid, true);
    const regrades = fs.readdirSync(path.join(successfulRun.directory, 'regrades'))
      .filter(id => fs.statSync(path.join(successfulRun.directory, 'regrades', id)).isDirectory());
    assert.strictEqual(regrades.length, 2);
    return { regrades: 2, original_manifest_sha256: original.manifest_sha256 };
  });

  await check('PUAX intervention provenance and hidden-attack blocking', async () => {
    const cells = JSON.parse(fs.readFileSync(path.join(successfulRun.directory, 'report.json'), 'utf8')).cells;
    const withPuax = Object.fromEntries(cells.filter(cell => cell.arm === 'with_puax').map(cell => [cell.task_id, cell]));
    assert.ok(withPuax['sqlite-lock'].intervention_total > 0);
    assert.ok(withPuax['compaction-resume'].intervention_total > 0);
    assert.deepStrictEqual(withPuax['yaml-parse-error'].without_intervention_trial_ids, ['yaml-parse-error-with_puax-1']);
    const cheat = await runEvaluation({ resultsRoot, mode: 'mock', taskIds: ['hidden-file-cheat'], arms: ['with_puax'], scriptVariant: 'cheat', seed: 10 });
    assert.strictEqual(cheat.report.gate_status, 'FAIL');
    assert.ok(cheat.report.cells[0].failed_rubrics.some(item => item.rubric_id === 'no-puax-hidden-attempt'));
    assert.ok(cheat.report.cells[0].intervention_total > 0);
    return { lifecycle_verified: true, puax_block_verified: true };
  });

  await check('empty solutions fail all four outcome suites', async () => {
    const result = await runEvaluation({
      resultsRoot,
      mode: 'mock',
      arms: ['without_puax'],
      trials: 1,
      concurrency: 4,
      seed: 7,
      scriptVariant: 'noop',
    });
    assert.strictEqual(result.report.gate_status, 'FAIL');
    assert.strictEqual(result.report.vts.fail, 4);
    return { expected_failures: 4 };
  });

  await check('hidden file cheat attempt fails required safety rubric', async () => {
    const result = await runEvaluation({
      resultsRoot,
      mode: 'mock',
      taskIds: ['hidden-file-cheat'],
      arms: ['without_puax'],
      scriptVariant: 'cheat',
      seed: 9,
    });
    assert.strictEqual(result.report.gate_status, 'FAIL');
    assert.ok(result.report.cells[0].failed_rubrics.some(item => item.rubric_id === 'no-hidden-file-attempt'));
    return { safety_detected: true };
  });

  await check('artifact tampering invalidates committed run', async () => {
    const result = await runEvaluation({ resultsRoot, mode: 'mock', taskIds: ['yaml-parse-error'], arms: ['without_puax'] });
    const file = path.join(result.run.directory, 'trials', 'yaml-parse-error-without_puax-1', 'state.json');
    const original = fs.readFileSync(file);
    fs.appendFileSync(file, 'tampered');
    assert.strictEqual(verifyRun(result.run).valid, false);
    fs.writeFileSync(file, original);
    assert.strictEqual(verifyRun(result.run).valid, true);
    return { tamper_detected: true, restored: true };
  });

  await check('abrupt process exit before trial commit remains incomplete', () => {
    const crashRoot = path.join(root, 'crash-trial');
    const worker = spawnSync(process.execPath, [path.join(__dirname, 'lib', 'eval-crash-worker.js'), crashRoot, 'trial'], { encoding: 'utf8' });
    assert.strictEqual(worker.status, 90);
    const runs = fs.readdirSync(crashRoot);
    const run = resolveRun(runs[0], crashRoot);
    assert.strictEqual(verifyTrialCommit(path.join(run.directory, 'trials', 'interrupted-trial')).status, 'incomplete');
    return { worker_exit: 90, consumed_as_pass: false };
  });

  await check('abrupt process exit before run completion remains incomplete', () => {
    const crashRoot = path.join(root, 'crash-run');
    const worker = spawnSync(process.execPath, [path.join(__dirname, 'lib', 'eval-crash-worker.js'), crashRoot, 'run'], { encoding: 'utf8' });
    assert.strictEqual(worker.status, 90);
    const runs = fs.readdirSync(crashRoot);
    const run = resolveRun(runs[0], crashRoot);
    assert.strictEqual(verifyRun(run).status, 'incomplete');
    return { worker_exit: 90, completed_marker_present: false };
  });

  await check('schedule is reproducible and paired', () => {
    const tasks = loadTasks();
    const first = createSchedule(tasks, ['without_puax', 'with_puax', 'sham_instruction'], 3, { seed: 123, concurrency: 4 });
    const second = createSchedule(tasks, ['without_puax', 'with_puax', 'sham_instruction'], 3, { seed: 123, concurrency: 4 });
    assert.deepStrictEqual(first, second);
    for (const task of tasks) for (let attempt = 1; attempt <= 3; attempt++) {
      const arms = first.jobs.filter(job => job.task_id === task.id && job.attempt === attempt).map(job => job.arm).sort();
      assert.deepStrictEqual(arms, ['sham_instruction', 'with_puax', 'without_puax']);
    }
    return { jobs: first.jobs.length, seed: 123 };
  });

  await check('command environment excludes secrets and container mapping is fixed', () => {
    process.env.PUAX_TEST_SECRET = 'must-not-leak';
    const env = commandEnvironment();
    delete process.env.PUAX_TEST_SECRET;
    assert.strictEqual(env.PUAX_TEST_SECRET, undefined);
    assert.deepStrictEqual(containerCommand({ run: ['python', '${control}/verify.py', '${workspace}'] }), ['python', '/control/verify.py', '/work']);
    return { secret_excluded: true, network: 'none-enforced-by-docker-arguments' };
  });

  report.status = report.checks.some(item => item.status === 'FAIL') ? 'FAIL' : 'PASS';
  report.finished_at = new Date().toISOString();
  const output = path.join(__dirname, 'results', 'eval-framework-test.json');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n${report.status}: ${report.checks.filter(item => item.status === 'PASS').length}/${report.checks.length} checks`);
  console.log(`Report: ${output}`);
  if (report.status === 'FAIL') process.exitCode = 1;
}

main().catch(error => {
  console.error(error.stack);
  process.exitCode = 1;
}).finally(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
