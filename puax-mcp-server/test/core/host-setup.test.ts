import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { readHostSetup, rollbackHostSetup, setupHosts } from '../../src/core/host-setup.js';

describe('事务式宿主安装与回滚', () => {
  let dir: string;
  let target: string;
  let previousHome: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'puax-host-setup-'));
    target = join(dir, 'project');
    previousHome = process.env.PUAX_HOME;
    process.env.PUAX_HOME = join(dir, 'puax-home');
  });

  afterEach(() => {
    if (previousHome === undefined) delete process.env.PUAX_HOME;
    else process.env.PUAX_HOME = previousHome;
    rmSync(dir, { recursive: true, force: true });
  });

  it('dry-run 只生成计划，不写宿主目标', () => {
    const plan = setupHosts({ targetDir: target, host: 'cursor', dryRun: true });
    expect(plan.status).toBe('planned');
    expect(plan.files.length).toBeGreaterThan(0);
    expect(plan.files.every(file => !existsSync(file.destination))).toBe(true);
  });

  it('重复安装可回滚到安装前用户内容', () => {
    const first = setupHosts({ targetDir: target, host: 'cursor' });
    expect(first.status).toBe('installed');
    const firstFile = first.files[0].destination;
    expect(existsSync(firstFile)).toBe(true);
    writeFileSync(firstFile, 'user content before reinstall', 'utf-8');

    setupHosts({ targetDir: target, host: 'cursor' });
    expect(readFileSync(firstFile, 'utf-8')).not.toBe('user content before reinstall');
    const rollback = rollbackHostSetup();
    expect(rollback.status).toBe('rolled-back');
    expect(readFileSync(firstFile, 'utf-8')).toBe('user content before reinstall');
  });

  it('卸载保留安装后的用户修改并移除未修改安装文件', () => {
    const installed = setupHosts({ targetDir: target, host: 'cursor' });
    const changed = installed.files[0].destination;
    const unchanged = installed.files[1].destination;
    writeFileSync(changed, 'user edit after install', 'utf-8');
    const result = rollbackHostSetup();
    expect(result.results.some(r => r.destination === changed && r.status === 'preserved-user-change')).toBe(true);
    expect(readFileSync(changed, 'utf-8')).toBe('user edit after install');
    expect(existsSync(unchanged)).toBe(false);
    expect(readHostSetup()?.rolledBackAt).toBeDefined();
  });
});
