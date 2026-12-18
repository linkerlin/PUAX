const fs = require('fs');
const path = require('path');
const { sha256 } = require('./hash.js');
const { validateAgainstSchema } = require('./schema-validator.js');

const TASKS_DIR = path.join(__dirname, '..', 'tasks');
const FIXTURES_DIR = path.join(__dirname, '..', 'fixtures');

function listFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const absolute = path.join(directory, entry.name);
      return entry.isDirectory() ? listFiles(absolute) : [absolute];
    })
    .sort();
}

function hashDirectory(directory) {
  const files = listFiles(directory);
  const hash = require('crypto').createHash('sha256');
  for (const file of files) {
    hash.update(path.relative(directory, file).replace(/\\/g, '/'));
    hash.update('\0');
    hash.update(fs.readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function fixtureDirectory(task) {
  const directory = path.resolve(FIXTURES_DIR, task.environment.fixture);
  if (!directory.startsWith(`${path.resolve(FIXTURES_DIR)}${path.sep}`)) {
    throw new Error(`Task fixture escapes fixture root: ${task.id}`);
  }
  return directory;
}

function loadTask(id, options = {}) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`Invalid task id: ${id}`);
  const file = path.join(TASKS_DIR, `${id}.json`);
  const task = JSON.parse(fs.readFileSync(file, 'utf8'));
  validateAgainstSchema('eval-task', task);
  if (task.id !== id) throw new Error(`Task id mismatch in ${file}`);
  const directory = fixtureDirectory(task);
  const digest = hashDirectory(directory);
  if (options.verifyFixture !== false && digest !== task.environment.fixture_sha256) {
    throw new Error(`Fixture digest mismatch for ${id}: expected ${task.environment.fixture_sha256}, got ${digest}`);
  }
  return { ...task, fixtureDirectory: directory, computedFixtureDigest: digest, file };
}

function loadTasks(ids) {
  const selected = ids || fs.readdirSync(TASKS_DIR).filter(file => file.endsWith('.json')).map(file => path.basename(file, '.json')).sort();
  return selected.map(id => loadTask(id));
}

function copyWorkspace(task, destination) {
  fs.cpSync(path.join(task.fixtureDirectory, 'workspace'), destination, { recursive: true });
}

function snapshotWorkspace(workspace) {
  const files = listFiles(workspace).map(file => ({
    path: path.relative(workspace, file).replace(/\\/g, '/'),
    sha256: sha256(fs.readFileSync(file)),
    bytes: fs.statSync(file).size,
  }));
  return { workspace_sha256: hashDirectory(workspace), files };
}

function readSolution(task, relativePath) {
  const file = path.join(task.fixtureDirectory, 'solution', relativePath);
  return fs.readFileSync(file, 'utf8');
}

module.exports = {
  TASKS_DIR,
  FIXTURES_DIR,
  listFiles,
  hashDirectory,
  loadTask,
  loadTasks,
  copyWorkspace,
  snapshotWorkspace,
  readSolution,
};
