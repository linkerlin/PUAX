#!/usr/bin/env node

const { spawn } = require('child_process');
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('fs');
const { join } = require('path');
const { tmpdir } = require('os');

const dir = mkdtempSync(join(tmpdir(), 'puax-crash-recovery-'));
const worker = join(__dirname, 'lib', 'state-writer-worker.js');
const child = spawn(process.execPath, [worker, dir, 'crashing-worker', '100000'], { stdio: 'ignore' });
let killed = false;
const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, 50);

child.once('exit', () => {
  clearTimeout(timer);
  try {
    if (!killed) throw new Error('写入进程在故障注入前已退出');
    const file = join(dir, 'session-state.json');
    if (existsSync(file)) JSON.parse(readFileSync(file, 'utf-8'));
    const { StateManager } = require('../puax-mcp-server/build/core/state-manager.js');
    const manager = new StateManager(dir);
    manager.recordFailure('shared-session', 'post-crash', 'Bash');
    const state = manager.getSessionState('shared-session');
    if (!state || state.failureCount < 1) throw new Error('崩溃后无法恢复写入');
    console.log('✅ 真实进程崩溃恢复：状态 JSON 可解析，陈旧锁可清除，后续写入成功');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
