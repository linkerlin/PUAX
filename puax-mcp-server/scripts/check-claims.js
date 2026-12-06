#!/usr/bin/env node

const { existsSync, readFileSync } = require('fs');
const { join } = require('path');

const root = join(__dirname, '..');
const claims = JSON.parse(readFileSync(join(root, 'config', 'claims.json'), 'utf-8'));
const problems = [];
const ids = new Set();

for (const claim of claims) {
  if (ids.has(claim.id)) problems.push(`重复承诺 ID: ${claim.id}`);
  ids.add(claim.id);
  if (!['ENFORCED', 'ADVISORY', 'NARRATIVE'].includes(claim.class)) {
    problems.push(`${claim.id}: 非法分类 ${claim.class}`);
  }
  if (!claim.statement || !Array.isArray(claim.locations) || claim.locations.length === 0) {
    problems.push(`${claim.id}: 缺少声明或位置`);
  }
  for (const file of claim.locations || []) {
    if (!existsSync(join(root, file))) problems.push(`${claim.id}: 位置不存在 ${file}`);
  }
  if (claim.class === 'ENFORCED') {
    if (!claim.invariant) problems.push(`${claim.id}: ENFORCED 缺少不变量`);
    if (claim.status !== 'enforced') problems.push(`${claim.id}: ENFORCED 状态不是 enforced`);
    if (!claim.test || !existsSync(join(root, claim.test))) {
      problems.push(`${claim.id}: ENFORCED 缺少真实测试文件 ${claim.test || '(空)'}`);
    }
    if (!Array.isArray(claim.source_fragments) || claim.source_fragments.length === 0) {
      problems.push(`${claim.id}: ENFORCED 缺少源码锚点`);
      continue;
    }
    for (const fragment of claim.source_fragments) {
      const found = claim.locations.some(file => readFileSync(join(root, file), 'utf-8').includes(fragment));
      if (!found) problems.push(`${claim.id}: 源码锚点不存在 ${fragment}`);
    }
  }
}

if (problems.length) {
  console.error('承诺台账守门失败:');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`✅ 承诺台账一致：${claims.length} 条，ENFORCED ${claims.filter(c => c.class === 'ENFORCED').length} 条`);
