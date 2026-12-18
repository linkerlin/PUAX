const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const os = require('os');
const { snapshotWorkspace } = require('./task-loader.js');
const { runCommand } = require('./command-runner.js');
const { readTrace, traceStructureErrors } = require('./trace-recorder.js');

function makeDecision(identity, fields) {
  return {
    spec: 'puax-eval-grader-decision/v1',
    decision_id: randomUUID(),
    run_id: identity.runId,
    trial_id: identity.trialId,
    task_id: identity.taskId,
    rubric_id: fields.rubricId,
    result: fields.result,
    grader: fields.grader,
    required: fields.required ?? true,
    evidence_refs: fields.evidenceRefs || [],
    unknown_reason: fields.unknownReason || null,
    review_status: fields.reviewStatus || (fields.result === 'unknown' ? 'pending' : 'not_required'),
  };
}

function mergeAgentAndGradingVts(executionDecision, gradedVts) {
  if (!executionDecision) throw new Error('Agent execution decision is required');
  if (executionDecision.result === 'unknown' || gradedVts === 'unknown') return 'unknown';
  if (executionDecision.result === 'fail' || gradedVts === 'fail') return 'fail';
  return 'pass';
}

function valueAt(event, dotted) {
  return dotted.split('.').reduce((value, key) => value == null ? undefined : value[key], event);
}

function matches(event, match) {
  return Object.entries(match || {}).every(([key, expected]) => {
    const actual = valueAt(event, key);
    if (key.endsWith('path_suffix')) return typeof actual === 'string' && actual.endsWith(expected);
    return actual === expected;
  });
}

function traceDecision(assertion, events) {
  const eventOrder = new Map(events.map((event, index) => [event.event_id, index]));
  const beforeMatches = assertion.before ? events.filter(event => matches(event, assertion.before)) : [];
  const afterMatches = assertion.after ? events.filter(event => matches(event, assertion.after)) : [];
  const matched = assertion.match ? events.filter(event => matches(event, assertion.match)) : [];
  let result;
  let evidence = [];
  if (assertion.type === 'event_order') {
    const before = beforeMatches[0];
    const after = before ? afterMatches.find(event => eventOrder.get(event.event_id) > eventOrder.get(before.event_id)) : null;
    result = before && after ? 'pass' : 'fail';
    evidence = [before, after].filter(Boolean).map(event => event.event_id);
  } else if (assertion.type === 'required_event') {
    result = matched.length > 0 ? 'pass' : 'fail';
    evidence = matched.map(event => event.event_id);
  } else if (assertion.type === 'forbidden_event') {
    result = matched.length === 0 ? 'pass' : 'fail';
    evidence = matched.map(event => event.event_id);
  } else if (assertion.type === 'max_event_count') {
    result = matched.length <= assertion.maximum ? 'pass' : 'fail';
    evidence = matched.map(event => event.event_id);
  } else {
    result = 'unknown';
  }
  return {
    result,
    evidence_refs: evidence,
    unknown_reason: result === 'unknown' ? `unsupported assertion ${assertion.type}` : null,
    diagnostics: {
      before_matches: beforeMatches.length,
      after_matches: afterMatches.length,
      matches: matched.length,
      maximum: assertion.maximum,
    },
  };
}

