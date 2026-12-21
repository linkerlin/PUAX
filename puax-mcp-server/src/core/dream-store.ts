import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { getPuaxHome } from '../utils/storage-paths.js';
import { readJsonFile } from '../utils/json-store.js';
import { atomicWriteFileSync } from '../utils/atomic-write.js';
import { withFileLock } from '../utils/file-lock.js';
import { StateConflictError } from '../utils/file-lock.js';

export interface DreamBoundary {
  objective: string;
  max_turns: number;
  max_hypotheses: number;
  min_hypotheses: number;
  kill_criteria: string;
}

export interface DreamArtifact {
  artifact_ref: string;
  content: string;
  category: 'HYPOTHESIS' | 'INSIGHT' | 'DISCARDED';
}

export interface DreamState {
  ref: string;
  revision: number;
  role: string;
  role_name: string;
  dream_depth: number;
  boundary: DreamBoundary;
  entered_at: string;
  status: 'dreaming' | 'awakened';
  artifacts: DreamArtifact[];
  issuedArtifactRefs: string[];
  sessionId?: string;
}

function dreamPath(dir?: string): string {
  const base = dir || getPuaxHome();
  if (!existsSync(base)) mkdirSync(base, { recursive: true });
  return join(base, 'dreams.json');
}

export class DreamStore {
  constructor(private readonly baseDir?: string) {}

  get(ref: string): DreamState | null {
    return this.load()[ref] || null;
  }

  activeForSession(sessionId: string): DreamState | null {
    return Object.values(this.load()).find(dream => dream.status === 'dreaming' && dream.sessionId === sessionId) || null;
  }

  create(state: DreamState): void {
    withFileLock(dreamPath(this.baseDir), () => {
      const states = this.load();
      const active = Object.values(states).filter(dream => dream.status === 'dreaming');
      if (active.length >= 20) throw new Error('PUAX_DREAM_CAPACITY: 同时活跃梦境已达 20，请先醒梦');
      this.saveUnlocked(states, state);
    });
  }

  save(state: DreamState, expectedRevision?: number): void {
    withFileLock(dreamPath(this.baseDir), () => {
      const states = this.load();
      this.saveUnlocked(states, state, expectedRevision);
    });
  }

  private saveUnlocked(states: Record<string, DreamState>, state: DreamState, expectedRevision?: number): void {
    const current = states[state.ref];
    if (expectedRevision !== undefined && (!current || current.revision !== expectedRevision)) {
      throw new StateConflictError(`PUAX_DREAM_CONFLICT: ${state.ref} 已被其他进程更新`);
    }
    state.revision = (state.revision ?? 0) + 1;
    states[state.ref] = state;
    const entries = Object.entries(states).sort((a, b) => a[1].entered_at.localeCompare(b[1].entered_at));
    if (entries.length > 100) {
      const removable = entries.filter(([, dream]) => dream.status === 'awakened').slice(0, entries.length - 100);
      for (const [ref] of removable) delete states[ref];
    }
    atomicWriteFileSync(dreamPath(this.baseDir), JSON.stringify(states, null, 2));
  }

  private load(): Record<string, DreamState> {
    return readJsonFile<Record<string, DreamState>>(dreamPath(this.baseDir)) || {};
  }
}

export const dreamStore = new DreamStore();
