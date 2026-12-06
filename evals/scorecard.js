#!/usr/bin/env node

const { spawnSync } = require('child_process');

const root = __dirname + '/..';
const commands = [
  { name: 'TLC 形式化', args: ['formal/run-tlc.js', '--suite', 'pr'], kind: 'formal' },
  { name: 'UX 冷启动', args: ['evals/test-ux-cold-start.js'], kind: 'ux' },
  { name: '对抗结局', args: ['evals/test-outcome-adversary.js'], kind: 'adversary' },
  { name: '状态多进程', args: ['evals/test-state-concurrency.js'], kind: 'concurrency' },
  { name: '结局多进程', args: ['evals/test-outcome-concurrency.js'], kind: 'concurrency' },
];
const results = [];
for (const item of commands) {
  const started = Date.now();
  const run = spawnSync(process.execPath, item.args, { cwd: root, encoding: 'utf-8', timeout: 120000 });
  results.push({
    name: item.name,
    kind: item.kind,
    status: run.status === 0 ? 'PASS' : run.error ? 'UNKNOWN' : 'FAIL',
    exit_code: run.status,
    duration_ms: Date.now() - started,
    output: `${run.stdout || ''}${run.stderr || ''}`.trim().slice(-4000),
  });
}
const realAmb = process.env.PUAX_AMB_REAL === '1';
if (realAmb) {
  const started = Date.now();
  const run = spawnSync(process.execPath, ['evals/amb-live.js', '--scenario=sqlite-lock'], { cwd: root, encoding: 'utf-8', timeout: 120000 });
  results.push({ name: 'AMB 真实实测', kind: 'amb', status: run.status === 0 ? 'PASS' : 'FAIL', exit_code: run.status, duration_ms: Date.now() - started, output: `${run.stdout || ''}${run.stderr || ''}`.slice(-4000) });
}
const report = {
  generated_at: new Date().toISOString(),
  results,
  amb: realAmb ? 'REAL_COMMAND_EXECUTED' : 'NOT_RUN',
  note: realAmb ? '真实 AMB 命令已执行；效果仍须看场景、样本和统计。' : '默认未运行真实 AMB；未以 mock 或模拟矩阵冒充效果。',
};
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log('# PUAX 公开验证记分卡\n');
  console.log(`生成时间: ${report.generated_at}\n`);
  console.log('| 项目 | 状态 | 退出码 | 耗时 ms |');
  console.log('|---|---|---:|---:|');
  for (const result of results) console.log(`| ${result.name} | ${result.status} | ${result.exit_code ?? 'UNKNOWN'} | ${result.duration_ms} |`);
  console.log(`\nAMB: **${report.amb}**。${report.note}`);
}
process.exitCode = results.some(result => result.status === 'FAIL') ? 1 : 0;
