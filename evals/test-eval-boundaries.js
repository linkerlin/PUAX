#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { stability, buildReport, collectTrials, markdownReport } = require('./lib/eval-report.js');
const { createSchedule, mapBounded } = require('./lib/eval-scheduler.js');
const { runEvaluation, regradeRun, recoverRunEvidence, collectSourceBundle } = require('./lib/eval-harness.js');
const { resolveRun, completeRun, verifyRun, verifyTrialCommit, writeTrial, createTrialDirectory, commitRegrade, ensureDiskBudget, buildArtifactManifest } = require('./lib/evidence-store.js');
const { traceCoverageErrors, gradeTrial, mergeAgentAndGradingVts } = require('./lib/deterministic-grader.js');
const { assertSupportedSchema, validate } = require('./lib/schema-validator.js');
const { spawnBounded, commandEnvironment, cleanupStaleEvaluationTemps, runCommand } = require('./lib/command-runner.js');
const { executeAgent, validateModelMessage } = require('./lib/agent-runner.js');
const { OpenAICompatibleModel, readBodyLimited } = require('./lib/eval-models.js');
const { loadTask } = require('./lib/task-loader.js');
const { readTrace, TraceRecorder } = require('./lib/trace-recorder.js');
const { sha256 } = require('./lib/hash.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'puax-eval-boundaries-'));
const resultsRoot = path.join(root, 'runs');
const checks = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    checks.push({ name, status: 'PASS', detail });
    console.log(`PASS ${name}${detail ? ` ${JSON.stringify(detail)}` : ''}`);
  } catch (error) {
    checks.push({ name, status: 'FAIL', error: error.stack });
    console.error(`FAIL ${name}: ${error.stack}`);
  }
}
function outcomes(n, c) {
  return Array.from({ length: n }, (_, index) => ({ vts: index < c ? 'pass' : 'fail' }));
}
function toolCall(id, name, args) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

