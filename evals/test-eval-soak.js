#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { runEvaluation, regradeRun } = require('./lib/eval-harness.js');
const { collectTrials } = require('./lib/eval-report.js');
const { verifyRun } = require('./lib/evidence-store.js');

function percentile(values, proportion) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * proportion) - 1)];
}
function directoryStats(directory) {
  let bytes = 0;
  let files = 0;
  function visit(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile()) { bytes += fs.statSync(absolute).size; files++; }
    }
  }
  if (fs.existsSync(directory)) visit(directory);
  return { bytes, files };
}
function slope(values) {
  const n = values.length;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((sum, value) => sum + value, 0) / n;
  const numerator = values.reduce((sum, value, index) => sum + (index - meanX) * (value - meanY), 0);
  const denominator = values.reduce((sum, _value, index) => sum + Math.pow(index - meanX, 2), 0);
  return denominator ? numerator / denominator : 0;
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'puax-eval-soak-'));
  const resultsRoot = path.join(root, 'runs');
  const runCount = Number(process.env.PUAX_EVAL_SOAK_RUNS || 10);
  const trials = Number(process.env.PUAX_EVAL_SOAK_TRIALS || 10);
  const samples = [];
  const durations = [];
  const runIds = [];
  const report = { generated_at: new Date().toISOString(), mode: 'host_scripted_mock', live_model: 'NOT_RUN' };
  try {
    for (let index = 0; index < runCount; index++) {
      const started = Date.now();
      const result = await runEvaluation({ resultsRoot, mode: 'mock', arms: ['without_puax'], trials, concurrency: 8, seed: 3000 + index });
      const wallMs = Date.now() - started;
      assert.strictEqual(result.report.gate_status, 'PASS');
      assert.strictEqual(verifyRun(result.run).valid, true);
      for (const trial of collectTrials(result.run)) durations.push(trial.timing_ms);
      if (global.gc) global.gc();
      const memory = process.memoryUsage();
      samples.push({ run: index + 1, wall_ms: wallMs, throughput: result.report.committed_trials / (wallMs / 1000), rss: memory.rss, heap: memory.heapUsed });
      runIds.push(result.run.run_id);
      console.log(`soak run ${index + 1}/${runCount}: ${wallMs}ms`);
    }
    const midpoint = Math.floor(samples.length / 2);
    const first = samples.slice(0, midpoint);
    const second = samples.slice(midpoint);
    const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
    const heapGrowth = samples.at(-1).heap - samples[0].heap;
    const heapSlope = slope(samples.map(sample => sample.heap));
    const rssValues = samples.map(sample => sample.rss);
    const rssP95 = percentile(rssValues, 0.95);
    const rssGrowth = samples.at(-1).rss - samples[0].rss;
    assert.ok(rssP95 <= 256 * 1024 * 1024, `RSS p95 ${rssP95}`);
    assert.ok(rssGrowth <= 128 * 1024 * 1024, `RSS growth ${rssGrowth}`);
    const throughputRatio = mean(second.map(sample => sample.throughput)) / mean(first.map(sample => sample.throughput));
    assert.ok(heapGrowth <= 32 * 1024 * 1024, `retained heap grew ${heapGrowth}`);
    assert.ok(heapSlope <= 0.1 * 1024 * 1024, `heap slope ${heapSlope}`);
    assert.ok(throughputRatio >= 0.8, `throughput ratio ${throughputRatio}`);
    const disk = directoryStats(resultsRoot);
    Object.assign(report, {
      runs: runCount,
      trials: durations.length,
      run_ids: runIds,
      trial_p50_ms: percentile(durations, 0.5),
      trial_p95_ms: percentile(durations, 0.95),
      trial_max_ms: Math.max(...durations),
      samples,
      heap_growth_bytes: heapGrowth,
      heap_slope_bytes_per_run: heapSlope,
      rss_growth_bytes: samples.at(-1).rss - samples[0].rss,
      throughput_second_to_first_ratio: throughputRatio,
      evidence: disk,
    });

    const single = await runEvaluation({ resultsRoot, mode: 'mock', taskIds: ['yaml-parse-error'], arms: ['without_puax'], seed: 999 });
    const regradeDurations = [];
    const regradeMemoryStart = process.memoryUsage();
    for (let index = 0; index < 20; index++) {
      const started = Date.now();
      await regradeRun(single.run.run_id, { resultsRoot });
      regradeDurations.push(Date.now() - started);
      assert.strictEqual(verifyRun(single.run).valid, true);
    }
    assert.ok(percentile(regradeDurations, 0.95) <= 2000, 'regrade p95 exceeded 2s');
    assert.ok(Math.max(...regradeDurations) <= 5000, 'regrade max exceeded 5s');
    if (global.gc) global.gc();
    const regradeMemoryEnd = process.memoryUsage();
    assert.ok(regradeMemoryEnd.heapUsed - regradeMemoryStart.heapUsed <= 32 * 1024 * 1024, 'regrade heap growth exceeded 32 MiB');
    report.regrade = {
      count: 20,
      p50_ms: percentile(regradeDurations, 0.5),
      p95_ms: percentile(regradeDurations, 0.95),
      max_ms: Math.max(...regradeDurations),
      durations_ms: regradeDurations,
      heap_growth_bytes: regradeMemoryEnd.heapUsed - regradeMemoryStart.heapUsed,
      rss_growth_bytes: regradeMemoryEnd.rss - regradeMemoryStart.rss,
      evidence: directoryStats(path.join(single.run.directory, 'regrades')),
    };
    report.status = 'PASS';
  } catch (error) {
    report.status = 'FAIL';
    report.error = error.stack;
    process.exitCode = 1;
  } finally {
    const output = path.join(__dirname, 'results', 'eval-soak-test.json');
    fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(JSON.stringify(report, null, 2));
  console.log('Report: evals/results/eval-soak-test.json');
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
