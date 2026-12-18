const fs = require('fs');
const { randomUUID } = require('crypto');
const { STATE_DIR, PID_FILE, reapExpiredContainers } = require('./container-reaper.js');

fs.mkdirSync(STATE_DIR, { recursive: true });
const token = randomUUID();
try { fs.writeFileSync(PID_FILE, JSON.stringify({ pid: process.pid, token }), { flag: 'wx' }); }
catch { process.exit(0); }
const started = Date.now();
let idleSince = started;
function cleanup() {
  try {
    if (JSON.parse(fs.readFileSync(PID_FILE, 'utf8')).token === token) fs.rmSync(PID_FILE, { force: true });
  } catch { /* another worker owns the record */ }
}
process.on('exit', cleanup);
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));

function poll() {
  if (Date.now() - started > 60 * 60 * 1000) return process.exit(0);
  let delay = 5000;
  try {
    const result = reapExpiredContainers();
    if (result.managed || result.removed.length) {
      idleSince = Date.now();
      delay = 500;
    }
  } catch { /* the bounded retry loop continues */ }
  if (Date.now() - idleSince > 60000) return process.exit(0);
  setTimeout(poll, delay);
}

process.on('uncaughtException', () => process.exit(1));
process.on('unhandledRejection', () => process.exit(1));
process.title = 'puax-eval-reaper';
poll();
