import { createHash, randomUUID } from 'crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'fs';
import { dirname, join, relative, resolve } from 'path';
import { getPuaxHome } from '../utils/storage-paths.js';
import { atomicWriteFileSync } from '../utils/atomic-write.js';
import { readJsonFile } from '../utils/json-store.js';
import { isPathInside } from '../utils/path-security.js';

const STATE_FILES = [
  'session-state.json', 'evolve-progress.json', 'outcomes.jsonl', 'outcome-weights.json',
  'evolution.json', 'proofs.jsonl', 'contracts.json', 'dreams.json', 'arena.json',
  'completion-credentials.json', 'custom-roles.json', 'memory_graph.jsonl',
];

interface StateFileEntry {
  relativePath: string;
  sha256: string;
}

interface StateBackupManifest {
  id: string;
  createdAt: string;
  baseDir: string;
  files: StateFileEntry[];
}

function digest(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function manifestPath(id: string, baseDir?: string): string {
  return join(baseDir || getPuaxHome(), 'migrations', id, 'manifest.json');
}

function collectDirectory(baseDir: string, subdir: string, out: string[]): void {
  const root = join(baseDir, subdir);
  if (!existsSync(root)) return;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else out.push(relative(baseDir, path));
    }
  };
  walk(root);
}

function collect(baseDir: string): StateFileEntry[] {
  const files = STATE_FILES.filter(file => existsSync(join(baseDir, file)));
  collectDirectory(baseDir, 'agents', files);
  collectDirectory(baseDir, 'memory', files);
  return files.sort().map(path => ({
    relativePath: path,
    sha256: digest(readFileSync(join(baseDir, path), 'utf-8')),
  }));
}

export function planStateBackup(baseDir = getPuaxHome()): StateBackupManifest {
  return { id: 'preview', createdAt: new Date().toISOString(), baseDir: resolve(baseDir), files: collect(resolve(baseDir)) };
}

export function createStateBackup(baseDir = getPuaxHome()): StateBackupManifest {
  const manifest = { ...planStateBackup(baseDir), id: randomUUID(), createdAt: new Date().toISOString() };
  for (const file of manifest.files) {
    const target = join(baseDir, 'migrations', manifest.id, 'files', file.relativePath);
    if (!existsSync(dirname(target))) mkdirSync(dirname(target), { recursive: true });
    atomicWriteFileSync(target, readFileSync(join(baseDir, file.relativePath), 'utf-8'));
  }
  atomicWriteFileSync(manifestPath(manifest.id, baseDir), JSON.stringify(manifest, null, 2));
  return manifest;
}

export function planStateRestore(id: string, baseDir = getPuaxHome()) {
  const manifest = readJsonFile<StateBackupManifest>(manifestPath(id, baseDir));
  if (!manifest) throw new Error(`PUAX_MIGRATION_NOT_FOUND: ${id}`);
  return manifest.files.map(file => ({
    ...file,
    current_sha256: existsSync(join(baseDir, file.relativePath))
      ? digest(readFileSync(join(baseDir, file.relativePath), 'utf-8'))
      : null,
  }));
}

export function restoreStateBackup(
  id: string,
  baseDir = getPuaxHome(),
  options?: { purgeExtraInSubdirs?: string[] },
): { restored: number; purged: number; rollbackId: string } {
  const resolvedBase = resolve(baseDir);
  const plan = planStateRestore(id, baseDir);
  const rollback = createStateBackup(baseDir);
  const manifestPaths = new Set(plan.map(file => resolve(resolvedBase, file.relativePath)));

  for (const file of plan) {
    const backup = join(baseDir, 'migrations', id, 'files', file.relativePath);
    const content = readFileSync(backup, 'utf-8');
    if (digest(content) !== file.sha256) throw new Error(`PUAX_MIGRATION_INTEGRITY: ${file.relativePath}`);
    const target = resolve(resolvedBase, file.relativePath);
    if (!isPathInside(target, resolvedBase)) throw new Error(`PUAX_MIGRATION_ESCAPE: ${file.relativePath}`);
    if (!existsSync(dirname(target))) mkdirSync(dirname(target), { recursive: true });
    atomicWriteFileSync(target, content);
  }

  let purged = 0;
  for (const subdir of options?.purgeExtraInSubdirs || []) {
    const currentFiles: string[] = [];
    collectDirectory(resolvedBase, subdir, currentFiles);
    for (const rel of currentFiles) {
      if (rel.endsWith('.lock') || rel.endsWith('.gate')) continue;
      const abs = resolve(resolvedBase, rel);
      if (!isPathInside(abs, resolvedBase)) continue;
      if (!manifestPaths.has(abs) && existsSync(abs)) {
        unlinkSync(abs);
        purged++;
      }
    }
  }

  return { restored: plan.length, purged, rollbackId: rollback.id };
}
