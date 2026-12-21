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
  { module: 'DreamRollbackAndReentry', config: 'DreamRollbackAndReentry-baseline-orphan.cfg', expected: 'violation', invariant: 'NoOrphanAfterRollback' },
  { module: 'DreamRollbackAndReentry', config: 'DreamRollbackAndReentry-baseline-reentry.cfg', expected: 'violation', invariant: 'NoNestedDream' },
  { module: 'DreamRollbackAndReentry', config: 'DreamRollbackAndReentry-baseline-cred.cfg', expected: 'violation', invariant: 'NoStolenCredentialPromotion' },
  { module: 'DreamRollbackAndReentry', config: 'DreamRollbackAndReentry.cfg', expected: 'pass' },
  { module: 'DreamCapacityAndBorgesGuard', config: 'DreamCapacityAndBorgesGuard-baseline-cap.cfg', expected: 'violation', invariant: 'DreamCapacityRespected' },
  { module: 'DreamCapacityAndBorgesGuard', config: 'DreamCapacityAndBorgesGuard-baseline-borges.cfg', expected: 'violation', invariant: 'BorgesCircuitRespected' },
  { module: 'DreamCapacityAndBorgesGuard', config: 'DreamCapacityAndBorgesGuard-baseline-quota.cfg', expected: 'violation', invariant: 'QuotaConvergedWhenEvictable' },
  { module: 'DreamCapacityAndBorgesGuard', config: 'DreamCapacityAndBorgesGuard.cfg', expected: 'pass' },
  { module: 'EvolveProgressConcurrency', config: 'EvolveProgressConcurrency-baseline.cfg', expected: 'violation', invariant: 'NoLostSessionProgress' },
  { module: 'EvolveProgressConcurrency', config: 'EvolveProgressConcurrency.cfg', expected: 'pass' },
];

const STATES_RE = /([\d,]+)\s+states generated,\s+([\d,]+)\s+distinct states found,\s+([\d,]+)\s+states left on queue/;
const DEPTH_RE = /depth of the complete state graph search is ([\d,]+)/;

function parseStats(output) {
  const m = output.match(STATES_RE);
  const d = output.match(DEPTH_RE);
  return {
    generated: m ? m[1] : '-',
    distinct: m ? m[2] : '-',
    leftOnQueue: m ? Number(m[3].replace(/,/g, '')) : -1,
    depth: d ? d[1] : '-',
  };
}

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

// 1. 先对全部涉及的 .tla 模块运行官方 SANY 语法语义校验
const sanyChecked = new Set();
let failed = false;
for (const testCase of cases) {
  if (sanyChecked.has(testCase.module)) continue;
  sanyChecked.add(testCase.module);
  const sanyRun = spawnSync('java', ['-cp', jar, 'tla2sany.SANY', `${testCase.module}.tla`], {
    cwd: specs,
    encoding: 'utf-8',
    timeout: 30000,
  });
  const sanyOut = `${sanyRun.stdout || ''}${sanyRun.stderr || ''}`;
  if (sanyRun.status !== 0) {
    console.error(`❌ SANY ${testCase.module}.tla failed (exit ${sanyRun.status}):\n${sanyOut}`);
    failed = true;
  }
}

// 2. 逐配置执行 TLC（始终 -cleanup 且独立临时 -metadir）
const summary = [];
for (const testCase of cases) {
  const configName = testCase.config
    ? testCase.config
    : (process.argv.includes('--suite')
      && process.argv[process.argv.indexOf('--suite') + 1] === 'extended'
      && existsSync(join(specs, `${testCase.module}.extended.cfg`))
      ? `${testCase.module}.extended.cfg`
      : `${testCase.module}.cfg`);
  const label = testCase.config ? configName.replace(/\.cfg$/, '') : testCase.module;
  const metadir = mkdtempSync(join(tmpdir(), `puax-tlc-${label}-`));
  const t0 = Date.now();
  const run = spawnSync('java', [
    '-XX:+UseParallelGC', '-jar', jar, '-nowarning', '-cleanup', '-metadir', metadir,
    '-config', configName, `${testCase.module}.tla`,
  ], { cwd: specs, encoding: 'utf-8', timeout: 60000 });
  const elapsedMs = Date.now() - t0;
  try {
    rmSync(metadir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch (error) {
    console.warn(`TLC_CLEANUP_WARNING: ${metadir}: ${error instanceof Error ? error.message : error}`);
  }
  const output = `${run.stdout || ''}${run.stderr || ''}`;
  writeFileSync(join(results, `${label}.log`), output);
  const stats = parseStats(output);
  const ok = testCase.expected === 'violation'
    ? (run.status === 12 || run.status === 13) && output.includes(`Invariant ${testCase.invariant} is violated`)
    : run.status === 0 && output.includes('Model checking completed. No error has been found.') && stats.leftOnQueue === 0;
  summary.push({
    module: testCase.module,
    config: configName,
    expected: testCase.expected,
    invariant: testCase.invariant,
    status: run.status,
    generated: stats.generated,
    distinct: stats.distinct,
    leftOnQueue: stats.leftOnQueue,
    depth: stats.depth,
    elapsedMs,
    ok,
  });
  console.log(`${ok ? '✅' : '❌'} ${label}: ${testCase.expected} (exit ${run.status}, gen=${stats.generated}, dist=${stats.distinct}, depth=${stats.depth}, ${elapsedMs}ms)`);
  if (!ok) {
    console.error(output);
    failed = true;
  } else if (testCase.expected === 'violation') {
    const trace = output.split('\n').find(line => line.includes('State 2:'));
    if (trace) console.log(`  预期最短反例: ${trace.trim()}`);
  }
}

writeFileSync(
  join(results, 'summary.json'),
  JSON.stringify({ tool: lock, java: process.env.JAVA_HOME || 'java', sanyModules: sanyChecked.size, cases: summary }, null, 2),
);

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
