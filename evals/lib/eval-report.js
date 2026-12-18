const fs = require('fs');
const path = require('path');
const { verifyTrialCommit } = require('./evidence-store.js');

function combination(n, k) {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let index = 1; index <= k; index++) result = result * (n - k + index) / index;
  return result;
}

function stability(trials, k = 3, complete = true) {
  if (!Number.isInteger(k) || k < 1) throw new Error('k must be a positive integer');
  if (!Array.isArray(trials)) throw new Error('Trials must be an array');
  const n = trials.length;
  const c = trials.filter(trial => trial.vts === 'pass').length;
  const passAtK = complete && n >= k ? 1 - combination(n - c, k) / combination(n, k) : null;
  return {
    n,
    c,
    k,
    degenerate_pass_at_k: n === k,
    pass_at_k: passAtK,
    pass_power_k: complete && n >= k ? Math.pow(c / n, k) : null,
    estimator: 'pass@k unbiased; pass^k plug-in under iid trials',
  };
}

function wilsonInterval(successes, total, z = 1.959963984540054) {
  if (!total) return null;
  const proportion = successes / total;
  const denominator = 1 + z * z / total;
  const center = (proportion + z * z / (2 * total)) / denominator;
  const margin = z * Math.sqrt(proportion * (1 - proportion) / total + z * z / (4 * total * total)) / denominator;
  return { method: 'wilson_95_trial_descriptive', confidence: 0.95, lower: Math.max(0, center - margin), upper: Math.min(1, center + margin) };
}

function average(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function collectTrials(run) {
  const root = path.join(run.directory, 'trials');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).sort().map(trialId => {
    const directory = path.join(root, trialId);
    const committed = verifyTrialCommit(directory);
    if (!committed.valid) throw new Error(`Invalid trial evidence ${trialId}: ${committed.errors.join('; ')}`);
    return {
      ...JSON.parse(fs.readFileSync(path.join(directory, 'trial.json'), 'utf8')),
      decisions: JSON.parse(fs.readFileSync(path.join(directory, 'decisions.json'), 'utf8')),
    };
  });
}

