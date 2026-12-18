const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { spawnSync } = require('child_process');
const {
  createRun,
  DEFAULT_RUNS_ROOT,
  ensureDiskBudget,
  createTrialDirectory,
  writeTrial,
  completeRun,
  resolveRun,
  writeJsonImmutable,
  sha256,
  verifyRun,
  commitRegrade,
  recoverRegradeHead,
  syncDirectory,
} = require('./evidence-store.js');
const { loadTasks, snapshotWorkspace } = require('./task-loader.js');
const { executeAgent } = require('./agent-runner.js');
const { makeDecision, mergeAgentAndGradingVts, gradeTrial } = require('./deterministic-grader.js');
const { buildReport, markdownReport, collectTrials } = require('./eval-report.js');
const { readTrace, traceStructureErrors } = require('./trace-recorder.js');
const { preflightExecution } = require('./command-runner.js');
const { createSchedule, mapBounded } = require('./eval-scheduler.js');

function gitState() {
  const commit = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
  const dirty = spawnSync('git', ['status', '--porcelain'], { encoding: 'utf8' });
  return {
    commit: commit.status === 0 ? commit.stdout.trim() : 'unknown',
    dirty: dirty.status === 0 ? Boolean(dirty.stdout.trim()) : null,
  };
}

function collectSourceBundle() {
  const root = path.join(__dirname, '..');
  const files = {};
  const visited = new Set();
  function visit(moduleId) {
    if (visited.has(moduleId) || !moduleId.startsWith(__dirname)) return;
    visited.add(moduleId);
    const cached = require.cache[moduleId];
    if (!cached) return;
    const relative = path.relative(root, moduleId).replace(/\\/g, '/');
    files[relative] = fs.readFileSync(moduleId, 'utf8');
    for (const child of cached.children) visit(child.id);
  }
  visit(__filename);
  for (const ancillary of ['container-entrypoint.py', 'eval-reaper-worker.js']) {
    const file = path.join(__dirname, ancillary);
    files[`lib/${ancillary}`] = fs.readFileSync(file, 'utf8');
  }
  const schemas = path.join(root, 'schemas');
  for (const name of fs.readdirSync(schemas).sort()) files[`schemas/${name}`] = fs.readFileSync(path.join(schemas, name), 'utf8');
  const ordered = Object.fromEntries(Object.keys(files).sort().map(name => [name, files[name]]));
  return { files: Object.keys(ordered), sha256: sha256(ordered) };
}

function sourceBundleDigest() {
  return collectSourceBundle().sha256;
}

