import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { TaskContractStore } from '../../src/core/contract-store.js';
import { OutcomeSettlementStore } from '../../src/core/outcome-settlement.js';
import { OutcomeStore } from '../../src/core/outcome-store.js';
import { NamedAgentStore } from '../../src/core/named-agent.js';
import { ProofStore } from '../../src/core/proof-store.js';
import { runTrustedVerification } from '../../src/core/trusted-verifier.js';
import { CompletionCredentialStore } from '../../src/core/completion-credential.js';

describe('受信执行器与持久合同', () => {
  let dir: string;
  let contracts: TaskContractStore;
  let outcomes: OutcomeStore;
  let agents: NamedAgentStore;
  let proofs: ProofStore;
  let settlements: OutcomeSettlementStore;
  let credentials: CompletionCredentialStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'puax-trusted-verifier-'));
    contracts = new TaskContractStore(dir);
    outcomes = new OutcomeStore(dir);
    agents = new NamedAgentStore(dir);
    proofs = new ProofStore(dir);
    settlements = new OutcomeSettlementStore(dir, { outcomes, agents, proofs });
    credentials = new CompletionCredentialStore(dir);
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function define(acceptance = ['@commands'], origin: 'operator' | 'agent' = 'operator') {
    return contracts.define({
      feature_id: `contract-${origin}`,
      intent: '真实执行验证命令',
      acceptance,
      verify_commands: [`"${process.execPath}" -e "console.log('verification ok')"`],
    }, origin);
  }

  function input(contractId = 'contract-operator') {
    return {
      contractId,
      sessionId: 'session-trusted',
      roleId: 'military-warrior',
      agentName: 'main',
      cwd: dir,
    };
  }

  it('拒绝执行 Agent 候选合同', () => {
    define(['@commands'], 'agent');
    expect(() => runTrustedVerification(input('contract-agent'), { contracts, settlements, credentials }))
      .toThrow('PUAX_OPERATOR_CONTRACT_REQUIRED');
    expect(outcomes.load().roles).toEqual({});
  });

  it('真实运行 @commands 合同并产生一次可信投影', () => {
    define();
    const result = runTrustedVerification(input(), { contracts, settlements, credentials });
    expect(result.verification.verifier_status).toBe('pass');
    expect(result.scope).toBe('commands_only');
    expect(result.settlement.status).toBe('settled');
    expect(outcomes.load().roles['military-warrior'].wins).toBe(1);
    expect(agents.load('main').stats.wins).toBe(1);
    expect(proofs.readRecent()[0].source).toBe('runtime_executed');
    expect(result.credential?.status).toBe('active');
    const credentialId = result.credential!.credential_id;
    expect(credentials.verify(credentialId, { contract_revision: 1, code_revision: result.code_revision }).valid).toBe(true);
    expect(credentials.verify(credentialId, { contract_revision: 1, code_revision: 'changed-code' }).valid).toBe(false);
    credentials.revoke(credentialId, '测试撤销');
    expect(credentials.verify(credentialId, { contract_revision: 1, code_revision: result.code_revision }).valid).toBe(false);
  });

  it('语义验收未 attest 时失败，操作者明确 attest 后才通过', () => {
    define(['user visible outcome']);
    const failed = runTrustedVerification(input(), { contracts, settlements, credentials });
    expect(failed.verification.verifier_status).toBe('fail');
    expect(outcomes.load().roles['military-warrior'].losses).toBe(1);

    const passed = runTrustedVerification({ ...input(), attestedAcceptance: ['user visible outcome'] }, { contracts, settlements, credentials });
    expect(passed.verification.verifier_status).toBe('pass');
    expect(passed.scope).toBe('commands_and_operator_attestation');
    expect(outcomes.load().roles['military-warrior'].wins).toBe(1);
  });
});
