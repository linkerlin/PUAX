import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { OutcomeSettlementStore } from '../../src/core/outcome-settlement.js';
import { OutcomeStore } from '../../src/core/outcome-store.js';
import { NamedAgentStore } from '../../src/core/named-agent.js';
import { ProofStore } from '../../src/core/proof-store.js';
import { EvolutionEngine } from '../../src/core/evolution-engine.js';

describe('可信结局唯一结算', () => {
  let dir: string;
  let ledger: OutcomeSettlementStore;
  let outcomes: OutcomeStore;
  let agents: NamedAgentStore;
  let proofs: ProofStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'puax-outcome-ledger-'));
    outcomes = new OutcomeStore(dir);
    agents = new NamedAgentStore(dir);
    proofs = new ProofStore(dir);
    ledger = new OutcomeSettlementStore(dir, { outcomes, agents, proofs });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function input(overrides: Record<string, unknown> = {}) {
    return {
      outcomeId: 'outcome-1',
      contractId: 'contract-1',
      sessionId: 'session-1',
      roleId: 'military-warrior',
      agentName: 'main',
      success: true,
      evidenceSource: 'runtime_executed' as const,
      evidenceRef: 'run-1',
      taskDigest: '修复并验证测试',
      passed: 3,
      total: 3,
      keyCommand: 'npm test',
      ...overrides,
    };
  }

  it('拒绝 Agent 自报铸造权威', () => {
    const result = ledger.settle(input({ evidenceSource: 'agent_supplied' }));
    expect(result.status).toBe('rejected');
    expect(outcomes.successRate('military-warrior')).toBeUndefined();
    expect(agents.load('main').stats.cycles).toBe(0);
    expect(proofs.readRecent()).toEqual([]);
  });

  it('可信结局只结算一次，重复提交用于修复投影而不重复计数', () => {
    const first = ledger.settle(input());
    const second = ledger.settle(input());
    expect(first.status).toBe('settled');
    expect(second.status).toBe('settled');
    expect(second.status === 'settled' && second.duplicate).toBe(true);
    expect(outcomes.load().roles['military-warrior'].wins).toBe(1);
    expect(agents.load('main').stats.wins).toBe(1);
    expect(proofs.readRecent()).toHaveLength(1);
    expect(new EvolutionEngine(dir).load().stats.total_sessions).toBe(1);
  });

  it('日志已提交但投影丢失时，重复结算可修复且不重复', () => {
    ledger.settle(input());
    rmSync(join(dir, 'outcome-weights.json'), { force: true });
    const healed = ledger.settle(input());
    expect(healed.status).toBe('settled');
    expect(outcomes.load().roles['military-warrior'].wins).toBe(1);
    expect(agents.load('main').stats.wins).toBe(1);
    expect(proofs.readRecent()).toHaveLength(1);
  });

  it('相同 outcome_id 的冲突载荷被拒绝', () => {
    ledger.settle(input());
    const conflict = ledger.settle(input({ roleId: 'shaman-musk' }));
    expect(conflict.status).toBe('rejected');
    expect(conflict.status === 'rejected' && conflict.code).toBe('PUAX_OUTCOME_CONFLICT');
    expect(outcomes.successRate('shaman-musk')).toBeUndefined();
  });

  it('可信连败记录也不能绕过归属要求', () => {
    const result = ledger.settle(input({ success: false, roleId: '' }));
    expect(result.status).toBe('rejected');
    expect(outcomes.load().roles).toEqual({});
  });
});
