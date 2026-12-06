import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { getPuaxHome } from '../utils/storage-paths.js';
import { withFileLock } from '../utils/file-lock.js';
import { OutcomeStore, outcomeStore as defaultOutcomeStore } from './outcome-store.js';
import { NamedAgentStore, namedAgentStore as defaultNamedAgentStore } from './named-agent.js';
import { ProofStore, proofStore as defaultProofStore } from './proof-store.js';
import { EvolutionEngine, evolutionEngine as defaultEvolutionEngine } from './evolution-engine.js';

export type EvidenceSource = 'runtime_executed' | 'trusted_attestation' | 'agent_supplied' | 'unknown';

export interface OutcomeSettlementInput {
  outcomeId: string;
  contractId: string;
  sessionId: string;
  roleId: string;
  agentName: string;
  success: boolean;
  evidenceSource: EvidenceSource;
  evidenceRef?: string;
  contractRevision?: number;
  codeRevision?: string;
  occurredAt?: string;
  taskDigest?: string;
  passed?: number;
  total?: number;
  keyCommand?: string;
  scar?: string;
}

export interface OutcomeSettlementRecord extends OutcomeSettlementInput {
  evidenceRef: string;
  recordedAt: string;
}

export type OutcomeSettlementResult =
  | { status: 'settled'; duplicate: boolean; record: OutcomeSettlementRecord }
  | { status: 'rejected'; code: 'PUAX_UNTRUSTED_OUTCOME' | 'PUAX_OUTCOME_CONFLICT' | 'PUAX_OUTCOME_INVALID'; reason: string };

interface SettlementDependencies {
  outcomes: OutcomeStore;
  agents: NamedAgentStore;
  proofs: ProofStore;
  evolution: EvolutionEngine;
}

function outcomeLogPath(dir?: string): string {
  const base = dir || getPuaxHome();
  if (!existsSync(base)) mkdirSync(base, { recursive: true });
  return join(base, 'outcomes.jsonl');
}

function requiredStrings(input: OutcomeSettlementInput): string[] {
  const keys = ['outcomeId', 'contractId', 'sessionId', 'roleId', 'agentName'] as const;
  return keys.filter(key => !input[key].trim());
}

function sameProposal(a: OutcomeSettlementInput, b: OutcomeSettlementInput): boolean {
  return a.outcomeId === b.outcomeId
    && a.contractId === b.contractId
    && a.sessionId === b.sessionId
    && a.roleId === b.roleId
    && a.agentName === b.agentName
    && a.success === b.success
    && a.evidenceSource === b.evidenceSource
    && a.evidenceRef === b.evidenceRef
    && a.contractRevision === b.contractRevision
    && a.codeRevision === b.codeRevision;
}

export class OutcomeSettlementStore {
  private readonly outcomes: OutcomeStore;
  private readonly agents: NamedAgentStore;
  private readonly proofs: ProofStore;
  private readonly evolution: EvolutionEngine;

  constructor(private readonly baseDir?: string, dependencies?: Partial<SettlementDependencies>) {
    this.outcomes = dependencies?.outcomes ?? (baseDir ? new OutcomeStore(baseDir) : defaultOutcomeStore);
    this.agents = dependencies?.agents ?? (baseDir ? new NamedAgentStore(baseDir) : defaultNamedAgentStore);
    this.proofs = dependencies?.proofs ?? (baseDir ? new ProofStore(baseDir) : defaultProofStore);
    this.evolution = dependencies?.evolution ?? (baseDir ? new EvolutionEngine(baseDir) : defaultEvolutionEngine);
  }

  settle(input: OutcomeSettlementInput): OutcomeSettlementResult {
    const missing = requiredStrings(input);
    if (missing.length > 0 || typeof input.success !== 'boolean') {
      return { status: 'rejected', code: 'PUAX_OUTCOME_INVALID', reason: `结局字段缺失或无效: ${missing.join(', ') || 'success'}` };
    }
    if (input.evidenceSource !== 'runtime_executed' && input.evidenceSource !== 'trusted_attestation') {
      return { status: 'rejected', code: 'PUAX_UNTRUSTED_OUTCOME', reason: '未核验或 Agent 自报结局不得推进战绩、信任、段位或证明。' };
    }
    if (!input.evidenceRef?.trim()) {
      return { status: 'rejected', code: 'PUAX_OUTCOME_INVALID', reason: '可信结局必须绑定 evidenceRef。' };
    }

    return withFileLock(outcomeLogPath(this.baseDir), () => this.settleLocked(input));
  }

  private settleLocked(input: OutcomeSettlementInput): OutcomeSettlementResult {
    const existing = this.readAll().find(record => record.outcomeId === input.outcomeId);
    if (existing) {
      if (!sameProposal(existing, input)) {
        return { status: 'rejected', code: 'PUAX_OUTCOME_CONFLICT', reason: `outcome_id ${input.outcomeId} 已绑定其他结局。` };
      }
      this.apply(existing);
      return { status: 'settled', duplicate: true, record: existing };
    }

    const record: OutcomeSettlementRecord = {
      ...input,
      evidenceRef: input.evidenceRef!,
      recordedAt: new Date().toISOString(),
    };
    appendFileSync(outcomeLogPath(this.baseDir), JSON.stringify(record) + '\n', 'utf-8');
    this.apply(record);
    return { status: 'settled', duplicate: false, record };
  }

  readRecent(limit = 50): OutcomeSettlementRecord[] {
    return this.readAll().slice(-Math.max(0, limit));
  }

  private apply(record: OutcomeSettlementRecord): void {
    const at = record.occurredAt || record.recordedAt;
    this.outcomes.applyOutcome(record.outcomeId, record.roleId, record.success, at);
    this.agents.applyOutcome({ outcomeId: record.outcomeId, agentName: record.agentName, success: record.success, scar: record.scar });
    this.evolution.applyOutcome(record.outcomeId, record.success);
    if (record.success && record.passed !== undefined && record.total !== undefined) {
      this.proofs.appendTrustedOutcome({
        outcome_id: record.outcomeId,
        source: record.evidenceSource === 'trusted_attestation' ? 'trusted_attestation' : 'runtime_executed',
        role: record.roleId,
        task_digest: record.taskDigest || record.contractId,
        passed: record.passed,
        total: record.total,
        key_command: record.keyCommand,
        ts: at,
      });
    }
  }

  private readAll(): OutcomeSettlementRecord[] {
    const file = outcomeLogPath(this.baseDir);
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, 'utf-8').split('\n').filter(Boolean);
    return lines.map((line, index) => {
      try {
        return JSON.parse(line) as OutcomeSettlementRecord;
      } catch (error) {
        throw new Error(`PUAX_OUTCOME_LOG_CORRUPT: ${file} 第 ${index + 1} 行无法解析`, { cause: error });
      }
    });
  }
}

export const outcomeSettlementStore = new OutcomeSettlementStore();