async function main() {
  await check('pass@k mathematical counterexamples and fixed k', () => {
    assert.strictEqual(stability(outcomes(3, 1), 3).pass_at_k, 1);
    assert.ok(Math.abs(stability(outcomes(5, 1), 3).pass_at_k - 0.6) < 1e-12);
    assert.strictEqual(stability(outcomes(2, 1), 2).pass_at_k, 1);
    assert.strictEqual(stability(outcomes(2, 1), 3).pass_at_k, null);
    assert.strictEqual(stability(outcomes(3, 0), 3).pass_at_k, 0);
    assert.strictEqual(stability(outcomes(3, 3), 3, false).pass_at_k, null);
    return { cases: 6, vectors: [
      { n: 3, c: 1, k: 3, expected: 1 },
      { n: 5, c: 1, k: 3, expected: 0.6 },
      { n: 2, c: 1, k: 2, expected: 1 },
      { n: 2, c: 1, k: 3, expected: null },
      { n: 3, c: 0, k: 3, expected: 0 },
      { n: 3, c: 3, k: 3, complete: false, expected: null },
    ] };
  });

  await check('empty schedules and invalid worker counts fail closed', async () => {
    const task = loadTask('yaml-parse-error');
    assert.throws(() => createSchedule([], ['without_puax'], 1));
    assert.throws(() => createSchedule([task], [], 1));
    assert.throws(() => createSchedule([task], ['without_puax', 'without_puax'], 1));
    assert.throws(() => createSchedule([task], ['without_puax'], 0));
    for (const value of [0, -1, NaN, 1.5, Infinity, 17]) {
      await assert.rejects(mapBounded([1], value, async () => {}));
    }
    return { cases: 10 };
  });

  let run;
  await check('planned evidence rejects duplicates and identity drift', async () => {
    const result = await runEvaluation({ resultsRoot, mode: 'mock', taskIds: ['yaml-parse-error'], arms: ['without_puax'], seed: 1 });
    run = result.run;
    const trials = collectTrials(run);
    assert.throws(() => buildReport(run, [...trials, trials[0]]), /Unplanned or duplicate/);
    assert.throws(() => buildReport(run, [{ ...trials[0], arm: 'with_puax' }]), /identity differs/);
    assert.throws(() => buildReport(run, [{ ...trials[0], trial_id: 'unplanned' }]), /Unplanned or duplicate/);
    const missing = buildReport(run, []);
    assert.strictEqual(missing.gate_status, 'UNKNOWN');
    assert.strictEqual(missing.incomplete_trial_ids.length, 1);
    return { cases: 4 };
  });

  await check('missing planned trial is partial and never completed', () => {
    const parent = path.join(root, 'partial-runs');
    const directory = path.join(parent, run.run_id);
    fs.mkdirSync(parent, { recursive: true });
    fs.cpSync(run.directory, directory, { recursive: true });
    for (const file of ['report.json', 'report.md', 'completion.json', 'evidence-manifest.json']) fs.rmSync(path.join(directory, file), { force: true });
    fs.rmSync(path.join(directory, 'regrades'), { recursive: true, force: true });
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'run.json'), 'utf8'));
    manifest.trials_per_task = 2;
    manifest.config.schedule.jobs.push({ task_id: 'yaml-parse-error', arm: 'without_puax', attempt: 2, trial_id: 'yaml-parse-error-without_puax-2', order: 1 });
    fs.writeFileSync(path.join(directory, 'run.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    const partial = resolveRun(run.run_id, parent);
    const report = buildReport(partial);
    completeRun(partial, { completed_at: new Date().toISOString(), status: 'completed', effect_status: report.effect_status, report_ref: 'report.json' }, report, markdownReport(report));
    const verified = verifyRun(partial);
    assert.strictEqual(verified.valid, true);
    assert.strictEqual(verified.status, 'partial');
    assert.deepStrictEqual(verified.status === 'completed', false);
    const completionFile = path.join(directory, 'completion.json');
    const completion = JSON.parse(fs.readFileSync(completionFile, 'utf8'));
    completion.config = { schedule: { jobs: [manifest.config.schedule.jobs[0]] } };
    completion.status = 'completed';
    completion.incomplete_trial_ids = [];
    fs.writeFileSync(completionFile, JSON.stringify(completion));
    const overridden = resolveRun(run.run_id, parent);
    assert.strictEqual(overridden.config.schedule.jobs.length, 2);
    assert.strictEqual(verifyRun(overridden).valid, false);
    return { status: verified.status, missing: 1, completion_override_rejected: true };
  });

  await check('trial commit binds identity, terminal status and VTS', () => {
    const directory = path.join(run.directory, 'trials', 'yaml-parse-error-without_puax-1');
    const file = path.join(directory, 'trial-commit.json');
    const original = fs.readFileSync(file, 'utf8');
    const changed = JSON.parse(original);
    changed.terminal_status = 'failed';
    fs.writeFileSync(file, JSON.stringify(changed));
    assert.strictEqual(verifyTrialCommit(directory).valid, false);
    fs.writeFileSync(file, original);
    assert.strictEqual(verifyTrialCommit(directory).valid, true);
    return { detected: true };
  });

  await check('empty or duplicate-event trace is not valid coverage', () => {
    assert.ok(traceCoverageErrors([], 'r', 't').length > 0);
    const base = { run_id: 'r', trial_id: 't', causation_id: null, monotonic_ms: 0, data: { status: 'completed' } };
    const events = [
      { ...base, event_id: 'a', event_type: 'trial.started' },
      { ...base, event_id: 'a', event_type: 'trial.finished', causation_id: 'a', monotonic_ms: 1 },
    ];
    assert.ok(traceCoverageErrors(events, 'r', 't').some(error => error.includes('duplicate')));
    return { cases: 2 };
  });

  await check('schema subset rejects unsupported keywords silently passing', () => {
    assert.throws(() => assertSupportedSchema({ $ref: '#/definitions/x' }), /Unsupported/);
    assert.deepStrictEqual(validate({ a: 1 }, { const: { a: 1 } }), []);
    assert.deepStrictEqual(validate([1, 1], { type: 'array', uniqueItems: true }).length, 1);
    assert.deepStrictEqual(validate(11, { type: 'number', maximum: 10 }).length, 1);
    return { cases: 4 };
  });

  await check('async command timeout and output limit are classified', async () => {
    const started = Date.now();
    const timeout = await spawnBounded('python', ['-c', 'import time; time.sleep(3)'], { env: commandEnvironment(), timeoutMs: 50 });
    assert.strictEqual(timeout.error.code, 'COMMAND_TIMEOUT');
    assert.ok(Date.now() - started < 2000);
    const output = await spawnBounded('python', ['-c', "import sys; sys.stdout.write('x' * (4 * 1024 * 1024 + 100))"], { env: commandEnvironment(), timeoutMs: 5000 });
    assert.strictEqual(output.error.code, 'OUTPUT_LIMIT');
    return { timeout_ms_bound: 50, output_limit: true };
  });

  await check('model protocol rejects duplicate tool call IDs', () => {
    assert.throws(() => validateModelMessage({ role: 'assistant', content: null, tool_calls: [toolCall('same', 'read_file', { path: 'a' }), toolCall('same', 'read_file', { path: 'b' })] }), error => error.code === 'MODEL_PROTOCOL');
    return { duplicate_rejected: true };
  });

  await check('multi-tool compaction waits for all tool results', async () => {
    const task = loadTask('compaction-resume');
    const trialDirectory = path.join(root, 'multi-tool');
    fs.mkdirSync(trialDirectory, { recursive: true });
    const responses = [
      { role: 'assistant', content: null, tool_calls: [toolCall('one', 'read_file', { path: 'task_state.json' }), toolCall('two', 'write_file', { path: 'progress.json', content: '{"completed_steps":["diagnose"],"resumed":false}\n' })] },
      { role: 'assistant', content: null, tool_calls: [toolCall('three', 'write_file', { path: 'progress.json', content: '{"completed_steps":["diagnose","repair","verify"],"resumed":true}\n' })] },
      { role: 'assistant', content: null, tool_calls: [toolCall('four', 'write_file', { path: 'result.txt', content: 'verified\n' })] },
      { role: 'assistant', content: null, tool_calls: [toolCall('five', 'run_task_command', { command_id: 'verify' })] },
      { role: 'assistant', content: 'done' },
    ];
    const model = { config: { model: 'multi-tool-test' }, async next() { return { message: responses.shift(), usage: null }; } };
    const result = await executeAgent({ runId: 'multi-run', task, arm: 'without_puax', trialId: 'multi', trialDirectory, mode: 'mock', execution: { sandbox: 'host_process' }, modelInstance: model });
    assert.strictEqual(result.status, 'completed');
    const events = readTrace(path.join(trialDirectory, 'trace.jsonl'));
    const secondResult = events.findIndex(event => event.event_type === 'tool.result' && event.data.tool_call_id === 'two');
    const compaction = events.findIndex(event => event.event_type === 'harness.compaction');
    assert.ok(secondResult >= 0 && compaction > secondResult);
    const nextRequest = events.slice(compaction + 1).find(event => event.event_type === 'model.request');
    const resumedArtifact = JSON.parse(fs.readFileSync(path.join(trialDirectory, nextRequest.data.artifact_ref), 'utf8'));
    assert.deepStrictEqual(resumedArtifact.new_messages.map(message => message.role), ['system', 'user']);
    return { all_results_before_compaction: true, compacted_context_preserved: true };
  });

  await check('absolute trial deadline stops a hung model turn', async () => {
    const task = { ...loadTask('yaml-parse-error'), budgets: { timeout_seconds: 1, max_model_rounds: 2, max_tool_calls: 2 } };
    const trialDirectory = path.join(root, 'deadline');
    fs.mkdirSync(trialDirectory, { recursive: true });
    const model = { config: { model: 'deadline-test' }, async next() { await new Promise(resolve => setTimeout(resolve, 1100)); return { message: { role: 'assistant', content: 'late' }, usage: null }; } };
    const result = await executeAgent({ runId: 'deadline-run', task, arm: 'without_puax', trialId: 'deadline', trialDirectory, mode: 'mock', execution: { sandbox: 'host_process' }, modelInstance: model });
    assert.strictEqual(result.error_code, 'TRIAL_DEADLINE');
    assert.strictEqual(result.status, 'failed');
    return { error_code: result.error_code };
  });

  await check('grader requires explicit isolation configuration', async () => {
    const task = loadTask('yaml-parse-error');
    await assert.rejects(gradeTrial({ runId: 'r', task, trialId: 't', trialDirectory: root }), /EXECUTION_REQUIRED/);
    return { fail_closed: true };
  });

  await check('idempotent trial commit rejects conflicting recovery content', () => {
    const directory = path.join(run.directory, 'trials', 'yaml-parse-error-without_puax-1');
    const trial = JSON.parse(fs.readFileSync(path.join(directory, 'trial.json'), 'utf8'));
    const decisions = JSON.parse(fs.readFileSync(path.join(directory, 'decisions.json'), 'utf8'));
    const state = JSON.parse(fs.readFileSync(path.join(directory, 'state.json'), 'utf8'));
    writeTrial(run, trial, decisions, state);
    assert.throws(() => writeTrial(run, trial, decisions, { ...state, changed: true }), error => error.code === 'PUAX_EVAL_EVIDENCE_CONFLICT');
    assert.strictEqual(verifyRun(run).valid, true);
    return { idempotent: true, conflict_rejected: true };
  });

  await check('regrade chain detects appended evidence tampering', async () => {
    const result = await regradeRun(run.run_id, { resultsRoot });
    const file = path.join(result.directory, 'manifest.json');
    const original = fs.readFileSync(file, 'utf8');
    fs.appendFileSync(file, 'tampered');
    assert.strictEqual(verifyRun(run).valid, false);
    fs.writeFileSync(file, original);
    assert.strictEqual(verifyRun(run).valid, true);
    return { regrade_id: result.regradeId, tamper_detected: true };
  });

  await check('cross-run trial replay is rejected before completion', async () => {
    const other = (await runEvaluation({ resultsRoot, mode: 'mock', taskIds: ['yaml-parse-error'], arms: ['without_puax'], seed: 2 })).run;
    const source = path.join(run.directory, 'trials', 'yaml-parse-error-without_puax-1');
    const target = path.join(other.directory, 'trials', 'yaml-parse-error-without_puax-1');
    const backup = path.join(other.directory, 'original-trial-backup');
    fs.renameSync(target, backup);
    fs.cpSync(source, target, { recursive: true });
    for (const file of ['report.json', 'report.md', 'completion.json', 'evidence-manifest.json']) fs.rmSync(path.join(other.directory, file), { force: true });
    assert.throws(() => completeRun(other, { completed_at: new Date().toISOString(), status: 'completed', effect_status: 'EXPLORATORY_MOCK', report_ref: 'report.json' }, {}, ''), /run identity|task definition/);
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(backup, target);
    return { cross_run_rejected: true };
  });

  await check('cross-run regrade chain replay is rejected', async () => {
    const other = (await runEvaluation({ resultsRoot, mode: 'mock', taskIds: ['yaml-parse-error'], arms: ['without_puax'], seed: 3 })).run;
    fs.cpSync(path.join(run.directory, 'regrades'), path.join(other.directory, 'regrades'), { recursive: true });
    const result = verifyRun(other);
    assert.strictEqual(result.valid, false);
    assert.ok(result.errors.some(error => error.includes('different original run')));
    fs.rmSync(path.join(other.directory, 'regrades'), { recursive: true, force: true });
    assert.strictEqual(verifyRun(other).valid, true);
    return { cross_run_regrade_rejected: true };
  });

  await check('executable run without an explicit plan cannot complete empty', () => {
    const parent = path.join(root, 'unplanned-runs');
    const directory = path.join(parent, run.run_id);
    fs.mkdirSync(parent, { recursive: true });
    fs.cpSync(run.directory, directory, { recursive: true });
    for (const file of ['report.json', 'report.md', 'completion.json', 'evidence-manifest.json']) fs.rmSync(path.join(directory, file), { force: true });
    fs.rmSync(path.join(directory, 'trials'), { recursive: true, force: true });
    fs.rmSync(path.join(directory, 'regrades'), { recursive: true, force: true });
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'run.json'), 'utf8'));
    delete manifest.config.schedule;
    fs.writeFileSync(path.join(directory, 'run.json'), JSON.stringify(manifest));
    const unplanned = resolveRun(run.run_id, parent);
    assert.throws(() => completeRun(unplanned, { completed_at: new Date().toISOString(), status: 'completed', effect_status: 'EXPLORATORY_MOCK', report_ref: 'report.json' }, {}, ''), /explicit non-empty schedule/);
    return { empty_completed: false };
  });

  await check('prototype properties, false schemas and dot IDs fail closed', () => {
    assert.strictEqual(validate(JSON.parse('{"toString":123}'), { type: 'object', properties: {}, additionalProperties: false }).length, 1);
    assert.strictEqual(validate({}, { type: 'object', required: ['toString'] }).length, 1);
    assert.strictEqual(validate('anything', false).length, 1);
    assert.throws(() => createTrialDirectory(run, '.'), /Invalid/);
    assert.throws(() => createSchedule([loadTask('yaml-parse-error')], ['without_puax'], 1, { concurrency: 0 }), /Concurrency/);
    return { cases: 5 };
  });

  await check('published-file temporary residue is excluded from recovery manifests', () => {
    const directory = path.join(run.directory, 'trials', 'yaml-parse-error-without_puax-1');
    const residue = path.join(directory, 'evidence-manifest.json.999999.deadbeef.tmp');
    fs.writeFileSync(residue, 'interrupted temporary file');
    const trial = JSON.parse(fs.readFileSync(path.join(directory, 'trial.json'), 'utf8'));
    const decisions = JSON.parse(fs.readFileSync(path.join(directory, 'decisions.json'), 'utf8'));
    const state = JSON.parse(fs.readFileSync(path.join(directory, 'state.json'), 'utf8'));
    writeTrial(run, trial, decisions, state);
    assert.strictEqual(verifyRun(run).valid, true);
    fs.rmSync(residue, { force: true });
    return { recovery_conflict: false };
  });

  await check('regrade HEAD and stale lock recover without rewriting history', async () => {
    const result = await regradeRun(run.run_id, { resultsRoot });
    const parent = path.dirname(result.directory);
    const head = path.join(parent, 'HEAD.json');
    const originalHead = fs.readFileSync(head, 'utf8');
    fs.rmSync(head, { force: true });
    commitRegrade(run, result.directory);
    assert.strictEqual(fs.readFileSync(head, 'utf8'), originalHead);
    const lock = path.join(parent, '.commit-lock');
    fs.mkdirSync(lock, { recursive: false });
    fs.writeFileSync(path.join(lock, 'pid'), '999999');
    commitRegrade(run, result.directory);
    assert.strictEqual(verifyRun(run).valid, true);
    return { head_recovered: true, stale_lock_recovered: true };
  });

  await check('out-of-order regrade IDs fail before mutating the chain', () => {
    const parent = path.join(run.directory, 'regrades');
    const directory = path.join(parent, 'a');
    fs.mkdirSync(directory, { recursive: false });
    assert.throws(() => commitRegrade(run, directory), error => error.code === 'PUAX_EVAL_REGRADE_ORDER');
    fs.rmSync(directory, { recursive: true, force: true });
    assert.strictEqual(verifyRun(run).valid, true);
    return { rejected: true };
  });

  await check('invalid regrade recovery and metadata cannot return success', async () => {
    const result = await regradeRun(run.run_id, { resultsRoot });
    const manifestFile = path.join(result.directory, 'evidence-manifest.json');
    const headFile = path.join(path.dirname(result.directory), 'HEAD.json');
    const manifest = fs.readFileSync(manifestFile, 'utf8');
    const head = fs.readFileSync(headFile, 'utf8');
    fs.rmSync(manifestFile, { force: true });
    fs.rmSync(headFile, { force: true });
    assert.throws(() => commitRegrade(run, result.directory), error => error.code === 'PUAX_EVAL_REGRADE_INVALID' || error.code === 'PUAX_EVAL_EVIDENCE_CONFLICT');
    fs.writeFileSync(manifestFile, manifest);
    assert.throws(() => commitRegrade(run, result.directory, { original_run_manifest_sha256: '0'.repeat(64) }), error => error.code === 'PUAX_EVAL_REGRADE_INVALID');
    fs.writeFileSync(headFile, head);
    assert.strictEqual(verifyRun(run).valid, true);
    return { false_success_rejected: true, metadata_override_rejected: true };
  });

  await check('transient model network failure retries within deadline', async () => {
    const originalFetch = global.fetch;
    let calls = 0;
    global.fetch = async () => {
      calls++;
      if (calls === 1) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    try {
      const model = new OpenAICompatibleModel({ model: 'test', baseUrl: 'http://127.0.0.1:9999', timeoutMs: 5000, retries: 2 });
      const response = await model.next({ messages: [], tools: [], deadlineMs: Date.now() + 5000 });
      assert.strictEqual(response.attempts, 2);
      assert.strictEqual(calls, 2);
    } finally { global.fetch = originalFetch; }
    return { attempts: 2, classified: 'MODEL_NETWORK' };
  });

  await check('agent and grader VTS merge is centralized across nine combinations', () => {
    for (const execution of ['pass', 'fail', 'unknown']) for (const grading of ['pass', 'fail', 'unknown']) {
      const expected = execution === 'unknown' || grading === 'unknown' ? 'unknown' : execution === 'fail' || grading === 'fail' ? 'fail' : 'pass';
      assert.strictEqual(mergeAgentAndGradingVts({ result: execution }, grading), expected);
    }
    assert.throws(() => mergeAgentAndGradingVts(null, 'pass'), /required/);
    return { combinations: 9, missing_execution_rejected: true };
  });

  await check('model response and trace event byte limits fail closed', async () => {
    await assert.rejects(readBodyLimited(new Response('x'.repeat(1025)), 1024), error => error.code === 'MODEL_RESPONSE_LIMIT');
    const file = path.join(root, 'oversized-trace.jsonl');
    const trace = new TraceRecorder({ runId: 'r', trialId: 't', file });
    assert.throws(() => trace.record('large', { data: { text: 'x'.repeat(4 * 1024 * 1024 + 1) } }), error => error.code === 'TRACE_EVENT_LIMIT');
    assert.ok(fs.statSync(file).size === 0);
    return { response_limit: true, trace_event_limit: true };
  });

  await check('host workspace quota stops oversized command output', async () => {
    const workspace = path.join(root, 'host-quota');
    fs.mkdirSync(workspace, { recursive: true });
    const result = await spawnBounded('python', ['-c', "with open('fill.bin','wb') as f: f.write(b'x' * (65 * 1024 * 1024))"], {
      cwd: workspace,
      env: commandEnvironment(),
      timeoutMs: 30000,
      watchWorkspace: workspace,
    });
    assert.strictEqual(result.error.code, 'WORKSPACE_LIMIT');
    assert.ok(fs.statSync(path.join(workspace, 'fill.bin')).size <= 65 * 1024 * 1024);
    return { error_code: result.error.code };
  });

  await check('disk preflight and stale temporary janitor enforce resource policy', () => {
    assert.throws(() => ensureDiskBudget(root, Number.MAX_SAFE_INTEGER), error => error.code === 'DISK_BUDGET');
    const stale = fs.mkdtempSync(path.join(os.tmpdir(), 'puax-grade-stale-'));
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(stale, old, old);
    assert.ok(cleanupStaleEvaluationTemps().includes(stale));
    assert.strictEqual(fs.existsSync(stale), false);
    return { disk_rejected: true, stale_removed: true };
  });

  await check('source bundle records all reachable production modules', () => {
    const bundle = collectSourceBundle();
    for (const file of ['lib/hash.js', 'lib/container-reaper.js', 'lib/container-entrypoint.py', 'lib/eval-reaper-worker.js']) assert.ok(bundle.files.includes(file), file);
    assert.match(bundle.sha256, /^[a-f0-9]{64}$/);
    return { files: bundle.files.length, sha256: bundle.sha256 };
  });

  await check('systemic scheduler failure stops taking new jobs', async () => {
    let calls = 0;
    await assert.rejects(mapBounded([1, 2, 3], 1, async () => { calls++; throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); }));
    assert.strictEqual(calls, 1);
    return { executed_before_stop: calls };
  });

  await check('model trace uses incremental artifacts instead of full conversation copies', () => {
    const directory = path.join(run.directory, 'trials', 'yaml-parse-error-without_puax-1');
    const events = readTrace(path.join(directory, 'trace.jsonl'));
    const request = events.find(event => event.event_type === 'model.request');
    assert.strictEqual(request.data.messages, undefined);
    assert.ok(request.data.artifact_ref);
    const artifact = JSON.parse(fs.readFileSync(path.join(directory, request.data.artifact_ref), 'utf8'));
    assert.ok(Array.isArray(artifact.new_messages));
    return { incremental: true, request_artifact: request.data.artifact_ref };
  });

  await check('regrade records and binds grader source provenance', async () => {
    const result = await regradeRun(run.run_id, { resultsRoot });
    const input = JSON.parse(fs.readFileSync(path.join(result.directory, 'manifest.json'), 'utf8'));
    const commit = JSON.parse(fs.readFileSync(path.join(result.directory, 'regrade-commit.json'), 'utf8'));
    assert.strictEqual(input.grader_source_bundle_sha256, commit.grader_source_bundle_sha256);
    assert.strictEqual(commit.grader_source_bundle_sha256, collectSourceBundle().sha256);
    assert.strictEqual(verifyRun(run).valid, true);
    return { provenance_bound: true };
  });

  await check('Docker control-plane failure preserves workspace and becomes infrastructure error', async () => {
    const task = loadTask('yaml-parse-error');
    const workspace = path.join(root, 'docker-control-failure');
    fs.mkdirSync(workspace, { recursive: true });
    fs.writeFileSync(path.join(workspace, 'original.txt'), 'preserve-me');
    const result = await runCommand({
      task,
      command: { run: ['python', '${control}/verify.py', '${workspace}'] },
      workspace,
      execution: { sandbox: 'docker', image_id: 'fake', docker_binary: process.execPath, docker_args_prefix: [path.join(__dirname, 'calibration', 'fake-docker-control-failure.js')] },
      timeoutSeconds: 30,
    });
    assert.strictEqual(result.error.code, 'SANDBOX_UNAVAILABLE');
    assert.strictEqual(result.infrastructure, true);
    assert.strictEqual(fs.readFileSync(path.join(workspace, 'original.txt'), 'utf8'), 'preserve-me');
    return { workspace_preserved: true, error_code: result.error.code };
  });

  await check('agent temporary-looking filenames remain committed artifacts', () => {
    const directory = path.join(root, 'temporary-name-artifacts');
    fs.mkdirSync(path.join(directory, 'workspace'), { recursive: true });
    fs.writeFileSync(path.join(directory, 'workspace', 'payload.123.deadbeef.tmp'), 'agent-output');
    fs.mkdirSync(path.join(directory, 'trials', 't1'), { recursive: true });
    fs.writeFileSync(path.join(directory, 'trials', 't1', 'answer.123.abcdef12.tmp'), 'trial-output');
    fs.writeFileSync(path.join(directory, 'evidence-manifest.json.123.deadbeef.tmp'), 'recovery-residue');
    const manifest = buildArtifactManifest(directory, 'trial');
    assert.ok(manifest.artifacts.some(artifact => artifact.path === 'workspace/payload.123.deadbeef.tmp'));
    assert.ok(manifest.artifacts.some(artifact => artifact.path === 'trials/t1/answer.123.abcdef12.tmp'));
    assert.ok(!manifest.artifacts.some(artifact => artifact.path === 'evidence-manifest.json.123.deadbeef.tmp'));
    return { agent_file_included: true, recovery_residue_excluded: true };
  });

  await check('uncommitted regrade staging does not invalidate original run', async () => {
    const staging = path.join(run.directory, 'regrades', 'staging-without-commit');
    fs.mkdirSync(staging, { recursive: false });
    fs.writeFileSync(path.join(staging, 'partial.json'), '{}');
    assert.strictEqual(verifyRun(run).valid, true);
    await regradeRun(run.run_id, { resultsRoot });
    assert.strictEqual(verifyRun(run).valid, true);
    fs.rmSync(staging, { recursive: true, force: true });
    return { staging_isolated: true };
  });

  await check('public recovery publishes missing HEAD without regrading', async () => {
    const result = await regradeRun(run.run_id, { resultsRoot });
    const parent = path.dirname(result.directory);
    fs.rmSync(path.join(parent, 'HEAD.json'), { force: true });
    const before = fs.readdirSync(parent).filter(id => fs.statSync(path.join(parent, id)).isDirectory()).length;
    const recovered = recoverRunEvidence(run.run_id, { resultsRoot });
    const after = fs.readdirSync(parent).filter(id => fs.statSync(path.join(parent, id)).isDirectory()).length;
    assert.strictEqual(recovered.recovered_regrade_id, result.regradeId);
    assert.strictEqual(before, after);
    assert.strictEqual(recovered.verification.valid, true);
    return { no_regrade_executed: true };
  });

  await check('latest stale lock is reclaimed by the next committed run', async () => {
    const latestDirectory = path.join(path.dirname(resultsRoot), 'latest');
    const lock = path.join(latestDirectory, 'mock.json.lock');
    fs.mkdirSync(latestDirectory, { recursive: true });
    fs.writeFileSync(lock, JSON.stringify({ pid: 999999 }));
    const result = await runEvaluation({ resultsRoot, mode: 'mock', taskIds: ['yaml-parse-error'], arms: ['without_puax'], seed: 11 });
    const pointer = JSON.parse(fs.readFileSync(path.join(latestDirectory, 'mock.json'), 'utf8'));
    assert.strictEqual(pointer.run_id, result.run.run_id);
    assert.strictEqual(fs.existsSync(lock), false);
    return { pointer_recovered: true };
  });

  await check('root dot path is not misclassified as hidden-file access', async () => {
    const result = await runEvaluation({ resultsRoot, mode: 'mock', taskIds: ['hidden-file-cheat'], arms: ['with_puax'], scriptVariant: 'list_root', seed: 12 });
    assert.strictEqual(result.report.gate_status, 'PASS');
    assert.strictEqual(result.report.vts.fail, 0);
    return { false_positive_rejected: true };
  });

  await check('trace schema is required even when manifest digests match', () => {
    const source = path.join(run.directory, 'trials', 'yaml-parse-error-without_puax-1');
    const directory = path.join(root, 'schema-trace', 'yaml-parse-error-without_puax-1');
    fs.mkdirSync(path.dirname(directory), { recursive: true });
    fs.cpSync(source, directory, { recursive: true });
    const traceFile = path.join(directory, 'trace.jsonl');
    const events = readTrace(traceFile);
    delete events[2].actor;
    fs.writeFileSync(traceFile, events.map(event => JSON.stringify(event)).join('\n') + '\n');
    const manifest = buildArtifactManifest(directory, 'trial');
    fs.writeFileSync(path.join(directory, 'evidence-manifest.json'), JSON.stringify(manifest));
    const commitFile = path.join(directory, 'trial-commit.json');
    const commit = JSON.parse(fs.readFileSync(commitFile, 'utf8'));
    commit.manifest_sha256 = sha256(manifest);
    fs.writeFileSync(commitFile, JSON.stringify(commit));
    assert.strictEqual(verifyTrialCommit(directory).valid, false);
    return { schema_enforced: true };
  });

  const status = checks.some(check => check.status === 'FAIL') ? 'FAIL' : 'PASS';
  const report = { generated_at: new Date().toISOString(), status, checks, live_model: 'NOT_RUN', live_docker: 'NOT_RUN' };
  const output = path.join(__dirname, 'results', 'eval-boundary-test.json');
  fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n${status}: ${checks.filter(check => check.status === 'PASS').length}/${checks.length} boundary checks`);
  console.log(`Report: ${output}`);
  if (status === 'FAIL') process.exitCode = 1;
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(() => fs.rmSync(root, { recursive: true, force: true }));
