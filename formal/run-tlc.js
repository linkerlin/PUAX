#!/usr/bin/env node

const { spawnSync } = require('child_process');
const { createHash } = require('crypto');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');

const root = __dirname;
const specs = join(root, 'specs');
const results = join(root, 'results');
const lock = JSON.parse(readFileSync(join(root, 'tla2tools.lock.json'), 'utf-8'));
const jar = process.env.TLA2TOOLS_JAR || join(tmpdir(), lock.file);
const cases = [
  { module: 'CurrentProvenance', expected: 'violation', invariant: 'NoUntrustedAuthority' },
  { module: 'TargetProvenance', expected: 'pass' },
  { module: 'ContractEvidence', expected: 'pass' },
  { module: 'SessionTick', expected: 'pass' },
  { module: 'Pressure', expected: 'pass' },
  { module: 'TransportReplay', expected: 'pass' },
  { module: 'StoreRecovery', expected: 'pass' },
  { module: 'DreamCouncil', expected: 'pass' },
  { module: 'InjectionAuthority', expected: 'pass' },
  { module: 'AuthorityComposition', expected: 'pass' },
  { module: 'ArenaScope', expected: 'pass' },
  { module: 'TeamTask', expected: 'pass' },
  { module: 'ToolSurface', expected: 'pass' },
  { module: 'HostMount', expected: 'pass' },
  { module: 'EvalEvidenceBaseline', expected: 'violation', invariant: 'NoCrossRunAccepted' },
  { module: 'EvalEvidence', expected: 'pass' },
  { module: 'EvalRegradeBaseline', expected: 'violation', invariant: 'NoFalsePublishSuccess' },
  { module: 'EvalRegrade', expected: 'pass' },
  { module: 'EvalReaperBaseline', expected: 'violation', invariant: 'NoEarlyReap' },
  { module: 'EvalReaper', expected: 'pass' },
  { module: 'DreamConsolidationBaseline', expected: 'violation', invariant: 'NoUnverifiedPromotion' },
  { module: 'DreamConsolidation', expected: 'pass' },
];

if (!existsSync(jar)) {
  console.error(`SKIP: 未找到 ${jar}。下载 ${lock.url} 并设置 TLA2TOOLS_JAR；不得把未运行计为 PASS。`);
  process.exit(2);
}
const actual = createHash('sha256').update(readFileSync(jar)).digest('hex');
if (actual !== lock.sha256) {
  console.error(`TLA 工具 SHA-256 不匹配：期望 ${lock.sha256}，实际 ${actual}`);
  process.exit(1);
}
mkdirSync(results, { recursive: true });
const summary = [];
let failed = false;

for (const testCase of cases) {
  const configName = process.argv.includes('--suite')
    && process.argv[process.argv.indexOf('--suite') + 1] === 'extended'
    && existsSync(join(specs, `${testCase.module}.extended.cfg`))
    ? `${testCase.module}.extended.cfg`
    : `${testCase.module}.cfg`;
  const metadir = mkdtempSync(join(tmpdir(), `puax-tlc-${testCase.module}-`));
  const run = spawnSync('java', [
    '-XX:+UseParallelGC', '-jar', jar, '-nowarning', '-metadir', metadir,
    '-config', configName, `${testCase.module}.tla`,
  ], { cwd: specs, encoding: 'utf-8', timeout: 60000 });
  try {
    rmSync(metadir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch (error) {
    console.warn(`TLC_CLEANUP_WARNING: ${metadir}: ${error instanceof Error ? error.message : error}`);
  }
  const output = `${run.stdout || ''}${run.stderr || ''}`;
  writeFileSync(join(results, `${testCase.module}.log`), output);
  const ok = testCase.expected === 'violation'
    ? run.status === 12 && output.includes(`Invariant ${testCase.invariant} is violated`)
    : run.status === 0 && output.includes('Model checking completed. No error has been found.');
  summary.push({ module: testCase.module, expected: testCase.expected, status: run.status, ok });
  console.log(`${ok ? '✅' : '❌'} ${testCase.module}: ${testCase.expected} (exit ${run.status})`);
  if (!ok) {
    console.error(output);
    failed = true;
  } else if (testCase.expected === 'violation') {
    const trace = output.split('\n').find(line => line.includes('State 2:'));
    if (trace) console.log(`  预期最短反例: ${trace.trim()}`);
  }
}
writeFileSync(join(results, 'summary.json'), JSON.stringify({ tool: lock, java: process.env.JAVA_HOME || 'java', cases: summary }, null, 2));
if (!failed) {
  const converted = spawnSync(process.execPath, [join(root, 'model-to-test.js')], { cwd: root, encoding: 'utf-8' });
  if (converted.status !== 0) {
    console.error(`${converted.stdout || ''}${converted.stderr || ''}`);
    failed = true;
  } else {
    console.log(`${converted.stdout || ''}`.trim());
  }
}
process.exit(failed ? 1 : 0);
