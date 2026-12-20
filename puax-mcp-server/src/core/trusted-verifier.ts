import { randomUUID } from 'crypto';
import { spawnSync } from 'child_process';
import { resolve } from 'path';
import { TaskContractStore, taskContractStore as defaultContractStore } from './contract-store.js';
import { OutcomeSettlementStore, outcomeSettlementStore as defaultSettlementStore } from './outcome-settlement.js';
import { verifyCompletion } from './governance.js';
import { stateManager } from './state-manager.js';
import { pressureSystem } from './pressure-system.js';
import { CompletionCredentialStore, completionCredentialStore as defaultCredentialStore, hashCommandOutput } from './completion-credential.js';
import { MemoryStore, memoryStore as defaultMemoryStore } from './memory-store.js';

export interface TrustedVerificationInput {
  contractId: string;
  contractRevision?: number;
  sessionId: string;
  roleId?: string;
  agentName?: string;
  cwd: string;
  attestedAcceptance?: string[];
  timeoutMs?: number;
  artifactRefs?: string[];
  memoryScope?: string;
}

function outputSummary(stdout: string, stderr: string): string {
  return `${stdout}\n${stderr}`.trim().slice(-2000) || '(no output)';
}

function codeRevision(cwd: string): string {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf-8' });
  if (head.status !== 0) return 'unknown';
  const status = spawnSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf-8' });
  return `${head.stdout.trim()}${status.status === 0 && !status.stdout.trim() ? '' : '-dirty'}`;
}

export function runTrustedVerification(
  input: TrustedVerificationInput,
  dependencies: { contracts?: TaskContractStore; settlements?: OutcomeSettlementStore; credentials?: CompletionCredentialStore; memory?: MemoryStore } = {},
) {
  const contracts = dependencies.contracts || defaultContractStore;
  const settlements = dependencies.settlements || defaultSettlementStore;
  const credentials = dependencies.credentials || defaultCredentialStore;
  const memory = dependencies.memory || defaultMemoryStore;
  if (!input.sessionId.trim()) throw new Error('PUAX_OUTCOME_ATTRIBUTION_REQUIRED: sessionId 为必填');
  const roleId = input.roleId || stateManager.getSessionState(input.sessionId).activeRole;
  const agentName = input.agentName || 'main';
  if (!roleId) {
    throw new Error('PUAX_OUTCOME_ATTRIBUTION_REQUIRED: 未找到权威 activeRole，且未显式提供 roleId');
  }
  const stored = contracts.get(input.contractId, input.contractRevision);
  if (!stored) throw new Error(`PUAX_CONTRACT_NOT_FOUND: ${input.contractId}`);
  if (stored.origin !== 'operator') {
    throw new Error('PUAX_OPERATOR_CONTRACT_REQUIRED: 可信执行默认只接受操作者合同；Agent 合同仅作候选');
  }

  const cwd = resolve(input.cwd);
  const revision = codeRevision(cwd);
  const runId = randomUUID();
  const commandAcceptance = stored.contract.acceptance.includes('@commands') ? ['@commands'] : [];
  const attested = input.attestedAcceptance || [];
  const evidence = stored.contract.verify_commands.map(command => {
    const run = spawnSync(command, {
      cwd,
      shell: true,
      encoding: 'utf-8',
      timeout: input.timeoutMs || 120000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, PUAX_VERIFIER_RUN: runId },
    });
    const passed = run.status === 0 && !run.error;
    return {
      command,
      exit_code: run.status ?? 1,
      output_summary: outputSummary(run.stdout || '', run.stderr || run.error?.message || ''),
      passed,
      acceptance_refs: passed ? [...commandAcceptance, ...attested] : [],
    };
  });
  const verification = verifyCompletion({
    contract: stored.contract,
    evidence,
    agent_claims_complete: true,
  });
  const settlement = settlements.settle({
    outcomeId: runId,
    contractId: input.contractId,
    contractRevision: stored.revision,
    codeRevision: revision,
    sessionId: input.sessionId,
    roleId,
    agentName,
    success: verification.verifier_status === 'pass',
    evidenceSource: attested.length > 0 ? 'trusted_attestation' : 'runtime_executed',
    evidenceRef: `verification-run:${runId}`,
    occurredAt: new Date().toISOString(),
    taskDigest: stored.contract.intent.slice(0, 120),
    passed: evidence.filter(item => item.passed).length,
    total: evidence.length,
    keyCommand: evidence.find(item => item.passed)?.command.slice(0, 160),
    scar: verification.verifier_status === 'fail' ? verification.recommendation : undefined,
  });
  const credential = verification.verifier_status === 'pass' && settlement.status === 'settled'
    ? credentials.issue({
        outcome_id: runId,
        contract_id: input.contractId,
        contract_revision: stored.revision,
        code_revision: revision,
        evidence_source: attested.length > 0 ? 'trusted_attestation' : 'runtime_executed',
        evidence_ref: `verification-run:${runId}`,
        acceptance: verification.passed_acceptance,
        commands: evidence.map(item => ({
          command: item.command,
          exit_code: item.exit_code,
          output_sha256: hashCommandOutput(item.output_summary),
        })),
      })
    : undefined;
  if (verification.verifier_status === 'pass' && settlement.status === 'settled') {
    pressureSystem.handleSuccess(input.sessionId, true);
  }
  const settledMemoryNotes: string[] = [];
  if (settlement.status === 'settled' && input.artifactRefs?.length) {
    const scope = input.memoryScope || (input.sessionId ? `project:${input.sessionId}` : 'global');
    const evidenceSource = attested.length > 0 ? 'trusted_attestation' : 'runtime_executed';
    for (const ref of input.artifactRefs) {
      const note = memory.settleFromTrustedVerification({
        scope,
        artifactRef: ref,
        rule: stored.contract.intent,
        evidenceSource,
        evidenceRef: `verification-run:${runId}`,
        credentialId: credential?.credential_id,
        contractRevision: stored.revision,
        codeRevision: revision,
        success: verification.verifier_status === 'pass',
        trapWarning: verification.verifier_status === 'fail' ? verification.recommendation : undefined,
        entities: [roleId],
      });
      settledMemoryNotes.push(note.note_id);
    }
  }
  return {
    contract_id: input.contractId,
    contract_revision: stored.revision,
    code_revision: revision,
    run_id: runId,
    evidence,
    verification,
    settlement,
    credential,
    settled_memory_notes: settledMemoryNotes.length > 0 ? settledMemoryNotes : undefined,
    scope: attested.length > 0 ? 'commands_and_operator_attestation' : 'commands_only',
  };
}
