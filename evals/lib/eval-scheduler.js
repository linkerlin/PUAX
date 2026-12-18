const { randomBytes } = require('crypto');

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

function shuffle(values, random) {
  const output = [...values];
  for (let index = output.length - 1; index > 0; index--) {
    const selected = Math.floor(random() * (index + 1));
    [output[index], output[selected]] = [output[selected], output[index]];
  }
  return output;
}

function createSchedule(tasks, arms, trials, options = {}) {
  if (!Array.isArray(tasks) || tasks.length === 0 || new Set(tasks.map(task => task.id)).size !== tasks.length) {
    throw new Error('Schedule requires non-empty unique tasks');
  }
  if (!Array.isArray(arms) || arms.length === 0 || new Set(arms).size !== arms.length || arms.some(arm => typeof arm !== 'string' || !arm)) {
    throw new Error('Schedule requires non-empty unique arms');
  }
  if (!Number.isInteger(trials) || trials < 1 || trials > 20) throw new Error('Trials must be an integer from 1 to 20');
  const seed = options.seed === undefined ? randomBytes(4).readUInt32BE(0) : Number(options.seed);
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xFFFFFFFF) throw new Error('Schedule seed must be a uint32');
  const concurrency = Number(options.concurrency ?? 1);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('Concurrency must be an integer from 1 to 16');
  const random = seededRandom(seed);
  const jobs = [];
  for (const task of tasks) {
    for (let attempt = 1; attempt <= trials; attempt++) {
      for (const arm of shuffle(arms, random)) {
        jobs.push({ task_id: task.id, arm, attempt, trial_id: `${task.id}-${arm}-${attempt}`, order: jobs.length });
      }
    }
  }
  const trialIds = new Set();
  for (const job of jobs) {
    if (trialIds.has(job.trial_id)) throw new Error(`Generated trial ID collision: ${job.trial_id}`);
    trialIds.add(job.trial_id);
  }
  return { algorithm: 'paired-arm-shuffle/v1', seed, concurrency, jobs };
}

async function mapBounded(items, concurrency, worker) {
  if (!Array.isArray(items)) throw new Error('Bounded worker items must be an array');
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) {
    throw new Error('Bounded worker concurrency must be an integer from 1 to 16');
  }
  if (typeof worker !== 'function') throw new Error('Bounded worker callback is required');
  let cursor = 0;
  let stopped = false;
  const errors = [];
  async function next() {
    while (cursor < items.length && !stopped) {
      const index = cursor++;
      try { await worker(items[index], index); }
      catch (error) {
        errors.push({ item: items[index], error });
        if (['ENOSPC', 'DISK_BUDGET', 'RUN_EVIDENCE_LIMIT', 'EACCES'].includes(error.code)) stopped = true;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, next));
  if (errors.length) {
    const error = new Error(`Bounded worker failures: ${errors.map(item => item.error.message).join('; ')}`);
    error.failures = errors;
    throw error;
  }
}

module.exports = { seededRandom, shuffle, createSchedule, mapBounded };
