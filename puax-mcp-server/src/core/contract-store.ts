import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { getPuaxHome } from '../utils/storage-paths.js';
import { atomicWriteFileSync } from '../utils/atomic-write.js';
import { readJsonFile } from '../utils/json-store.js';
import { withFileLock } from '../utils/file-lock.js';
import { defineContract, type DefineContractInput, type TaskContract } from './governance.js';

export type ContractOrigin = 'operator' | 'agent';

export interface StoredContract {
  revision: number;
  origin: ContractOrigin;
  contract: TaskContract;
  updatedAt: string;
}

interface ContractFile {
  version: 1;
  contracts: Record<string, StoredContract[]>;
}

function contractPath(dir?: string): string {
  const base = dir || getPuaxHome();
  if (!existsSync(base)) mkdirSync(base, { recursive: true });
  return join(base, 'contracts.json');
}

function sameDefinition(a: TaskContract, b: TaskContract): boolean {
  return a.feature_id === b.feature_id
    && a.intent === b.intent
    && JSON.stringify(a.acceptance) === JSON.stringify(b.acceptance)
    && JSON.stringify(a.forbidden) === JSON.stringify(b.forbidden)
    && JSON.stringify(a.verify_commands) === JSON.stringify(b.verify_commands);
}

export class TaskContractStore {
  constructor(private readonly baseDir?: string) {}

  define(input: DefineContractInput, origin: ContractOrigin): StoredContract {
    return withFileLock(contractPath(this.baseDir), () => {
      const file = this.load();
      const versions = file.contracts[input.feature_id] || [];
      const latest = versions[versions.length - 1] as StoredContract | undefined;
      const contract = defineContract(input);
      if (latest && latest.origin === origin && sameDefinition(latest.contract, contract)) return latest;
      const record: StoredContract = {
        revision: versions.length + 1,
        origin,
        contract: { ...contract, created_at: latest?.contract.created_at || contract.created_at },
        updatedAt: new Date().toISOString(),
      };
      file.contracts[input.feature_id] = [...versions, record];
      atomicWriteFileSync(contractPath(this.baseDir), JSON.stringify(file, null, 2));
      return record;
    });
  }

  get(contractId: string, revision?: number): StoredContract | null {
    const versions = this.load().contracts[contractId] || [];
    return revision === undefined ? versions[versions.length - 1] || null : versions.find(v => v.revision === revision) || null;
  }

  latest(origin?: ContractOrigin): StoredContract | null {
    const records = Object.values(this.load().contracts).flat().filter(record => !origin || record.origin === origin);
    return records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] || null;
  }

  private load(): ContractFile {
    return readJsonFile<ContractFile>(contractPath(this.baseDir)) || { version: 1, contracts: {} };
  }
}

export const taskContractStore = new TaskContractStore();
