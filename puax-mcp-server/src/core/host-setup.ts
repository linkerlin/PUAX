import { createHash, randomUUID } from 'crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'fs';
import { dirname, isAbsolute, join, relative, resolve } from 'path';
import { tmpdir } from 'os';
import { exportPlatform } from '../tools/export-platform.js';
import { getHostSetupTargets } from './host-doctor.js';
import { assertDoctorTargetDir, isPathInside } from '../utils/path-security.js';
import { getPuaxHome } from '../utils/storage-paths.js';
import { atomicWriteFileSync } from '../utils/atomic-write.js';
import { readJsonFile } from '../utils/json-store.js';

export interface SetupFile {
  hostId: string;
  source: string;
  destination: string;
  relativePath: string;
}

export interface SetupPlan {
  id: string;
  targetDir: string;
  stagingDir: string;
  files: SetupFile[];
  errors: string[];
}

export interface InstalledFile {
  hostId: string;
  destination: string;
  backupPath?: string;
  installedHash: string;
}

export interface SetupManifest {
  id: string;
  createdAt: string;
  targetDir: string;
  files: InstalledFile[];
}

export interface SetupResult {
  status: 'planned' | 'installed';
  id: string;
  targetDir: string;
  files: Array<{ hostId: string; destination: string }>;
  errors: string[];
  manifestPath?: string;
}

function hash(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function manifestsRoot(): string {
  const dir = join(getPuaxHome(), 'setup');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

export function latestSetupPath(): string {
  return join(manifestsRoot(), 'latest.json');
}

export function createHostSetupPlan(targetDir: string, specificHost?: string): SetupPlan {
  const safeDir = assertDoctorTargetDir(targetDir);
  const targets = getHostSetupTargets(safeDir, specificHost);
  if (targets.length === 0) throw new Error(`PUAX_HOST_UNKNOWN: ${specificHost || '(none)'}`);
  const id = randomUUID();
  const stagingDir = mkdtempSync(join(tmpdir(), 'puax-setup-'));
  const files: SetupFile[] = [];
  const errors: string[] = [];

  for (const target of targets) {
    const stagingOutput = join(stagingDir, target.hostId);
    const result = exportPlatform({
      platform: target.adapterId,
      outputPath: stagingOutput,
      roleFilter: ['military-warrior', 'shaman-musk', 'dream-zuowang'],
    });
    if (!result.success) {
      errors.push(`${target.hostId}: ${result.errors.join('; ')}`);
      continue;
    }
    for (const exported of result.exportedFiles) {
      const source = isAbsolute(exported) ? resolve(exported) : resolve(stagingOutput, exported);
      if (!isPathInside(source, stagingOutput) || !existsSync(source)) {
        errors.push(`${target.hostId}: 导出文件越界或不存在 ${exported}`);
        continue;
      }
      const relativePath = relative(stagingOutput, source);
      const destination = resolve(target.outputPath, relativePath);
      if (!isPathInside(destination, safeDir)) {
        errors.push(`${target.hostId}: 目标文件越界 ${relativePath}`);
        continue;
      }
      files.push({ hostId: target.hostId, source, destination, relativePath });
    }
  }
  return { id, targetDir: safeDir, stagingDir, files, errors };
}

function restoreFiles(files: InstalledFile[]): Array<{ destination: string; status: 'restored' | 'removed' | 'preserved-user-change' }> {
  const results: Array<{ destination: string; status: 'restored' | 'removed' | 'preserved-user-change' }> = [];
  for (const file of [...files].reverse()) {
    if (existsSync(file.destination) && hash(readFileSync(file.destination)) !== file.installedHash) {
      results.push({ destination: file.destination, status: 'preserved-user-change' });
      continue;
    }
    if (file.backupPath && existsSync(file.backupPath)) {
      atomicWriteFileSync(file.destination, readFileSync(file.backupPath, 'utf-8'));
      results.push({ destination: file.destination, status: 'restored' });
    } else if (existsSync(file.destination)) {
      unlinkSync(file.destination);
      results.push({ destination: file.destination, status: 'removed' });
    }
  }
  return results;
}

export function setupHosts(options: { targetDir: string; host?: string; dryRun?: boolean }): SetupResult {
  const plan = createHostSetupPlan(options.targetDir, options.host);
  const summary = {
    id: plan.id,
    targetDir: plan.targetDir,
    files: plan.files.map(file => ({ hostId: file.hostId, destination: file.destination })),
    errors: plan.errors,
  };
  if (options.dryRun) {
    rmSync(plan.stagingDir, { recursive: true, force: true });
    return { status: 'planned', ...summary };
  }
  if (plan.files.length === 0) {
    rmSync(plan.stagingDir, { recursive: true, force: true });
    throw new Error(`PUAX_SETUP_EMPTY: ${plan.errors.join('; ') || '没有可安装文件'}`);
  }

  const backupDir = join(manifestsRoot(), plan.id);
  const installed: InstalledFile[] = [];
  try {
    for (const file of plan.files) {
      const data = readFileSync(file.source, 'utf-8');
      let backupPath: string | undefined;
      if (existsSync(file.destination)) {
        backupPath = join(backupDir, `${installed.length}.bak`);
        if (!existsSync(dirname(backupPath))) mkdirSync(dirname(backupPath), { recursive: true });
        atomicWriteFileSync(backupPath, readFileSync(file.destination, 'utf-8'));
      }
      if (!existsSync(dirname(file.destination))) mkdirSync(dirname(file.destination), { recursive: true });
      atomicWriteFileSync(file.destination, data);
      installed.push({ hostId: file.hostId, destination: file.destination, backupPath, installedHash: hash(data) });
    }
  } catch (error) {
    restoreFiles(installed);
    rmSync(plan.stagingDir, { recursive: true, force: true });
    throw error;
  }

  const manifest: SetupManifest = { id: plan.id, createdAt: new Date().toISOString(), targetDir: plan.targetDir, files: installed };
  const manifestPath = join(backupDir, 'manifest.json');
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  atomicWriteFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  atomicWriteFileSync(latestSetupPath(), JSON.stringify({ ...manifest, manifestPath }, null, 2));
  rmSync(plan.stagingDir, { recursive: true, force: true });
  return { status: 'installed', ...summary, manifestPath };
}

export function rollbackHostSetup(manifestPath?: string): { status: 'rolled-back'; results: ReturnType<typeof restoreFiles> } {
  const latest = readJsonFile<SetupManifest & { manifestPath?: string }>(latestSetupPath());
  const path = manifestPath || latest?.manifestPath;
  if (!path) throw new Error('PUAX_SETUP_NOT_FOUND: 没有可回滚安装');
  const manifest = readJsonFile<SetupManifest>(path);
  if (!manifest) throw new Error(`PUAX_SETUP_NOT_FOUND: ${path}`);
  const results = restoreFiles(manifest.files);
  atomicWriteFileSync(latestSetupPath(), JSON.stringify({ ...manifest, manifestPath: path, rolledBackAt: new Date().toISOString() }, null, 2));
  return { status: 'rolled-back', results };
}

export function readHostSetup(): (SetupManifest & { manifestPath?: string; rolledBackAt?: string }) | null {
  return readJsonFile<SetupManifest & { manifestPath?: string; rolledBackAt?: string }>(latestSetupPath()) || null;
}
