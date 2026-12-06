/**
 * 命名 Agent：伤疤、段位、journal。仿 evolver personality + 跨周期身份。
 */

import { existsSync, mkdirSync, appendFileSync } from 'fs';
import { join } from 'path';
import { getPuaxHome } from '../utils/storage-paths.js';
import { atomicWriteFileSync } from '../utils/atomic-write.js';
import { readJsonFile } from '../utils/json-store.js';
import type { EvolutionRank } from './evolution-engine.js';

export interface NamedAgentIdentity {
  name: string;
  created_at: string;
  updated_at: string;
  rank: EvolutionRank;
  trust: 'T1' | 'T2' | 'T3';
  scars: Array<{
    at: string;
    lesson: string;
    invariant?: string;
    trace?: string[];
    policyVersion?: string;
    regression?: string;
    scarId?: string;
  }>;
  stats: {
    cycles: number;
    wins: number;
    losses: number;
  };
  processed_outcomes?: string[];
}

function agentDir(name: string, base?: string): string {
  const safe = name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'main';
  const dir = join(base || getPuaxHome(), 'agents', safe);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

function defaultIdentity(name: string): NamedAgentIdentity {
  const now = new Date().toISOString();
  return {
    name,
    created_at: now,
    updated_at: now,
    rank: '见习',
    trust: 'T1',
    scars: [],
    stats: { cycles: 0, wins: 0, losses: 0 },
  };
}

export class NamedAgentStore {
  constructor(private readonly baseDir?: string) {}

  load(name = 'main'): NamedAgentIdentity {
    const file = join(agentDir(name, this.baseDir), 'identity.json');
    const existing = readJsonFile<NamedAgentIdentity>(file);
    if (existing) return existing;
    const identity = defaultIdentity(name);
    this.save(identity);
    return identity;
  }

  save(identity: NamedAgentIdentity): void {
    identity.updated_at = new Date().toISOString();
    const file = join(agentDir(identity.name, this.baseDir), 'identity.json');
    atomicWriteFileSync(file, JSON.stringify(identity, null, 2));
  }

  journal(name: string, entry: Record<string, unknown>): void {
    const file = join(agentDir(name, this.baseDir), 'journal.jsonl');
    appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
  }

  applyOutcome(input: { outcomeId: string; agentName: string; success: boolean; scar?: string }): NamedAgentIdentity {
    const id = this.load(input.agentName);
    id.processed_outcomes ??= [];
    if (id.processed_outcomes.includes(input.outcomeId)) return id;
    id.processed_outcomes.push(input.outcomeId);
    id.processed_outcomes = id.processed_outcomes.slice(-1000);
    id.stats.cycles += 1;
    if (input.success) id.stats.wins += 1;
    else id.stats.losses += 1;
    if (input.scar) {
      id.scars.push({ at: new Date().toISOString(), lesson: input.scar });
      id.scars = id.scars.slice(-30);
    }
    const rate = id.stats.wins / Math.max(1, id.stats.cycles);
    id.trust = rate >= 0.8 && id.stats.cycles >= 8 ? 'T3' : rate >= 0.5 && id.stats.cycles >= 3 ? 'T2' : 'T1';
    this.save(id);
    this.journal(input.agentName, { kind: 'trusted_outcome', outcome_id: input.outcomeId, success: input.success, trust: id.trust });
    return id;
  }

  recordCounterexample(name: string, input: {
    scarId: string;
    invariant: string;
    trace: string[];
    policyVersion: string;
    regression: string;
    lesson: string;
  }): NamedAgentIdentity {
    const id = this.load(name);
    if (id.scars.some(scar => scar.scarId === input.scarId)) return id;
    id.scars.push({ at: new Date().toISOString(), ...input });
    id.scars = id.scars.slice(-30);
    this.save(id);
    this.journal(name, { kind: 'counterexample', ...input });
    return id;
  }

  recordCycle(name: string, success: boolean, scar?: string, rank?: EvolutionRank): NamedAgentIdentity {
    const id = this.load(name);
    id.stats.cycles += 1;
    if (success) id.stats.wins += 1;
    else id.stats.losses += 1;
    if (scar) {
      id.scars.push({ at: new Date().toISOString(), lesson: scar });
      id.scars = id.scars.slice(-30);
    }
    if (rank) id.rank = rank;
    const rate = id.stats.wins / Math.max(1, id.stats.cycles);
    id.trust = rate >= 0.8 && id.stats.cycles >= 8 ? 'T3' : rate >= 0.5 && id.stats.cycles >= 3 ? 'T2' : 'T1';
    this.save(id);
    this.journal(name, { kind: 'cycle', success, scar, rank: id.rank, trust: id.trust });
    return id;
  }
}

export const namedAgentStore = new NamedAgentStore();
