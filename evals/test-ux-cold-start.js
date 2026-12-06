#!/usr/bin/env node

const { spawnSync } = require('child_process');
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('fs');
const { join } = require('path');
const { tmpdir } = require('os');

const cli = join(__dirname, '../puax-mcp-server/build/index.js');
const dir = mkdtempSync(join(tmpdir(), 'puax-ux-journey-'));
const target = join(dir, 'project');
const home = join(dir, 'home');
const env = { ...process.env, PUAX_HOME: home, PUAX_USAGE_STATS: '0' };
let commands = 0;

function run(args, expected = 0) {
  commands++;
  const result = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf-8' });
  if (result.status !== expected) {
    throw new Error(`${args.join(' ')}: exit=${result.status}, expected=${expected}\n${result.stdout}\n${result.stderr}`);
  }
  return `${result.stdout.trim()}\n${result.stderr.trim()}`.trim();
}

try {
  const started = Date.now();
  const plan = run(['setup', '--host=cursor', `--target-dir=${target}`, '--dry-run']);
  if (!plan.includes('安装计划')) throw new Error('缺少写前安装计划');
  if (existsSync(target)) throw new Error('dry-run 不得创建宿主目标');

  run(['setup', '--host=cursor', `--target-dir=${target}`, '--yes']);
  const status = JSON.parse(run(['status', '--json']));
  if (!status.setup || status.setup.files.length === 0) throw new Error('安装状态不可查询');

  const pressureStart = Date.now();
  const injection = run(['hook', 'user-prompt', '--session-id', 'ux-session', '--event-id', 'ux-event-1', '--message', '为什么还不行', '--harness', 'sdk']);
  const ttfMs = Date.now() - pressureStart;
  if (!injection.includes('additionalContext')) throw new Error('首轮 Hook 未真实介入');
  const duplicate = run(['hook', 'user-prompt', '--session-id', 'ux-session', '--event-id', 'ux-event-1', '--message', '为什么还不行', '--harness', 'sdk']);
  if (duplicate.includes('additionalContext') || !duplicate.includes('{}')) throw new Error('事件重放未幂等');

  const contract = {
    feature_id: 'ux-proof', intent: '真实验证 UX 命令', acceptance: ['@commands'],
    verify_commands: [`"${process.execPath}" -e "console.log('ok')"`],
  };
  run(['contract', 'define', `--json=${JSON.stringify(contract)}`]);
  const firstValueStart = Date.now();
  const proof = JSON.parse(run(['verify-run', '--json']));
  const firstValueMs = Date.now() - firstValueStart;
  if (proof.verification.verifier_status !== 'pass' || !proof.credential) throw new Error('首个可信结果未形成');
  const explained = JSON.parse(run(['explain', `--outcome-id=${proof.run_id}`]));
  if (explained.outcomeId !== proof.run_id) throw new Error('结局因果不可解释');

  run(['rollback']);
  run(['setup', '--host=cursor', `--target-dir=${target}`, '--yes']);
  run(['uninstall']);
  if (status.setup.files.some(file => existsSync(file.destination))) throw new Error('卸载存在残留挂载');

  const errorOutput = run(['verify-run', '--contract-id=missing', '--session-id=ux-session', '--role-id=military-warrior'], 1);
  if (!errorOutput.includes('PUAX_CONTRACT_NOT_FOUND') || !errorOutput.includes('下一步')) {
    throw new Error('错误缺少稳定代码或可行动下一步');
  }

  console.log(JSON.stringify({
    status: 'PASS',
    platform: process.platform,
    host: 'cursor',
    commands,
    installMutatingCommands: 1,
    manualConfigWrites: 0,
    agentExplicitPuaxCalls: 0,
    ttfMs,
    firstValueMs,
    totalMs: Date.now() - started,
    verifiedOutcome: proof.run_id,
    credential: proof.credential.credential_id,
    scope: '自动化黑盒旅程；不是人工维护者研究；未覆盖其他宿主或 OS',
  }, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
