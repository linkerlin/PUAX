#!/usr/bin/env node

const { readdirSync, readFileSync } = require('fs');
const { join, relative } = require('path');

const root = join(__dirname, '..');
const src = join(root, 'src');
const allowed = new Set([
  'src/cli/hookd.ts',
  'src/core/arena.ts',
  'src/core/completion-credential.ts',
  'src/core/contract-store.ts',
  'src/core/diagnostic-store.ts',
  'src/core/dream-consolidator.ts',
  'src/core/dream-store.ts',
  'src/core/evolution-engine.ts',
  'src/core/host-setup.ts',
  'src/core/memory-graph.ts',
  'src/core/memory-store.ts',
  'src/core/memory-wiki.ts',
  'src/core/named-agent.ts',
  'src/core/outcome-settlement.ts',
  'src/core/outcome-store.ts',
  'src/core/policy-registry.ts',
  'src/core/proof-store.ts',
  'src/core/runtime-event-store.ts',
  'src/core/state-migration.ts',
  'src/core/state-manager.ts',
  'src/core/telemetry.ts',
  'src/core/ttf.ts',
  'src/core/custom-role-store.ts',
  'src/core/evolve-cycle.ts',
  'src/platform-adapters/base-adapter.ts',
  'src/platform-adapters/codebuddy-adapter.ts',
  'src/platform-adapters/vscode-adapter.ts',
  'src/utils/file-lock.ts',
  'src/utils/atomic-write.ts',
]);
const writePattern = /\b(?:writeFileSync|appendFileSync|renameSync|unlinkSync)\s*\(/;
const problems = [];

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__') walk(path);
      continue;
    }
    if (!entry.name.endsWith('.ts')) continue;
    const rel = relative(root, path).replace(/\\/g, '/');
    if (writePattern.test(readFileSync(path, 'utf-8')) && !allowed.has(rel)) {
      problems.push(rel);
    }
  }
}
walk(src);

if (problems.length) {
  console.error('发现未登记文件写入模块:');
  for (const file of problems) console.error(`  - ${file}`);
  console.error('运行时状态与宿主安装写必须分别登记；不得为绕门把写入塞入伪 store。');
  process.exit(1);
}
console.log(`✅ 状态写入守门：${allowed.size} 个已登记模块，无新增旁路`);
