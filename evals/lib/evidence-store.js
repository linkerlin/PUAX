const fs = require('fs');
const path = require('path');
const { randomBytes } = require('crypto');
const { validateAgainstSchema } = require('./schema-validator.js');
const { stableStringify, sha256 } = require('./hash.js');
const { readTrace, traceStructureErrors } = require('./trace-recorder.js');

const DEFAULT_RUNS_ROOT = path.join(__dirname, '..', 'results', 'runs');
const TRIAL_EVIDENCE_LIMIT = 256 * 1024 * 1024;
const RUN_EVIDENCE_LIMIT = 4 * 1024 * 1024 * 1024;
const SAFE_ID = /^[A-Za-z0-9._-]+$/;

function newRunId(now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `${stamp}-${randomBytes(5).toString('hex')}`;
}

function assertSafeId(value, label) {
  if (!SAFE_ID.test(value) || value === '.' || value === '..' || value.includes('..')) throw new Error(`Invalid ${label}`);
}

function syncDescriptor(handle) {
  try { fs.fsyncSync(handle); } catch (error) { if (!['EINVAL', 'ENOTSUP'].includes(error.code)) throw error; }
}

function writeImmutable(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const handle = fs.openSync(file, 'wx');
  try {
    fs.writeFileSync(handle, content, 'utf8');
    syncDescriptor(handle);
  } finally {
    fs.closeSync(handle);
  }
}

function writeJsonImmutable(file, value) {
  writeImmutable(file, `${JSON.stringify(value, null, 2)}\n`);
}