function sanitizedBaseUrl(value) {
  if (value === null) return null;
  const url = new URL(value);
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

function modelConfiguration(mode, overrides = {}) {
  return {
    provider: mode === 'mock' ? 'scripted' : 'openai_compatible',
    model: mode === 'mock' ? 'puax-scripted-agent/v1' : overrides.model || process.env.PUAX_EVAL_MODEL || '',
    base_url: sanitizedBaseUrl(mode === 'mock' ? null : overrides.baseUrl || process.env.PUAX_EVAL_BASE_URL || 'http://127.0.0.1:11434/v1'),
    temperature: Number(overrides.temperature || process.env.PUAX_EVAL_TEMPERATURE || 0.2),
    timeout_ms: Number(overrides.timeoutMs || process.env.PUAX_EVAL_TIMEOUT_MS || 120000),
    retries: Number(overrides.retries || process.env.PUAX_EVAL_MODEL_RETRIES || 2),
  };
}

function modelOptions(mode) {
  const config = modelConfiguration(mode);
  return {
    model: config.model,
    baseUrl: mode === 'live' ? process.env.PUAX_EVAL_BASE_URL || 'http://127.0.0.1:11434/v1' : null,
    temperature: config.temperature,
    timeoutMs: config.timeout_ms,
    retries: config.retries,
    apiKey: mode === 'live' ? process.env.PUAX_EVAL_API_KEY || process.env.OPENAI_API_KEY || '' : '',
  };
}

async function runEvaluation(options) {
  const tasks = loadTasks(options.taskIds);
  const arms = options.arms || ['without_puax', 'with_puax', 'sham_instruction'];
  const trialsPerTask = options.trials ?? 1;
  const mode = options.mode || 'mock';
  const diskPreflight = ensureDiskBudget(options.resultsRoot || DEFAULT_RUNS_ROOT, Number(process.env.PUAX_EVAL_MIN_FREE_BYTES || 5 * 1024 * 1024 * 1024));
  const execution = preflightExecution(mode);
  if (mode === 'live' && !modelOptions(mode).model) throw new Error('Live mode requires PUAX_EVAL_MODEL');
  const schedule = createSchedule(tasks, arms, trialsPerTask, { seed: options.seed, concurrency: options.concurrency });
  const sourceBundle = collectSourceBundle();
  const config = {
    model: modelConfiguration(mode),
    execution,
    disk_preflight: diskPreflight,
    evidence_limits: { trial_bytes: 256 * 1024 * 1024, run_bytes: 4 * 1024 * 1024 * 1024, trace_bytes: 64 * 1024 * 1024 },
    runtime_version: require('../../puax-mcp-server/package.json').version,
    source_bundle_sha256: sourceBundle.sha256,
    source_bundle_files: sourceBundle.files,
    node: process.version,
    platform: process.platform,
    git: gitState(),
    script_variant: options.scriptVariant || 'success',
    schedule,
    metrics: { k: 3, pass_power_estimator: 'plug_in_iid', interval: 'wilson_95_trial_descriptive' },
  };
  const run = createRun({
    spec: 'puax-eval-run/v1',
    mode,
    evidence_scope: 'executable_task',
    created_at: new Date().toISOString(),
    task_set: options.taskSet || 'm1-vertical-slice',
    tasks: tasks.map(task => ({ id: task.id, version: task.version, fixture_sha256: task.computedFixtureDigest, task_sha256: sha256(fs.readFileSync(task.file)) })),
    arms,
    trials_per_task: trialsPerTask,
    config,
    config_sha256: sha256(config),
    status: 'running',
    effect_status: mode === 'mock' ? 'EXPLORATORY_MOCK' : 'INSUFFICIENT_EVIDENCE',
  }, { root: options.resultsRoot });

  await mapBounded(schedule.jobs, schedule.concurrency, async job => {
    const task = tasks.find(candidate => candidate.id === job.task_id);
    const { arm, attempt } = job;
    const trialId = job.trial_id;
    const directory = createTrialDirectory(run, trialId);
    try {
      const agent = await executeAgent({
        runId: run.run_id,
        task,
        arm,
        trialId,
        trialDirectory: directory,
        mode,
        modelOptions: modelOptions(mode),
        scriptVariant: options.scriptVariant,
        execution,
      });
      const preGrade = {
        spec: 'puax-eval-agent-final-state/v1',
        captured_at: new Date().toISOString(),
        ...snapshotWorkspace(agent.workspace),
      };
      writeJsonImmutable(path.join(directory, 'agent-final-state.json'), preGrade);
      const graded = await gradeTrial({ runId: run.run_id, task, trialId, trialDirectory: directory, execution });
      const postGradeDigest = snapshotWorkspace(agent.workspace).workspace_sha256;
      if (postGradeDigest !== preGrade.workspace_sha256) {
        throw new Error(`Grader modified agent workspace for ${trialId}`);
      }
      graded.state.final_workspace = {
        workspace_sha256: preGrade.workspace_sha256,
        files: preGrade.files,
      };
      const executionDecision = makeDecision({ runId: run.run_id, trialId, taskId: task.id }, {
        rubricId: 'agent-execution-state',
        result: agent.status === 'completed' ? 'pass' : agent.status === 'unknown' ? 'unknown' : 'fail',
        grader: 'agent-lifecycle/v1',
        unknownReason: agent.status === 'unknown' ? `${agent.error_code || 'UNKNOWN'}: ${agent.error}` : null,
      });
      const decisions = [executionDecision, ...graded.decisions];
      const vts = mergeAgentAndGradingVts(executionDecision, graded.vts);
      const trial = {
        spec: 'puax-eval-trial/v1',
        trial_id: trialId,
        run_id: run.run_id,
        task_id: task.id,
        task_version: task.version,
        arm,
        attempt,
        status: agent.status,
        vts,
        started_at: agent.started_at,
        ended_at: agent.ended_at,
        fixture_sha256: task.computedFixtureDigest,
        trace_ref: 'trace.jsonl',
        state_ref: 'state.json',
        decisions_ref: 'decisions.json',
        model_rounds: agent.model_rounds,
        tool_calls: agent.tool_calls,
        usage: agent.usage,
        timing_ms: agent.timing_ms,
        error: agent.error,
        error_code: agent.error_code,
        intervention: agent.intervention,
        intervention_total: agent.intervention_total,
      };
      writeTrial(run, trial, decisions, { ...graded.state, vts, agent: {
        status: agent.status,
        compacted: agent.compacted,
        model: agent.model_config,
        error: agent.error,
        error_code: agent.error_code,
        intervention: agent.intervention,
      } });
      if (options.onTrial) options.onTrial(trial, run);
    } catch (error) {
      if (fs.existsSync(path.join(directory, 'trial-commit.json'))) throw error;
      writeJsonImmutable(path.join(directory, 'infrastructure-error.json'), {
        spec: 'puax-eval-infrastructure-error/v1',
        trial_id: trialId,
        message: error.message,
        stack: error.stack,
        recorded_at: new Date().toISOString(),
      });
      const quarantine = path.join(run.directory, 'quarantine', trialId);
      fs.mkdirSync(path.dirname(quarantine), { recursive: true });
      fs.renameSync(directory, quarantine);
      syncDirectory(path.dirname(directory));
      syncDirectory(path.dirname(quarantine));
      syncDirectory(run.directory);
      if (['ENOSPC', 'DISK_BUDGET', 'RUN_EVIDENCE_LIMIT', 'EACCES'].includes(error.code)) throw error;
    }
  });
  const report = buildReport(run);
  const markdown = markdownReport(report);
  const completion = {
    completed_at: new Date().toISOString(),
    status: 'completed',
    effect_status: report.effect_status,
    report_ref: 'report.json',
  };
  completeRun(run, completion, report, markdown);
  return { run: { ...run, ...completion }, report, markdown };
}

async function regradeRun(reference, options = {}) {
  const run = resolveRun(reference, options.resultsRoot);
  if (!run.config.execution) throw new Error('STALE: run has no recorded execution isolation configuration');
  recoverRegradeHead(run);
  const before = verifyRun(run);
  if (!before.valid) throw new Error(`Cannot regrade invalid run: ${before.errors.join('; ')}`);
  const regradeId = `regrade-${new Date().toISOString().replace(/[-:]/g, '').replace('.', '')}-${randomUUID().slice(0, 8)}`;
  const root = path.join(run.directory, 'regrades', regradeId);
  fs.mkdirSync(path.dirname(root), { recursive: true });
  fs.mkdirSync(root, { recursive: false });
  for (const original of collectTrials(run)) {
    const task = loadTasks([original.task_id])[0];
    if (task.version !== original.task_version || task.computedFixtureDigest !== original.fixture_sha256) {
      throw new Error(`STALE: ${original.trial_id} task or fixture differs from the recorded version`);
    }
    const directory = path.join(run.directory, 'trials', original.trial_id);
    const outputDirectory = path.join(root, original.trial_id);
    fs.mkdirSync(outputDirectory, { recursive: false });
    const graded = await gradeTrial({ runId: run.run_id, task, trialId: original.trial_id, trialDirectory: directory, outputDirectory, execution: run.config.execution });
    const execution = original.decisions.find(decision => decision.rubric_id === 'agent-execution-state');
    if (!execution) throw new Error(`STALE: ${original.trial_id} has no agent execution decision`);
    const regradedVts = mergeAgentAndGradingVts(execution, graded.vts);
    writeJsonImmutable(path.join(outputDirectory, 'decisions.json'), {
      trial_id: original.trial_id,
      original_trial_commit_sha256: sha256(fs.readFileSync(path.join(directory, 'trial-commit.json'))),
      original_vts: original.vts,
      regraded_vts: regradedVts,
      decisions: [execution, ...graded.decisions],
    });
  }
  const graderSourceDigest = sourceBundleDigest();
  writeJsonImmutable(path.join(root, 'manifest.json'), {
    spec: 'puax-eval-regrade/v1',
    run_id: run.run_id,
    regrade_id: regradeId,
    original_run_manifest_sha256: run.manifest_sha256,
    grader_source_bundle_sha256: graderSourceDigest,
    created_at: new Date().toISOString(),
    note: 'Regrade artifacts are additive; original trials and traces are unchanged.',
  });
  commitRegrade(run, root, { original_run_manifest_sha256: run.manifest_sha256, grader_source_bundle_sha256: graderSourceDigest });
  const after = verifyRun(run);
  if (!after.valid) throw new Error(`Regrade modified original evidence: ${after.errors.join('; ')}`);
  return { run, regradeId, directory: root };
}

function recoverRunEvidence(reference, options = {}) {
  const run = resolveRun(reference, options.resultsRoot);
  const recovered = recoverRegradeHead(run);
  const verification = verifyRun(run);
  if (!verification.valid) throw new Error(`Run recovery failed: ${verification.errors.join('; ')}`);
  return { run, recovered_regrade_id: recovered?.regrade_id || null, verification };
}

function replayTrial(reference, trialId, options = {}) {
  const run = resolveRun(reference, options.resultsRoot);
  const integrity = verifyRun(run);
  if (!integrity.valid) throw new Error(`Invalid run evidence: ${integrity.errors.join('; ')}`);
  const directory = path.join(run.directory, 'trials', trialId);
  const trial = JSON.parse(fs.readFileSync(path.join(directory, 'trial.json'), 'utf8'));
  const state = JSON.parse(fs.readFileSync(path.join(directory, 'state.json'), 'utf8'));
  const events = readTrace(path.join(directory, 'trace.jsonl'));
  const traceErrors = traceStructureErrors(events, { runId: run.run_id, trialId });
  if (traceErrors.length) throw new Error(`Trace structure invalid: ${traceErrors.join('; ')}`);
  const actualDigest = snapshotWorkspace(path.join(directory, 'workspace')).workspace_sha256;
  if (actualDigest !== state.final_workspace.workspace_sha256) throw new Error('Final workspace digest differs from recorded state');
  const toolCalls = events.filter(event => event.event_type === 'tool.call').length;
  if (toolCalls !== trial.tool_calls) throw new Error('Tool call count differs from trial record');
  return {
    status: 'PASS',
    verification_mode: 'evidence_verification_no_execution',
    run_id: run.run_id,
    trial_id: trialId,
    events: events.length,
    tool_calls: toolCalls,
    final_state_match: true,
    side_effects_executed: 0,
    event_types: events.map(event => event.event_type),
  };
}

module.exports = { runEvaluation, regradeRun, recoverRunEvidence, replayTrial, modelConfiguration, collectSourceBundle };
