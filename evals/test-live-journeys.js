#!/usr/bin/env node

const { spawn, spawnSync } = require('child_process');
const { mkdtempSync, rmSync } = require('fs');
const http = require('http');
const net = require('net');
const { join } = require('path');
const { tmpdir } = require('os');

const root = join(__dirname, '..');
const cli = join(root, 'puax-mcp-server/build/index.js');
const dir = mkdtempSync(join(tmpdir(), 'puax-live-journeys-'));
const env = { ...process.env, PUAX_HOME: join(dir, 'home'), PUAX_USAGE_STATS: '0' };
let server;

function portAvailable() {
  return new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const port = socket.address().port;
      socket.close(() => resolve(port));
    });
  });
}

function health(port) {
  return new Promise(resolve => {
    const request = http.get(`http://127.0.0.1:${port}/health`, response => resolve(response.statusCode === 200));
    request.once('error', () => resolve(false));
    request.setTimeout(500, () => { request.destroy(); resolve(false); });
  });
}

async function main() {
  const port = await portAvailable();
  server = spawn(process.execPath, [cli, '--port', String(port), '--quiet'], { env, stdio: 'pipe' });
  let ready = false;
  for (let i = 0; i < 50; i++) {
    if (await health(port)) { ready = true; break; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!ready) throw new Error('真实 HTTP 服务未就绪');

  const hook = spawnSync(process.execPath, [cli, 'hook', 'user-prompt', '--session-id', 'live-hook', '--event-id', 'live-hook-1', '--message', '为什么还不行', '--harness', 'sdk'], { env, encoding: 'utf-8' });
  if (hook.status !== 0 || !hook.stdout.includes('additionalContext')) throw new Error(`原生 Hook 演练失败: ${hook.stdout}${hook.stderr}`);

  const python = spawnSync('python', ['live_amp_journey.py', `http://127.0.0.1:${port}`], {
    cwd: join(root, 'distributions/python'), env, encoding: 'utf-8',
  });
  if (python.status !== 0 || !python.stdout.includes('python-http')) throw new Error(`Python HTTP 演练失败: ${python.stdout}${python.stderr}`);
  console.log('✅ 双通道真实演练：原生 Hook 进程 + Python SDK → 真实 HTTP PUAX 服务');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  if (server) server.kill();
  rmSync(dir, { recursive: true, force: true });
});
