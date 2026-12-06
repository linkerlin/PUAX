#!/usr/bin/env node

const { spawn } = require('child_process');
const { mkdtempSync, readFileSync, rmSync } = require('fs');
const { join } = require('path');
const { tmpdir } = require('os');

const dir = mkdtempSync(join(tmpdir(), 'puax-outcome-race-'));
const workers = 4;
const count = 5;

function run(index) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(__dirname, 'lib', 'outcome-writer-worker.js'), dir, String(count)], { stdio: 'inherit' });
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`worker ${index} exit ${code}`)));
    child.once('error', reject);
  });
}

Promise.allSettled(Array.from({ length: workers }, (_, i) => run(i))).then(results => {
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  const outcomes = readFileSync(join(dir, 'outcomes.jsonl'), 'utf-8').trim().split('\n');
  const weights = JSON.parse(readFileSync(join(dir, 'outcome-weights.json'), 'utf-8'));
  const agent = JSON.parse(readFileSync(join(dir, 'agents', 'main', 'identity.json'), 'utf-8'));
  const evolution = JSON.parse(readFileSync(join(dir, 'evolution.json'), 'utf-8'));
  const proofs = readFileSync(join(dir, 'proofs.jsonl'), 'utf-8').trim().split('\n');
  const contracts = JSON.parse(readFileSync(join(dir, 'contracts.json'), 'utf-8'));
  if (outcomes.length !== 1 || weights.roles['military-warrior'].wins !== 1 || agent.stats.wins !== 1 || evolution.stats.total_sessions !== 1 || proofs.length !== 1 || contracts.contracts['shared-contract'].length !== 1) {
    throw new Error('并发结局或合同出现重复 / 丢失提交');
  }
  console.log(`✅ 多进程结局与合同：${workers} 进程 × ${count} 次，结局=1，信任周期=1，段位周期=1，凭证=1，合同版本=1`);
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => rmSync(dir, { recursive: true, force: true }));