function writeImmutableRecoverable(file, content) {
  const expected = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  if (fs.existsSync(file)) {
    if (!fs.readFileSync(file).equals(expected)) throw Object.assign(new Error(`Evidence conflict at ${file}`), { code: 'PUAX_EVAL_EVIDENCE_CONFLICT' });
    return false;
  }
  const temporary = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeImmutable(temporary, expected);
  try {
    try { fs.linkSync(temporary, file); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (!fs.readFileSync(file).equals(expected)) throw Object.assign(new Error(`Evidence conflict at ${file}`), { code: 'PUAX_EVAL_EVIDENCE_CONFLICT' });
    }
    syncDirectory(path.dirname(file));
    return true;
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function syncDirectory(directory) {
  if (process.platform === 'win32') return;
  let handle;
  try {
    handle = fs.openSync(directory, 'r');
    syncDescriptor(handle);
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP', 'EISDIR', 'EPERM'].includes(error.code)) throw error;
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

function writeJsonRecoverable(file, value) {
  return writeImmutableRecoverable(file, `${JSON.stringify(value, null, 2)}\n`);
}

function atomicReplace(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const handle = fs.openSync(temporary, 'wx');
  try {
    fs.writeFileSync(handle, content, 'utf8');
    syncDescriptor(handle);
  } finally {
    fs.closeSync(handle);
  }
  fs.renameSync(temporary, file);
  syncDirectory(path.dirname(file));
}

function ensureDiskBudget(root, minimumBytes = 5 * 1024 * 1024 * 1024) {
  fs.mkdirSync(root, { recursive: true });
  const stats = fs.statfsSync(root);
  const available = stats.bavail * stats.bsize;
  if (available < minimumBytes) throw Object.assign(new Error(`Evaluation requires ${minimumBytes} free bytes; ${available} available`), { code: 'DISK_BUDGET', available, required: minimumBytes });
  return { available, required: minimumBytes };
}

function createRun(manifest, options = {}) {
  const root = options.root || DEFAULT_RUNS_ROOT;
  const complete = { ...manifest, run_id: manifest.run_id || newRunId() };
  validateAgainstSchema('eval-run', complete);
  assertSafeId(complete.run_id, 'run_id');
  const directory = path.join(root, complete.run_id);
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(directory, { recursive: false });
  syncDirectory(root);
  writeJsonImmutable(path.join(directory, 'run.json'), complete);
  return { ...complete, directory, root };
}

function createTrialDirectory(run, trialId) {
  assertSafeId(trialId, 'trial_id');
  const directory = path.join(run.directory, 'trials', trialId);
  fs.mkdirSync(path.dirname(directory), { recursive: true });
  fs.mkdirSync(directory, { recursive: false });
  syncDirectory(path.dirname(directory));
  return directory;
}

function isRecoveryTemporary(relative) {
  const segments = relative.split('/');
  if (!(segments.length === 1 || (['trials', 'regrades'].includes(segments[0]) && segments.length === 3))) return false;
  return /^(?:evidence-manifest|trial-commit|completion|report|decisions|state|trial|regrade-commit|HEAD)(?:\.json|\.md)\.\d+\.[a-f0-9]{8}\.tmp$/.test(segments[segments.length - 1]);
}

function artifactPaths(directory, excluded = new Set()) {
  const output = [];
  function visit(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      const relative = path.relative(directory, absolute).replace(/\\/g, '/');
      if (excluded.has(relative) || [...excluded].some(prefix => relative.startsWith(`${prefix}/`))) continue;
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile()) {
        if (!isRecoveryTemporary(relative)) output.push(relative);
      } else throw new Error(`Unsupported artifact type: ${relative}`);
    }
  }
  visit(directory);
  return output.sort();
}

const MANIFEST_POLICIES = {
  trial: ['evidence-manifest.json', 'trial-commit.json'],
  run: ['evidence-manifest.json', 'completion.json', 'regrades'],
  regrade: ['evidence-manifest.json', 'regrade-commit.json'],
};

function manifestExclusions(policyOrExclusions, verification = false) {
  if (typeof policyOrExclusions === 'string') {
    const policy = MANIFEST_POLICIES[policyOrExclusions];
    if (!policy) throw new Error(`Unknown manifest policy: ${policyOrExclusions}`);
    return policy;
  }
  return verification
    ? [...policyOrExclusions, 'evidence-manifest.json', 'trial-commit.json', 'completion.json']
    : policyOrExclusions;
}

function buildArtifactManifest(directory, excluded = []) {
  const ignore = new Set(manifestExclusions(excluded));
  const paths = artifactPaths(directory, ignore);
  return {
    spec: 'puax-eval-artifacts/v1',
    hash_algorithm: 'sha256',
    bytes: paths.reduce((total, relative) => total + fs.statSync(path.join(directory, relative)).size, 0),
    artifacts: paths.map(relative => {
      const data = fs.readFileSync(path.join(directory, relative));
      return { path: relative, bytes: data.length, sha256: sha256(data) };
    }),
  };
}

function verifyArtifactManifest(directory, manifest, excluded = []) {
  const errors = [];
  const expected = new Set();
  for (const artifact of manifest.artifacts || []) {
    const normalized = typeof artifact.path === 'string' ? artifact.path : '';
    const segments = normalized.split('/');
    if (!normalized || normalized.includes('\\') || normalized.includes('\0') || path.isAbsolute(normalized) || segments.some(segment => !segment || segment === '.' || segment === '..')) {
      errors.push(`unsafe artifact path: ${artifact.path}`);
      continue;
    }
    if (expected.has(normalized)) {
      errors.push(`duplicate artifact path: ${normalized}`);
      continue;
    }
    expected.add(normalized);
    const file = path.join(directory, artifact.path);
    if (!fs.existsSync(file)) {
      errors.push(`missing artifact: ${artifact.path}`);
      continue;
    }
    const data = fs.readFileSync(file);
    if (data.length !== artifact.bytes) errors.push(`byte length mismatch: ${artifact.path}`);
    if (sha256(data) !== artifact.sha256) errors.push(`digest mismatch: ${artifact.path}`);
  }
  const actual = artifactPaths(directory, new Set(manifestExclusions(excluded, true)));
  for (const relative of actual) if (!expected.has(relative)) errors.push(`uncommitted artifact: ${relative}`);
  return errors;
}

function writeTrial(run, trial, decisions, state) {
  validateAgainstSchema('trial', trial);
  for (const decision of decisions) validateAgainstSchema('grader-decision', decision);
  const directory = path.join(run.directory, 'trials', trial.trial_id);
  writeJsonRecoverable(path.join(directory, 'decisions.json'), decisions);
  writeJsonRecoverable(path.join(directory, 'state.json'), state);
  writeJsonRecoverable(path.join(directory, 'trial.json'), trial);
  const manifest = buildArtifactManifest(directory, 'trial');
  if (manifest.bytes > TRIAL_EVIDENCE_LIMIT) throw Object.assign(new Error('Trial evidence exceeded 256 MiB'), { code: 'TRIAL_EVIDENCE_LIMIT' });
  writeJsonRecoverable(path.join(directory, 'evidence-manifest.json'), manifest);
  const commit = {
    spec: 'puax-eval-trial-commit/v1',
    trial_id: trial.trial_id,
    run_id: trial.run_id,
    task_id: trial.task_id,
    task_version: trial.task_version,
    task_sha256: run.tasks.find(task => task.id === trial.task_id)?.task_sha256 || null,
    arm: trial.arm,
    attempt: trial.attempt,
    fixture_sha256: trial.fixture_sha256,
    trial_sha256: sha256(trial),
    terminal_status: trial.status,
    vts: trial.vts,
    manifest_sha256: sha256(manifest),
    committed_at: trial.ended_at,
  };
  writeJsonRecoverable(path.join(directory, 'trial-commit.json'), commit);
  syncDirectory(directory);
  syncDirectory(path.dirname(directory));
  return commit;
}

function verifyTrialCommitUnchecked(directory, expected = {}) {
  const commitFile = path.join(directory, 'trial-commit.json');
  const manifestFile = path.join(directory, 'evidence-manifest.json');
  if (!fs.existsSync(commitFile) || !fs.existsSync(manifestFile)) {
    return { valid: false, status: 'incomplete', errors: ['missing trial commit or artifact manifest'] };
  }
  const commit = JSON.parse(fs.readFileSync(commitFile, 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const errors = verifyArtifactManifest(directory, manifest, 'trial');
  if (sha256(manifest) !== commit.manifest_sha256) errors.push('trial manifest digest does not match commit');
  const trial = JSON.parse(fs.readFileSync(path.join(directory, 'trial.json'), 'utf8'));
  if (commit.spec !== 'puax-eval-trial-commit/v1') errors.push('unexpected trial commit spec');
  if (commit.trial_id !== path.basename(directory) || trial.trial_id !== commit.trial_id) errors.push('trial ID is not bound to commit and directory');
  if (commit.terminal_status !== trial.status) errors.push('trial terminal status differs from commit');
  if (commit.vts !== trial.vts) errors.push('trial VTS differs from commit');
  for (const field of ['run_id', 'task_id', 'task_version', 'arm', 'attempt', 'fixture_sha256']) {
    if (commit[field] !== trial[field]) errors.push(`trial ${field} differs from commit`);
  }
  if (commit.trial_sha256 !== sha256(trial)) errors.push('trial record digest differs from commit');
  if (expected.runId && commit.run_id !== expected.runId) errors.push('trial run identity differs from containing run');
  if (expected.job) {
    for (const field of ['task_id', 'arm', 'attempt']) {
      if (commit[field] !== expected.job[field]) errors.push(`trial ${field} differs from planned job`);
    }
  }
  if (expected.taskSha256 && commit.task_sha256 !== expected.taskSha256) errors.push('trial task definition digest differs from containing run');
  const traceFile = path.join(directory, 'trace.jsonl');
  if (fs.existsSync(traceFile)) {
    const events = readTrace(traceFile);
    errors.push(...traceStructureErrors(events, { runId: trial.run_id, trialId: trial.trial_id }));
    const finished = events.filter(event => event.event_type === 'trial.finished');
    if (finished.length !== 1) errors.push('committed trace must contain exactly one trial.finished event');
    for (const event of finished) {
      if (event.trial_id !== trial.trial_id || event.data?.status !== trial.status) errors.push('trial.finished is not bound to trial identity and terminal status');
    }
  } else errors.push('missing trace.jsonl');
  return { valid: errors.length === 0, status: errors.length ? 'invalid' : commit.terminal_status, commit, errors };
}

function verifyTrialCommit(directory, expected = {}) {
  try {
    return verifyTrialCommitUnchecked(directory, expected);
  } catch (error) {
    return { valid: false, status: 'invalid', errors: [`invalid trial evidence: ${error.message}`] };
  }
}

function completeRun(run, completion, report, markdown) {
  if (report.spec === 'puax-eval-report/v1') validateAgainstSchema('eval-report', report);
  const reportJson = `${JSON.stringify(report, null, 2)}\n`;
  const trialRoot = path.join(run.directory, 'trials');
  const plannedJobs = run.config.schedule?.jobs || [];
  if (run.evidence_scope === 'executable_task' && plannedJobs.length === 0) throw new Error('Executable runs require an explicit non-empty schedule');
  const plannedById = new Map();
  for (const job of plannedJobs) {
    if (plannedById.has(job.trial_id)) throw new Error(`Duplicate planned trial ID: ${job.trial_id}`);
    plannedById.set(job.trial_id, job);
  }
  const trialIds = fs.existsSync(trialRoot) ? fs.readdirSync(trialRoot).sort() : [];
  const verification = trialIds.map(trialId => {
    if (plannedJobs.length && !plannedById.has(trialId)) return { trial_id: trialId, valid: false, errors: ['unplanned trial directory'] };
    const task = run.tasks.find(candidate => candidate.id === plannedById.get(trialId)?.task_id);
    return { trial_id: trialId, ...verifyTrialCommit(path.join(trialRoot, trialId), { runId: run.run_id, job: plannedById.get(trialId), taskSha256: task?.task_sha256 }) };
  });
  const invalid = verification.filter(item => !item.valid);
  if (invalid.length) throw new Error(`Cannot complete run with invalid trials: ${invalid.map(item => `${item.trial_id} (${item.errors.join('; ')})`).join(', ')}`);
  const plannedIds = run.config.schedule?.jobs?.map(job => job.trial_id) || [];
  const incompleteTrialIds = plannedIds.filter(trialId => !verification.some(item => item.trial_id === trialId && item.valid));
  writeImmutableRecoverable(path.join(run.directory, 'report.json'), reportJson);
  writeImmutableRecoverable(path.join(run.directory, 'report.md'), markdown);
  const manifest = buildArtifactManifest(run.directory, 'run');
  if (manifest.bytes > RUN_EVIDENCE_LIMIT) throw Object.assign(new Error('Run evidence exceeded 4 GiB'), { code: 'RUN_EVIDENCE_LIMIT' });
  writeJsonRecoverable(path.join(run.directory, 'evidence-manifest.json'), manifest);
  const committedCompletion = {
    ...completion,
    status: incompleteTrialIds.length ? 'partial' : completion.status,
    report_sha256: sha256(reportJson),
    manifest_sha256: sha256(manifest),
    planned_trials: run.config.schedule?.jobs?.length ?? run.tasks.length * run.arms.length * run.trials_per_task,
    committed_trials: verification.length,
    incomplete_trial_ids: incompleteTrialIds,
    invalid_trial_ids: [],
  };
  writeJsonRecoverable(path.join(run.directory, 'completion.json'), committedCompletion);
  syncDirectory(run.directory);
  writeLatest(run.mode, run, committedCompletion, reportJson);
  return committedCompletion;
}

function verifyRunUnchecked(run) {
  if (!fs.existsSync(path.join(run.directory, 'completion.json'))) {
    return { valid: false, status: 'incomplete', errors: ['run has no completion commit'] };
  }
  const completion = JSON.parse(fs.readFileSync(path.join(run.directory, 'completion.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(run.directory, 'evidence-manifest.json'), 'utf8'));
  const errors = verifyArtifactManifest(run.directory, manifest, 'run');
  if (completion.manifest_sha256 !== sha256(manifest)) errors.push('run manifest digest does not match completion');
  const report = fs.readFileSync(path.join(run.directory, 'report.json'), 'utf8');
  if (completion.report_sha256 !== sha256(report)) errors.push('report digest does not match completion');
  const trialRoot = path.join(run.directory, 'trials');
  const plannedJobs = run.config.schedule?.jobs || [];
  if (run.evidence_scope === 'executable_task' && plannedJobs.length === 0) errors.push('executable run has no explicit schedule');
  const plannedById = new Map();
  for (const job of plannedJobs) {
    if (plannedById.has(job.trial_id)) errors.push(`duplicate planned trial ID: ${job.trial_id}`);
    plannedById.set(job.trial_id, job);
  }
  const committedIds = [];
  if (fs.existsSync(trialRoot)) {
    for (const trialId of fs.readdirSync(trialRoot)) {
      const task = run.tasks.find(candidate => candidate.id === plannedById.get(trialId)?.task_id);
      const result = verifyTrialCommit(path.join(trialRoot, trialId), { runId: run.run_id, job: plannedById.get(trialId), taskSha256: task?.task_sha256 });
      if (!result.valid) errors.push(`${trialId}: ${result.errors.join('; ')}`);
      else committedIds.push(trialId);
    }
  }
  const plannedIds = plannedJobs.map(job => job.trial_id);
  const incomplete = plannedIds.filter(trialId => !committedIds.includes(trialId));
  const extra = committedIds.filter(trialId => !plannedIds.includes(trialId));
  if (plannedIds.length && (completion.planned_trials !== plannedIds.length || completion.committed_trials !== committedIds.length)) {
    errors.push('completion trial counts differ from plan and committed evidence');
  }
  if (JSON.stringify(completion.incomplete_trial_ids || []) !== JSON.stringify(incomplete)) errors.push('completion incomplete trial IDs differ from plan');
  if (extra.length) errors.push(`unplanned committed trials: ${extra.join(', ')}`);
  if (!incomplete.length && completion.status === 'partial') errors.push('complete run is marked partial');
  if (incomplete.length && completion.status === 'completed') errors.push('partial run is marked completed');
  const regrades = verifyRegradeChain(run);
  errors.push(...regrades.errors);
  return { valid: errors.length === 0, status: errors.length ? 'invalid' : incomplete.length ? 'partial' : 'completed', errors };
}

function verifyRun(run) {
  try {
    return verifyRunUnchecked(run);
  } catch (error) {
    return { valid: false, status: 'invalid', errors: [`invalid run evidence: ${error.message}`] };
  }
}

function acquireRegradeLock(parent) {
  const lock = path.join(parent, '.commit-lock');
  const temporary = `${lock}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeImmutable(temporary, JSON.stringify({ pid: process.pid }));
  try {
    while (true) {
      try {
        fs.linkSync(temporary, lock);
        return lock;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        let alive = false;
        try {
          const pid = fs.statSync(lock).isDirectory()
            ? Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8'))
            : JSON.parse(fs.readFileSync(lock, 'utf8')).pid;
          process.kill(Number(pid), 0);
          alive = true;
        } catch { /* stale or malformed lock */ }
        if (alive) throw Object.assign(new Error('Concurrent regrade commit rejected'), { code: 'PUAX_EVAL_REGRADE_BUSY' });
        fs.rmSync(lock, { recursive: true, force: true });
      }
    }
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function publishRegradeHead(run, parent, commit) {
  const pending = verifyRegradeChain(run, { skipHead: true });
  if (!pending.valid) throw Object.assign(new Error(`Regrade chain validation failed before HEAD publication: ${pending.errors.join('; ')}`), { code: 'PUAX_EVAL_REGRADE_INVALID' });
  atomicReplace(path.join(parent, 'HEAD.json'), `${JSON.stringify({ regrade_id: commit.regrade_id, commit_sha256: commit.commit_sha256 }, null, 2)}\n`);
  const published = verifyRegradeChain(run);
  if (!published.valid) throw Object.assign(new Error(`Regrade chain validation failed after HEAD publication: ${published.errors.join('; ')}`), { code: 'PUAX_EVAL_REGRADE_INVALID' });
  return commit;
}

function commitRegrade(run, directory, metadata = {}) {
  const parent = path.dirname(directory);
  const lock = acquireRegradeLock(parent);
  try {
    const originalRunManifest = resolveRun(run.run_id, run.root).manifest_sha256;
    if (metadata.original_run_manifest_sha256 && metadata.original_run_manifest_sha256 !== originalRunManifest) {
      throw Object.assign(new Error('Regrade metadata cannot override the original run binding'), { code: 'PUAX_EVAL_REGRADE_INVALID' });
    }
    const previous = fs.readdirSync(parent)
      .filter(id => id !== path.basename(directory) && fs.existsSync(path.join(parent, id, 'regrade-commit.json')))
      .sort();
    const previousCommit = previous.length
      ? JSON.parse(fs.readFileSync(path.join(parent, previous[previous.length - 1], 'regrade-commit.json'), 'utf8'))
      : null;
    const currentId = path.basename(directory);
    const previousId = previous[previous.length - 1];
    if (previousId && currentId <= previousId) throw Object.assign(new Error(`Regrade ID ${currentId} is not after ${previousId}`), { code: 'PUAX_EVAL_REGRADE_ORDER' });
    const commitFile = path.join(directory, 'regrade-commit.json');
    if (fs.existsSync(commitFile)) {
      const existing = JSON.parse(fs.readFileSync(commitFile, 'utf8'));
      const currentManifest = buildArtifactManifest(directory, 'regrade');
      if (existing.manifest_sha256 !== sha256(currentManifest) || existing.previous_regrade_sha256 !== (previousCommit?.commit_sha256 || null)) {
        throw Object.assign(new Error('Regrade recovery content conflicts with existing commit'), { code: 'PUAX_EVAL_EVIDENCE_CONFLICT' });
      }
      return publishRegradeHead(run, parent, existing);
    }
    const manifest = buildArtifactManifest(directory, 'regrade');
    writeJsonRecoverable(path.join(directory, 'evidence-manifest.json'), manifest);
    const commit = {
      spec: 'puax-eval-regrade-commit/v1',
      regrade_id: currentId,
      original_run_manifest_sha256: originalRunManifest,
      grader_source_bundle_sha256: metadata.grader_source_bundle_sha256 || null,
      previous_regrade_sha256: previousCommit ? previousCommit.commit_sha256 : null,
      manifest_sha256: sha256(manifest),
      committed_at: new Date().toISOString(),
    };
    commit.commit_sha256 = sha256(commit);
    writeJsonRecoverable(path.join(directory, 'regrade-commit.json'), commit);
    return publishRegradeHead(run, parent, commit);
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

function verifyRegradeChain(run, options = {}) {
  const parent = path.join(run.directory, 'regrades');
  if (!fs.existsSync(parent)) return { valid: true, errors: [] };
  const errors = [];
  const originalRunManifest = JSON.parse(fs.readFileSync(path.join(run.directory, 'completion.json'), 'utf8')).manifest_sha256;
  let previousHash = null;
  let recoverable = false;
  const ids = fs.readdirSync(parent)
    .filter(id => id !== '.commit-lock' && fs.statSync(path.join(parent, id)).isDirectory())
    .filter(id => fs.existsSync(path.join(parent, id, 'regrade-commit.json')))
    .sort();
  for (const id of ids) {
    try {
      const directory = path.join(parent, id);
      const commit = JSON.parse(fs.readFileSync(path.join(directory, 'regrade-commit.json'), 'utf8'));
      const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'evidence-manifest.json'), 'utf8'));
      errors.push(...verifyArtifactManifest(directory, manifest, 'regrade').map(error => `${id}: ${error}`));
      if (commit.spec !== 'puax-eval-regrade-commit/v1' || commit.regrade_id !== id) errors.push(`${id}: regrade identity or spec mismatch`);
      const inputManifestFile = path.join(directory, 'manifest.json');
      if (fs.existsSync(inputManifestFile)) {
        const inputManifest = JSON.parse(fs.readFileSync(inputManifestFile, 'utf8'));
        if (inputManifest.spec === 'puax-eval-regrade/v1' && inputManifest.grader_source_bundle_sha256 !== commit.grader_source_bundle_sha256) {
          errors.push(`${id}: grader source bundle differs from regrade input manifest`);
        }
      }
      if (commit.manifest_sha256 !== sha256(manifest)) errors.push(`${id}: regrade manifest digest mismatch`);
      if (commit.original_run_manifest_sha256 !== originalRunManifest) errors.push(`${id}: regrade is bound to a different original run`);
      if (commit.previous_regrade_sha256 !== previousHash) errors.push(`${id}: regrade predecessor mismatch`);
      const { commit_sha256: recordedHash, ...commitBody } = commit;
      if (recordedHash !== sha256(commitBody)) errors.push(`${id}: regrade commit digest mismatch`);
      previousHash = commit.commit_sha256;
    } catch (error) {
      errors.push(`${id}: invalid regrade evidence: ${error.message}`);
    }
  }
  if (ids.length && !options.skipHead) {
    try {
      const head = JSON.parse(fs.readFileSync(path.join(parent, 'HEAD.json'), 'utf8'));
      const publishedIndex = ids.indexOf(head.regrade_id);
      if (publishedIndex < 0) errors.push('regrade HEAD points outside the committed chain');
      else {
        const publishedCommit = JSON.parse(fs.readFileSync(path.join(parent, head.regrade_id, 'regrade-commit.json'), 'utf8'));
        if (head.commit_sha256 !== publishedCommit.commit_sha256) errors.push('regrade HEAD digest differs from its commit');
        if (publishedIndex !== ids.length - 1 || head.commit_sha256 !== previousHash) recoverable = true;
      }
    } catch { recoverable = true; }
  }
  return { valid: errors.length === 0, recoverable, errors };
}

function recoverRegradeHead(run) {
  const parent = path.join(run.directory, 'regrades');
  if (!fs.existsSync(parent)) return null;
  const committed = fs.readdirSync(parent)
    .filter(id => fs.existsSync(path.join(parent, id, 'regrade-commit.json')))
    .sort();
  if (!committed.length) return null;
  const latest = committed[committed.length - 1];
  return commitRegrade(run, path.join(parent, latest), { original_run_manifest_sha256: run.manifest_sha256 });
}

function acquireLatestLock(file) {
  const lock = `${file}.lock`;
  const temporary = `${lock}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeImmutable(temporary, JSON.stringify({ pid: process.pid }));
  try {
    while (true) {
      try { fs.linkSync(temporary, lock); return lock; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        let alive = false;
        try {
          const pid = JSON.parse(fs.readFileSync(lock, 'utf8')).pid;
          process.kill(Number(pid), 0);
          alive = true;
        } catch { /* stale or malformed latest lock */ }
        if (alive) return null;
        fs.rmSync(lock, { force: true });
      }
    }
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function writeLatest(mode, run, completion, reportJson) {
  assertSafeId(mode, 'mode');
  assertSafeId(run.latestKey || mode, 'latestKey');
  const root = path.join(path.dirname(run.root), 'latest');
  fs.mkdirSync(root, { recursive: true });
  const pointer = {
    spec: 'puax-eval-latest/v1',
    mode,
    run_id: run.run_id,
    run_ref: path.relative(root, run.directory).replace(/\\/g, '/'),
    status: completion.status,
    effect_status: completion.effect_status,
    report_sha256: sha256(reportJson),
    updated_at: completion.completed_at,
  };
  const file = path.join(root, `${run.latestKey || mode}.json`);
  const lock = acquireLatestLock(file);
  if (!lock) return;
  try {
    if (fs.existsSync(file)) {
      try {
        const current = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (current.updated_at > pointer.updated_at) return;
      } catch { /* replace an invalid pointer from a valid committed run */ }
    }
    atomicReplace(file, `${JSON.stringify(pointer, null, 2)}\n`);
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

function resolveRun(reference, root = DEFAULT_RUNS_ROOT) {
  const resolvedRoot = path.resolve(root);
  if (!path.isAbsolute(reference)) assertSafeId(reference, 'run reference');
  const directory = path.isAbsolute(reference) ? path.resolve(reference) : path.join(resolvedRoot, reference);
  if (path.dirname(directory) !== resolvedRoot) throw new Error('Run reference must identify a direct child of the runs root');
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'run.json'), 'utf8'));
  const completionPath = path.join(directory, 'completion.json');
  let completion = null;
  if (fs.existsSync(completionPath)) {
    const raw = JSON.parse(fs.readFileSync(completionPath, 'utf8'));
    completion = Object.fromEntries([
      'completed_at', 'status', 'effect_status', 'report_ref', 'report_sha256',
      'manifest_sha256', 'planned_trials', 'committed_trials', 'incomplete_trial_ids', 'invalid_trial_ids',
    ].filter(key => key in raw).map(key => [key, raw[key]]));
  }
  return { ...manifest, ...completion, directory, root };
}

module.exports = {
  DEFAULT_RUNS_ROOT,
  TRIAL_EVIDENCE_LIMIT,
  RUN_EVIDENCE_LIMIT,
  ensureDiskBudget,
  syncDirectory,
  stableStringify,
  sha256,
  newRunId,
  createRun,
  createTrialDirectory,
  writeTrial,
  completeRun,
  resolveRun,
  writeJsonImmutable,
  writeImmutable,
  writeJsonRecoverable,
  buildArtifactManifest,
  verifyArtifactManifest,
  verifyTrialCommit,
  verifyRun,
  commitRegrade,
  recoverRegradeHead,
  verifyRegradeChain,
};
