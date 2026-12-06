import { evaluatePolicyCandidate } from '../../src/core/policy-gate.js';
import { initialCouncilState, reduceCouncil, type CouncilState } from '../../src/core/verified-council.js';

describe('受控策略晋级', () => {
  const base = {
    formalPassed: true,
    counterexamplesPassed: true,
    amb: { realRuns: 12, delta: 0.2, significant: true },
    uxPassed: true,
    performancePassed: true,
    governanceViolations: [] as string[],
  };

  it('效果再高也不能抵消治理失败', () => {
    expect(evaluatePolicyCandidate({ ...base, formalPassed: false }).decision).toBe('reject');
    expect(evaluatePolicyCandidate({ ...base, governanceViolations: ['自证增信'] }).decision).toBe('reject');
  });

  it('模拟或无显著效果只能留实验池，UX 与性能也是晋级门', () => {
    expect(evaluatePolicyCandidate({ ...base, amb: { realRuns: 0, delta: 0.9, significant: true } }).decision).toBe('experimental');
    expect(evaluatePolicyCandidate({ ...base, uxPassed: false }).decision).toBe('experimental');
    expect(evaluatePolicyCandidate(base).decision).toBe('promote');
  });
});

describe('多 Agent 可验证假设状态机', () => {
  it('投票不改变事实状态，只有可信证据能验证 HYPOTHESIS', () => {
    let state: CouncilState = initialCouncilState();
    state = reduceCouncil(state, { type: 'propose', id: 'h1', kind: 'HYPOTHESIS', content: '缓存可解决' });
    state = reduceCouncil(state, { type: 'vote', id: 'h1', weight: 10 });
    expect(state.hypotheses.h1.status).toBe('proposed');
    expect(state.hypotheses.h1.priority).toBe(10);
    state = reduceCouncil(state, { type: 'attest', id: 'h1', source: 'agent_supplied', evidenceRef: 'self' });
    expect(state.hypotheses.h1.status).toBe('proposed');
    state = reduceCouncil(state, { type: 'attest', id: 'h1', source: 'runtime_executed', evidenceRef: 'run-1' });
    expect(state.hypotheses.h1.status).toBe('verified');
    expect(state.hypotheses.h1.evidence_ref).toBe('run-1');
  });

  it('INSIGHT 不进入事实层，作废假设不能被证明复活', () => {
    let state = initialCouncilState();
    state = reduceCouncil(state, { type: 'propose', id: 'i1', kind: 'INSIGHT', content: '隐喻' });
    state = reduceCouncil(state, { type: 'attest', id: 'i1', source: 'trusted_attestation', evidenceRef: 'proof' });
    expect(state.hypotheses.i1.status).toBe('proposed');
    state = reduceCouncil(state, { type: 'discard', id: 'i1' });
    state = reduceCouncil(state, { type: 'attest', id: 'i1', source: 'trusted_attestation', evidenceRef: 'proof' });
    expect(state.hypotheses.i1.status).toBe('discarded');
  });
});
