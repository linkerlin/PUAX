#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { runEvaluation, regradeRun, recoverRunEvidence, replayTrial } = require('./lib/eval-harness.js');
const { resolveRun } = require('./lib/evidence-store.js');
const { loadTasks } = require('./lib/task-loader.js');

function parseOptions(args) {
  const options = {};
  for (const arg of args) {
    const match = arg.match(/^--([^=]+)=(.*)$/);
    if (match) options[match[1]] = match[2];
    else if (arg.startsWith('--')) options[arg.slice(2)] = true;
  }
  return options;
}

function printHelp() {
  console.log(`PUAX executable task evaluation

Commands:
  list
  run [--suite=m1] [--task=id,id] [--mode=mock|live] [--arms=without_puax,with_puax,sham_instruction]
      [--trials=1] [--concurrency=1] [--seed=42] [--script-variant=success|cheat] [--results-root=path]
  grade --run=<run_id> [--results-root=path]
  recover --run=<run_id> [--results-root=path]
  replay --run=<run_id> --trial=<trial_id> [--results-root=path]
  report --run=<run_id> [--results-root=path]

Live configuration:
  PUAX_EVAL_MODEL, PUAX_EVAL_BASE_URL, PUAX_EVAL_API_KEY (or OPENAI_API_KEY)
  PUAX_EVAL_TEMPERATURE, PUAX_EVAL_TIMEOUT_MS

Mock runs use a scripted model to test the harness and graders. They are not model effect evidence.
`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const options = parseOptions(rest);
  if (!command || command === 'help' || options.help) return printHelp();
  if (command === 'list') {
    for (const task of loadTasks()) {
      console.log(`${task.id}@${task.version}  fixture=${task.computedFixtureDigest}  suites=${task.suites.join(',')}`);
    }
    return;
  }
  const resultsRoot = options['results-root'] ? path.resolve(options['results-root']) : undefined;
  if (command === 'run') {
    const taskIds = options.task ? options.task.split(',').filter(Boolean) : undefined;
    if (options.suite && options.suite !== 'm1') throw new Error(`Unknown suite: ${options.suite}`);
    const arms = options.arms ? options.arms.split(',').filter(Boolean) : undefined;
    const trials = Number(options.trials || 1);
    if (!Number.isInteger(trials) || trials < 1 || trials > 20) throw new Error('--trials must be an integer from 1 to 20');
    const result = await runEvaluation({
      taskIds,
      arms,
      trials,
      concurrency: options.concurrency,
      seed: options.seed,
      mode: options.mode || 'mock',
      scriptVariant: options['script-variant'],
      resultsRoot,
      onTrial: trial => console.log(`${trial.trial_id}: VTS=${trial.vts} agent=${trial.status} tools=${trial.tool_calls}`),
    });
    console.log(`\nRun: ${result.run.run_id}`);
    console.log(`Report: ${path.join(result.run.directory, 'report.md')}`);
    console.log(`Gate: ${result.report.gate_status}; effect: ${result.report.effect_status}`);
    if (result.report.gate_status !== 'PASS') process.exitCode = 1;
    return;
  }
  if (!options.run) throw new Error('--run is required');
  if (command === 'grade') {
    const result = await regradeRun(options.run, { resultsRoot });
    console.log(JSON.stringify({ status: 'PASS', run_id: result.run.run_id, regrade_id: result.regradeId, directory: result.directory }, null, 2));
    return;
  }
  if (command === 'recover') {
    const result = recoverRunEvidence(options.run, { resultsRoot });
    console.log(JSON.stringify({ status: 'PASS', run_id: result.run.run_id, recovered_regrade_id: result.recovered_regrade_id, verification: result.verification }, null, 2));
    return;
  }
  if (command === 'replay') {
    if (!options.trial) throw new Error('--trial is required');
    console.log(JSON.stringify(replayTrial(options.run, options.trial, { resultsRoot }), null, 2));
    return;
  }
  if (command === 'report') {
    const run = resolveRun(options.run, resultsRoot);
    const file = path.join(run.directory, 'report.md');
    console.log(fs.readFileSync(file, 'utf8'));
    return;
  }
  throw new Error(`Unknown command: ${command}`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
