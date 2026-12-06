#!/usr/bin/env node

const { spawn } = require('child_process');
const { mkdtempSync, readFileSync, rmSync } = require('fs');
const { join } = require('path');
const { tmpdir } = require('os');

const dir = mkdtempSync(join(tmpdir(), 'puax-process-race-'));
const workers = 4;
const count = 10;

function run(index) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(__dirname, 'lib', 'state-writer-worker.js'), dir, `worker-${index}`, String(count)], { stdio: 'inherit' });
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`worker ${index} exit ${code}`)));
    child.once('error', reject);
  });
}

Promise.allSettled(Array.from({ length: workers }, (_, i) => run(i))).then(results => {
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  const states = JSON.parse(readFileSync(join(dir, 'session-state.json'), 'utf-8'));
  const failures = JSON.parse(readFileSync(join(dir, 'failure-count.json'), 'utf-8'));
  const actual = states['shared-session'].failureCount;
  if (actual !== workers * count || failures.length !== workers * count) {
    throw new Error(`丢失更新: state=${actual}, history=${failures.length}, expected=${workers * count}`);
  }
  console.log(`✅ 多进程状态写入：${workers} 进程 × ${count} 次，state=${actual}, history=${failures.length}`);
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  rmSync(dir, { recursive: true, force: true });
});
