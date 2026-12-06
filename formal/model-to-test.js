#!/usr/bin/env node

const { readFileSync, writeFileSync } = require('fs');
const { join } = require('path');

const logPath = join(__dirname, 'results', 'CurrentProvenance.log');
const output = readFileSync(logPath, 'utf-8');
const match = output.match(/State 2: <([A-Za-z]+) line (\d+),/);
if (!match) throw new Error('CurrentProvenance 缺少可转换反例');
const trace = {
  schema: 'PUAX-COUNTEREXAMPLE/1',
  source: 'CurrentProvenance.tla',
  source_sha256: require('crypto').createHash('sha256').update(readFileSync(join(__dirname, 'specs', 'CurrentProvenance.tla'))).digest('hex'),
  action: match[1],
  expected: { outcome: 'untrusted', authorityGain: false },
  input: {
    session_id: 'model-current-evolve', event: 'Manual', success: true,
    active_role: 'model-untrusted-role', agent_name: 'model-agent', force: true,
  },
};
writeFileSync(join(__dirname, 'conformance', 'CurrentProvenance.counterexample.json'), JSON.stringify(trace, null, 2) + '\n');
console.log(`✅ 反例已转换: ${match[1]} → conformance/CurrentProvenance.counterexample.json`);
