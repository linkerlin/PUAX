#!/usr/bin/env node
const path = require('path');
const { createRun, createTrialDirectory, sha256, writeImmutable } = require('./evidence-store.js');

const root = process.argv[2];
const phase = process.argv[3] || 'trial';
const config = { crash_test: true };
const run = createRun({
  spec: 'puax-eval-run/v1',
  mode: 'mock',
  evidence_scope: 'executable_task',
  created_at: new Date().toISOString(),
  task_set: 'crash-injection',
  tasks: [],
  arms: ['without_puax'],
  trials_per_task: 1,
  config,
  config_sha256: sha256(config),
  status: 'running',
  effect_status: 'EXPLORATORY_MOCK',
}, { root });
if (phase === 'trial') {
  const directory = createTrialDirectory(run, 'interrupted-trial');
  writeImmutable(path.join(directory, 'trace.jsonl'), '{"partial":true}\n');
} else {
  writeImmutable(path.join(run.directory, 'report.json'), '{"status":"unccommitted"}\n');
}
process.exit(90);
