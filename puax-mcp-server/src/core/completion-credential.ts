import { createHash, randomUUID } from 'crypto';
import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { getPuaxHome } from '../utils/storage-paths.js';
import { readJsonFile } from '../utils/json-store.js';
import { atomicWriteFileSync } from '../utils/atomic-write.js';
import { withFileLock } from '../utils/file-lock.js';
import type { EvidenceSource } from './outcome-settlement.js';

export interface CompletionCredential {
  credential_id: string;
  outcome_id: string;
  contract_id: string;
  contract_revision: number;
  code_revision: string;
  evidence_source: EvidenceSource;
  evidence_ref: string;
  acceptance: string[];
  commands: Array<{ command: string; exit_code: number; output_sha256: string }>;
  created_at: string;
  status: 'active' | 'stale' | 'revoked';
  invalidation_reason?: string;
}

function credentialPath(dir?: string): string {
  const base = dir || getPuaxHome();
  if (!existsSync(base)) mkdirSync(base, { recursive: true });
  return join(base, 'completion-credentials.json');
}

export function evaluateCredential(
  credential: Pick<CompletionCredential, 'status' | 'contract_revision' | 'code_revision' | 'invalidation_reason'>,
  context: { contract_revision: number; code_revision: string },
): { valid: boolean; reason: string } {
  if (credential.status === 'revoked') return { valid: false, reason: 'revoked' };
  if (credential.status === 'stale') return { valid: false, reason: credential.invalidation_reason || 'stale' };
  if (credential.contract_revision !== context.contract_revision || credential.code_revision !== context.code_revision) {
    return { valid: false, reason: '合同或代码 revision 已变化' };
  }
  return { valid: true, reason: 'active' };
}

export class CompletionCredentialStore {
  constructor(private readonly baseDir?: string) {}

  issue(input: Omit<CompletionCredential, 'credential_id' | 'created_at' | 'status'>): CompletionCredential {
    return withFileLock(credentialPath(this.baseDir), () => {
      const all = this.load();
      const existing = Object.values(all).find(credential => credential.outcome_id === input.outcome_id);
      if (existing) return existing;
      const credential: CompletionCredential = {
        ...input,
        credential_id: randomUUID(),
        created_at: new Date().toISOString(),
        status: 'active',
      };
      all[credential.credential_id] = credential;
      this.save(all);
      return credential;
    });
  }

  get(id: string): CompletionCredential | null {
    return this.load()[id] || null;
  }

  verify(id: string, context: { contract_revision: number; code_revision: string }): { valid: boolean; reason: string; credential: CompletionCredential } {
    return withFileLock(credentialPath(this.baseDir), () => {
      const all = this.load();
      const credential = all[id];
      if (!credential) throw new Error(`PUAX_CREDENTIAL_NOT_FOUND: ${id}`);
      const evaluation = evaluateCredential(credential, context);
      if (evaluation.reason === '合同或代码 revision 已变化') {
        credential.status = 'stale';
        credential.invalidation_reason = evaluation.reason;
        this.save(all);
      }
      return { ...evaluation, credential };
    });
  }

  revoke(id: string, reason: string): CompletionCredential {
    return withFileLock(credentialPath(this.baseDir), () => {
      const all = this.load();
      const credential = all[id];
      if (!credential) throw new Error(`PUAX_CREDENTIAL_NOT_FOUND: ${id}`);
      credential.status = 'revoked';
      credential.invalidation_reason = reason;
      this.save(all);
      return credential;
    });
  }

  private load(): Record<string, CompletionCredential> {
    return readJsonFile<Record<string, CompletionCredential>>(credentialPath(this.baseDir)) || {};
  }

  private save(data: Record<string, CompletionCredential>): void {
    atomicWriteFileSync(credentialPath(this.baseDir), JSON.stringify(data, null, 2));
  }
}

export function hashCommandOutput(output: string): string {
  return createHash('sha256').update(output).digest('hex');
}

export const completionCredentialStore = new CompletionCredentialStore();