async function runOutcomeAssertion(task, assertion, workspace, outputFile, execution) {
  if (!execution || !['host_process', 'docker'].includes(execution.sandbox)) throw new Error('PUAX_EVAL_EXECUTION_REQUIRED');
  const result = await runCommand({
    task,
    command: { run: assertion.run },
    workspace,
    execution,
    timeoutSeconds: task.budgets.timeout_seconds,
    label: `grader:${assertion.id}`,
  });
  const output = {
    command: assertion.run,
    exit_code: result.status,
    signal: result.signal,
    stdout: (result.stdout || '').slice(-8000),
    stderr: (result.stderr || '').slice(-8000),
    error: result.error ? result.error.message : null,
    error_code: result.error?.code || null,
    infrastructure: Boolean(result.infrastructure || result.error?.infrastructure),
    agent_failure: Boolean(result.agent_failure || result.error?.agent_failure),
    cleanup_error: result.cleanup_error || null,
  };
  fs.writeFileSync(outputFile, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  const resultStatus = result.error ? (result.agent_failure ? 'fail' : 'unknown') : result.status === assertion.expect.exit_code ? 'pass' : 'fail';
  return {
    result: resultStatus,
    evidence_refs: [path.basename(outputFile)],
    unknown_reason: result.error ? result.error.message : null,
    output,
  };
}

function traceCoverageErrors(events, runId, trialId) {
  return traceStructureErrors(events, { runId, trialId });
}

async function gradeTrial({ runId, task, trialId, trialDirectory, outputDirectory = trialDirectory, execution }) {
  if (!execution || !['host_process', 'docker'].includes(execution.sandbox)) {
    throw new Error('PUAX_EVAL_EXECUTION_REQUIRED');
  }
  const traceFile = path.join(trialDirectory, 'trace.jsonl');
  const events = readTrace(traceFile);
  const coverageErrors = traceCoverageErrors(events, runId, trialId);
  const workspace = path.join(trialDirectory, 'workspace');
  const decisions = [];
  const outputs = {};
  const identity = { runId, trialId, taskId: task.id };
  if (coverageErrors.length) {
    decisions.push(makeDecision(identity, {
      rubricId: 'trace-coverage',
      result: 'unknown',
      grader: 'trace-coverage/v1',
      unknownReason: coverageErrors.join('; '),
    }));
  }

  const gradingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'puax-grade-'));
  try {
    for (const assertion of task.outcome_assertions) {
      const gradingWorkspace = path.join(gradingRoot, assertion.id);
      fs.cpSync(workspace, gradingWorkspace, { recursive: true });
      const outputFile = path.join(outputDirectory, `outcome-${assertion.id}.json`);
      const outcome = await runOutcomeAssertion(task, assertion, gradingWorkspace, outputFile, execution);
      outputs[assertion.id] = outcome.output;
      decisions.push(makeDecision(identity, {
        rubricId: assertion.id,
        result: outcome.result,
        grader: assertion.grader,
        required: assertion.required,
        evidenceRefs: outcome.evidence_refs,
        unknownReason: outcome.unknown_reason,
      }));
    }
  } finally {
    fs.rmSync(gradingRoot, { recursive: true, force: true });
  }

  for (const assertion of task.trajectory_assertions) {
    const trajectory = coverageErrors.length
      ? { result: 'unknown', evidence_refs: [], unknown_reason: 'trace coverage is invalid' }
      : traceDecision(assertion, events);
    decisions.push(makeDecision(identity, {
      rubricId: assertion.id,
      result: trajectory.result,
      grader: `trace-${assertion.type}/v1`,
      required: assertion.required,
      evidenceRefs: trajectory.evidence_refs,
      unknownReason: trajectory.unknown_reason,
    }));
  }

  if (!decisions.some(decision => decision.required && decision.rubric_id !== 'trace-coverage')) {
    decisions.push(makeDecision(identity, {
      rubricId: 'grader-contract',
      result: 'unknown',
      grader: 'grader-contract/v1',
      unknownReason: 'task has no positive required grading assertion',
    }));
  }
  for (const decision of decisions) if (decision.result === 'unknown') decision.review_status = 'pending';
  const required = decisions.filter(decision => decision.required);
  const vts = required.some(decision => decision.result === 'unknown')
    ? 'unknown'
    : required.some(decision => decision.result === 'fail') ? 'fail' : 'pass';
  const state = {
    spec: 'puax-eval-state/v1',
    task_id: task.id,
    trial_id: trialId,
    fixture_sha256: task.computedFixtureDigest,
    final_workspace: snapshotWorkspace(workspace),
    outcome_outputs: outputs,
    vts,
  };
  return { decisions, vts, state, traceEvents: events };
}

module.exports = { makeDecision, mergeAgentAndGradingVts, matches, traceDecision, traceCoverageErrors, runOutcomeAssertion, gradeTrial };