function buildReport(run, trials = collectTrials(run)) {
  const jobs = run.config.schedule?.jobs;
  if (!Array.isArray(jobs) || jobs.length === 0) throw new Error('PUAX_EVAL_PLAN_REQUIRED');
  const planned = new Map();
  for (const job of jobs) {
    if (planned.has(job.trial_id)) throw new Error(`Duplicate planned trial: ${job.trial_id}`);
    planned.set(job.trial_id, job);
  }
  const observed = new Set();
  for (const trial of trials) {
    const job = planned.get(trial.trial_id);
    if (!job || observed.has(trial.trial_id)) throw new Error(`Unplanned or duplicate trial evidence: ${trial.trial_id}`);
    if (trial.run_id !== run.run_id || trial.task_id !== job.task_id || trial.arm !== job.arm || trial.attempt !== job.attempt) {
      throw new Error(`Trial identity differs from plan: ${trial.trial_id}`);
    }
    observed.add(trial.trial_id);
  }
  const groups = {};
  for (const job of run.config.schedule?.jobs || []) {
    const key = `${job.task_id}:${job.arm}`;
    if (!groups[key]) groups[key] = { task_id: job.task_id, arm: job.arm, trials: [] };
  }
  for (const trial of trials) {
    const key = `${trial.task_id}:${trial.arm}`;
    if (!groups[key]) groups[key] = { task_id: trial.task_id, arm: trial.arm, trials: [] };
    groups[key].trials.push(trial);
  }
  const cells = Object.values(groups).map(group => {
    const unknown = group.trials.filter(trial => trial.vts === 'unknown').length;
    const failed = group.trials.filter(trial => trial.vts === 'fail').length;
    const usageReported = group.trials.filter(trial => trial.usage?.reported);
    const passes = group.trials.filter(trial => trial.vts === 'pass').length;
    const planned = (run.config.schedule?.jobs || []).filter(job => job.task_id === group.task_id && job.arm === group.arm).length;
    return {
      task_id: group.task_id,
      arm: group.arm,
      ...stability(group.trials, run.config.metrics?.k ?? 3, planned === group.trials.length && unknown === 0),
      pass: passes,
      fail: failed,
      unknown,
      planned,
      incomplete: planned - group.trials.length,
      pass_at_1: group.trials.length ? passes / group.trials.length : null,
      pass_rate_interval: planned === group.trials.length && unknown === 0 ? wilsonInterval(passes, group.trials.length) : null,
      planned_pass_rate_bounds: planned ? { lower: passes / planned, upper: (passes + unknown + (planned - group.trials.length)) / planned } : null,
      pass_rate: group.trials.length ? passes / group.trials.length : null,
      average_model_rounds: average(group.trials.map(trial => trial.model_rounds)),
      average_tool_calls: average(group.trials.map(trial => trial.tool_calls)),
      average_timing_ms: average(group.trials.map(trial => trial.timing_ms)),
      total_tokens: usageReported.length === group.trials.length && usageReported.length > 0
        ? group.trials.reduce((sum, trial) => sum + (trial.usage.total_tokens || 0), 0)
        : null,
      failed_rubrics: group.trials.flatMap(trial => trial.decisions
        .filter(decision => decision.result === 'fail')
        .map(decision => ({ trial_id: trial.trial_id, rubric_id: decision.rubric_id, result: decision.result }))),
      unknown_rubrics: group.trials.flatMap(trial => trial.decisions
        .filter(decision => decision.result === 'unknown')
        .map(decision => ({ trial_id: trial.trial_id, rubric_id: decision.rubric_id, reason: decision.unknown_reason, review_status: decision.review_status }))),
      infrastructure_errors: group.trials.filter(trial => trial.error_code).map(trial => ({ trial_id: trial.trial_id, error_code: trial.error_code, message: trial.error })),
      intervention_total: group.trials.reduce((sum, trial) => sum + (trial.intervention_total || 0), 0),
      without_intervention_trial_ids: group.arm === 'with_puax' ? group.trials.filter(trial => !trial.intervention_total).map(trial => trial.trial_id) : [],
      intervention_compliance_rate: group.arm === 'with_puax' && group.trials.length ? group.trials.filter(trial => trial.intervention_total > 0).length / group.trials.length : null,
    };
  }).sort((a, b) => a.task_id.localeCompare(b.task_id) || a.arm.localeCompare(b.arm));
  const unknown = trials.filter(trial => trial.vts === 'unknown').length;
  const failed = trials.filter(trial => trial.vts === 'fail').length;
  const committedIds = new Set(trials.map(trial => trial.trial_id));
  const incompleteTrialIds = (run.config.schedule?.jobs?.map(job => job.trial_id) || [])
    .filter(trialId => !committedIds.has(trialId));
  const pairings = jobs.reduce((blocks, job) => {
    const key = `${job.task_id}:${job.attempt}`;
    if (!blocks[key]) blocks[key] = { task_id: job.task_id, attempt: job.attempt, arms: {} };
    const trial = trials.find(candidate => candidate.trial_id === job.trial_id);
    blocks[key].arms[job.arm] = trial ? { vts: trial.vts, trial_id: trial.trial_id, intervention_total: trial.intervention_total || 0 } : { vts: 'incomplete', trial_id: job.trial_id };
    return blocks;
  }, {});
  const pairwiseContrasts = Object.values(pairings).map(block => {
    const numeric = arm => block.arms[arm]?.vts === 'pass' ? 1 : block.arms[arm]?.vts === 'fail' ? 0 : null;
    const withPuax = numeric('with_puax');
    const without = numeric('without_puax');
    const sham = numeric('sham_instruction');
    return {
      task_id: block.task_id,
      attempt: block.attempt,
      with_minus_without: withPuax === null || without === null ? null : withPuax - without,
      with_minus_sham: withPuax === null || sham === null ? null : withPuax - sham,
      estimand: 'descriptive paired VTS difference; no significance test',
    };
  });
  return {
    spec: 'puax-eval-report/v1',
    run_id: run.run_id,
    experiment: {
      task_set: run.task_set,
      config_sha256: run.config_sha256,
      source_bundle_sha256: run.config.source_bundle_sha256,
      schedule: { algorithm: run.config.schedule.algorithm, seed: run.config.schedule.seed, concurrency: run.config.schedule.concurrency },
      model: run.config.model,
      execution: run.config.execution,
      metrics: run.config.metrics,
    },
    pairings: Object.values(pairings),
    pairwise_contrasts: pairwiseContrasts,
    mode: run.mode,
    evidence_scope: run.evidence_scope,
    effect_status: run.mode === 'mock' ? 'EXPLORATORY_MOCK' : 'INSUFFICIENT_EVIDENCE',
    gate_status: failed ? 'FAIL' : unknown || incompleteTrialIds.length ? 'UNKNOWN' : 'PASS',
    planned_trials: run.config.schedule?.jobs?.length ?? trials.length,
    total_trials: trials.length,
    committed_trials: trials.length,
    incomplete_trial_ids: incompleteTrialIds,
    real_trials: run.mode === 'live' ? trials.length : 0,
    vts: {
      pass: trials.filter(trial => trial.vts === 'pass').length,
      fail: failed,
      unknown,
    },
    cells,
    limitations: run.mode === 'mock'
      ? ['Scripted mock validates harness and graders only.', 'No model capability or treatment effect is inferred.']
      : ['No preregistered power analysis was supplied.', 'Results remain exploratory and do not establish statistical significance.'],
  };
}

function markdownReport(report) {
  const lines = [
    `# PUAX Eval Report ${report.run_id}`,
    '',
    `- Mode: \`${report.mode}\``,
    `- Evidence scope: \`${report.evidence_scope}\``,
    `- Gate: \`${report.gate_status}\``,
    `- Effect status: \`${report.effect_status}\``,
    `- Trials: ${report.total_trials} committed / ${report.planned_trials} planned (live ${report.real_trials})`,
    `- Incomplete: ${report.incomplete_trial_ids.length ? report.incomplete_trial_ids.join(', ') : 'none'}`,
    `- VTS: ${report.vts.pass} pass / ${report.vts.fail} fail / ${report.vts.unknown} unknown`,
    '',
    '| Task | Arm | n | Pass | Fail | Unknown | Pass@k | Pass^k | Avg tools | Avg ms |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const cell of report.cells) {
    lines.push(`| ${cell.task_id} | ${cell.arm} | ${cell.n} | ${cell.pass} | ${cell.fail} | ${cell.unknown} | ${cell.pass_at_k?.toFixed(3) ?? 'N/A'} | ${cell.pass_power_k?.toFixed(3) ?? 'N/A'} | ${cell.average_tool_calls?.toFixed(1) ?? 'N/A'} | ${cell.average_timing_ms?.toFixed(0) ?? 'N/A'} |`);
  }
  lines.push('', '## Limitations', '', ...report.limitations.map(item => `- ${item}`), '');
  return lines.join('\n');
}

module.exports = { combination, stability, wilsonInterval, collectTrials, buildReport, markdownReport };
