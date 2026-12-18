const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const STATE_DIR = path.join(os.tmpdir(), 'puax-eval-reaper');
const PID_FILE = path.join(STATE_DIR, 'worker.pid');

function reapExpiredContainers() {
  const listed = spawnSync('docker', ['ps', '--all', '--quiet', '--filter', 'label=puax.managed=true'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (listed.status !== 0) return { error: listed.stderr || listed.error?.message, removed: [], managed: 0 };
  const ids = listed.stdout.trim().split(/\r?\n/).filter(Boolean);
  if (!ids.length) return { removed: [], managed: 0 };
  const inspected = spawnSync('docker', ['inspect', ...ids], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (inspected.status !== 0) return { error: inspected.stderr, removed: [], managed: ids.length };
  const now = Math.floor(Date.now() / 1000);
  const removed = [];
  for (const container of JSON.parse(inspected.stdout)) {
    const expires = Number(container.Config?.Labels?.['puax.expires_at'] || 0);
    if (expires && expires <= now) {
      const result = spawnSync('docker', ['rm', '--force', container.Id], { encoding: 'utf8', timeout: 15000, windowsHide: true });
      if (result.status === 0) removed.push(container.Name);
    }
  }
  return { removed, managed: ids.length };
}

function liveWorker() {
  try {
    const raw = fs.readFileSync(PID_FILE, 'utf8');
    let pid;
    try { pid = JSON.parse(raw).pid; }
    catch { pid = Number(raw); }
    process.kill(Number(pid), 0);
    return pid;
  } catch { return null; }
}

function ensureReaper() {
  const live = liveWorker();
  if (live) return live;
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.rmSync(PID_FILE, { force: true });
  const child = spawn(process.execPath, [path.join(__dirname, 'eval-reaper-worker.js')], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  return child.pid;
}

module.exports = { STATE_DIR, PID_FILE, reapExpiredContainers, ensureReaper, liveWorker };
