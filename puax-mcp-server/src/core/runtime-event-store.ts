import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { getPuaxHome } from '../utils/storage-paths.js';
import { atomicWriteFileSync } from '../utils/atomic-write.js';
import { withFileLock } from '../utils/file-lock.js';
import type { CanonicalEvent } from './canonical-event.js';
import type { SessionState } from './state-manager.js';

export interface RuntimeEventRecord {
  event: CanonicalEvent;
  result: {
    cycle_id: string;
    action: string;
    happened: boolean;
    signals: string[];
    selected_role?: string;
    outcome_status?: string;
  };
  session_revision: number;
}

function eventLogPath(dir?: string): string {
  const base = dir || getPuaxHome();
  if (!existsSync(base)) mkdirSync(base, { recursive: true });
  return join(base, 'events.jsonl');
}

function snapshotPath(sessionId: string, dir?: string): string {
  const base = join(dir || getPuaxHome(), 'event-snapshots');
  if (!existsSync(base)) mkdirSync(base, { recursive: true });
  return join(base, `${sessionId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80)}.json`);
}

export class RuntimeEventStore {
  constructor(private readonly baseDir?: string) {}

  record(record: RuntimeEventRecord): void {
    withFileLock(eventLogPath(this.baseDir), () => {
      const existing = this.readAll().find(item => item.event.event_id === record.event.event_id);
      if (existing) return;
      appendFileSync(eventLogPath(this.baseDir), JSON.stringify(record) + '\n', 'utf-8');
    });
  }

  snapshot(state: SessionState): void {
    atomicWriteFileSync(snapshotPath(state.sessionId, this.baseDir), JSON.stringify(state, null, 2));
  }

  latestSnapshot(sessionId: string): SessionState | null {
    const file = snapshotPath(sessionId, this.baseDir);
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, 'utf-8')) as SessionState;
  }

  readRecent(limit = 100): RuntimeEventRecord[] {
    return this.readAll().slice(-Math.max(0, limit));
  }

  private readAll(): RuntimeEventRecord[] {
    const file = eventLogPath(this.baseDir);
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf-8').split('\n').filter(Boolean).map((line, index) => {
      try {
        return JSON.parse(line) as RuntimeEventRecord;
      } catch (error) {
        throw new Error(`PUAX_EVENT_LOG_CORRUPT: ${file} 第 ${index + 1} 行`, { cause: error });
      }
    });
  }
}

export const runtimeEventStore = new RuntimeEventStore();
