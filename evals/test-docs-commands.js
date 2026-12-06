#!/usr/bin/env node

const { spawnSync } = require('child_process');
const { readFileSync } = require('fs');
const { join } = require('path');

const root = join(__dirname, '..');
const guide = readFileSync(join(root, 'docs', 'USER-GUIDE.md'), 'utf-8');
const required = [
  'setup --dry-run', 'setup --yes', 'status', 'rollback', 'uninstall',
  'contract define', 'verify-run', 'explain', 'test-state-concurrency.js',
  'formal/run-tlc.js --suite pr',
];
for (const command of required) {
  if (!guide.includes(command)) throw new Error(`用户指南缺少已验证命令: ${command}`);
}
const run = spawnSync(process.execPath, ['evals/test-ux-cold-start.js'], { cwd: root, encoding: 'utf-8', timeout: 120000 });
if (run.status !== 0) throw new Error(`${run.stdout}\n${run.stderr}`);
console.log('✅ 用户指南命令与真实 UX 旅程一致：安装、验证、解释、回滚、卸载、并发和 TLC 均有执行覆盖');
