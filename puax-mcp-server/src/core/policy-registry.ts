import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { getPuaxHome } from '../utils/storage-paths.js';
import { readJsonFile } from '../utils/json-store.js';
import { atomicWriteFileSync } from '../utils/atomic-write.js';
import { withFileLock } from '../utils/file-lock.js';
import { evaluatePolicyCandidate, type PolicyCandidateEvidence } from './policy-gate.js';

export interface PolicyArtifact {
  id: string;
  version: string;
  invariants: string[];
  counterexamples: string[];
  amb: PolicyCandidateEvidence['amb'];
  uxPassed: boolean;
  performancePassed: boolean;
  rollback: { previousVersion?: string };
}

export interface PolicyRecord {
  artifact: PolicyArtifact;
  status: 'rejected' | 'experimental' | 'candidate' | 'canary' | 'default' | 'rolled_back';
  reasons: string[];
  previousDefault?: string;
  history: Array<{ at: string; status: PolicyRecord['status']; reasons: string[] }>;
}

function policyPath(dir?: string): string {
  const base = dir || getPuaxHome();
  if (!existsSync(base)) mkdirSync(base, { recursive: true });
  return join(base, 'policies.json');
}

function evidence(artifact: PolicyArtifact, governanceViolations: string[] = []): PolicyCandidateEvidence {
  return {
    formalPassed: artifact.invariants.length > 0,
    counterexamplesPassed: artifact.counterexamples.length > 0,
    amb: artifact.amb,
    uxPassed: artifact.uxPassed,
    performancePassed: artifact.performancePassed,
    governanceViolations,
  };
}

export class PolicyRegistry {
  constructor(private readonly baseDir?: string) {}

  register(artifact: PolicyArtifact, governanceViolations: string[] = []): PolicyRecord {
    if (!artifact.id.trim() || !artifact.version.trim() || !artifact.rollback) throw new Error('PUAX_POLICY_INVALID');
    const decision = evaluatePolicyCandidate(evidence(artifact, governanceViolations));
    const status = decision.decision === 'reject' ? 'rejected' : decision.decision === 'promote' ? 'candidate' : 'experimental';
    const record: PolicyRecord = {
      artifact,
      status,
      reasons: decision.reasons,
      history: [{ at: new Date().toISOString(), status, reasons: decision.reasons }],
    };
    this.mutate(all => { all[artifact.id] = record; });
    return record;
  }

  startCanary(id: string): PolicyRecord {
    return this.mutate(all => {
      const record = this.required(all, id);
      const decision = evaluatePolicyCandidate(evidence(record.artifact));
      if (decision.decision !== 'promote') throw new Error('PUAX_POLICY_NOT_PROMOTABLE');
      record.previousDefault = Object.values(all).find(item => item.status === 'default')?.artifact.id;
      this.transition(record, 'canary', ['进入受控 canary']);
      all[id] = record;
      return record;
    });
  }

  completeCanary(id: string, governanceViolations: string[] = []): PolicyRecord {
    return this.mutate(all => {
      const record = this.required(all, id);
      if (record.status !== 'canary') throw new Error('PUAX_POLICY_NOT_IN_CANARY');
      const decision = evaluatePolicyCandidate(evidence(record.artifact, governanceViolations));
      if (decision.decision === 'promote') {
        this.transition(record, 'default', decision.reasons);
      } else {
        this.transition(record, 'rolled_back', decision.reasons);
        this.restorePrevious(all, record.previousDefault);
      }
      all[id] = record;
      return record;
    });
  }

  rollback(id: string, reason: string): PolicyRecord {
    return this.mutate(all => {
      const record = this.required(all, id);
      this.transition(record, 'rolled_back', [reason]);
      this.restorePrevious(all, record.previousDefault);
      all[id] = record;
      return record;
    });
  }

  get(id: string): PolicyRecord | null {
    return this.load()[id] || null;
  }

  private restorePrevious(all: Record<string, PolicyRecord>, previousId?: string): void {
    if (!previousId || !all[previousId]) return;
    this.transition(all[previousId], 'default', ['回滚恢复上一默认策略']);
  }

  private transition(record: PolicyRecord, status: PolicyRecord['status'], reasons: string[]): void {
    record.status = status;
    record.reasons = reasons;
    record.history.push({ at: new Date().toISOString(), status, reasons });
  }

  private required(all: Record<string, PolicyRecord>, id: string): PolicyRecord {
    const record = all[id];
    if (!record) throw new Error(`PUAX_POLICY_NOT_FOUND: ${id}`);
    return record;
  }

  private mutate<T>(operation: (all: Record<string, PolicyRecord>) => T): T {
    return withFileLock(policyPath(this.baseDir), () => {
      const all = this.load();
      const result = operation(all);
      atomicWriteFileSync(policyPath(this.baseDir), JSON.stringify(all, null, 2));
      return result;
    });
  }

  private load(): Record<string, PolicyRecord> {
    return readJsonFile<Record<string, PolicyRecord>>(policyPath(this.baseDir)) || {};
  }
}

export const policyRegistry = new PolicyRegistry();
