const fs = require('fs');
const { runEvaluation, regradeRun } = require('./eval-harness.js');

const [resultsRoot, scenario, timing, target] = process.argv.slice(2);
function inject() {
  const original = fs.linkSync;
  fs.linkSync = (source, destination) => {
    if (destination.endsWith(target)) {
      if (timing === 'before') process.exit(90);
      const result = original(source, destination);
      process.exit(90);
      return result;
    }
    return original(source, destination);
  };
}

async function main() {
  if (scenario === 'trial' || scenario === 'run') {
    inject();
    await runEvaluation({ resultsRoot, mode: 'mock', taskIds: ['yaml-parse-error'], arms: ['without_puax'], seed: 42 });
  } else if (scenario === 'regrade') {
    const result = await runEvaluation({ resultsRoot, mode: 'mock', taskIds: ['yaml-parse-error'], arms: ['without_puax'], seed: 42 });
    inject();
    await regradeRun(result.run.run_id, { resultsRoot });
  } else if (scenario === 'latest') {
    inject();
    await runEvaluation({ resultsRoot, mode: 'mock', taskIds: ['yaml-parse-error'], arms: ['without_puax'], seed: 42 });
  }
}
main().catch(() => process.exit(91));
