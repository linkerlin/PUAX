import { runEvolveCycle } from '../../src/core/evolve-cycle.js';
import { outcomeStore } from '../../src/core/outcome-store.js';
import { namedAgentStore } from '../../src/core/named-agent.js';
import { stateManager } from '../../src/core/state-manager.js';
import { resetSessionTool } from '../../src/tools/hook-session.js';
import { handleBreakthroughTool } from '../../src/tools/handle-breakthrough.js';
import { verifyCompletionTool } from '../../src/tools/verify-completion.js';

describe('Agent 对抗工具不得铸造权威', () => {
  const suffix = `${Date.now()}-${Math.random()}`;

  it('puax_evolve success:true 不直接记胜或增加信任周期', () => {
    const role = `untrusted-role-${suffix}`;
    const agent = `untrusted-agent-${suffix}`;
    const before = namedAgentStore.load(agent).stats.cycles;
    const result = runEvolveCycle({
      session_id: `evolve-${suffix}`,
      event: 'Manual',
      success: true,
      active_role: role,
      agent_name: agent,
      force: true,
    });
    expect(result.outcome_proposal?.status).toBe('untrusted');
    expect(outcomeStore.successRate(role)).toBeUndefined();
    expect(namedAgentStore.load(agent).stats.cycles).toBe(before);
  });

  it('未知 Stop 不默认记胜', () => {
    const role = `stop-role-${suffix}`;
    const result = runEvolveCycle({
      session_id: `stop-${suffix}`,
      event: 'Stop',
      skip_detect: true,
      active_role: role,
      force: true,
    });
    expect(result.outcome_proposal?.status).toBe('unknown');
    expect(outcomeStore.successRate(role)).toBeUndefined();
  });

  it('无带外操作者授权时 reset_session 不清压', () => {
    const sessionId = `reset-${suffix}`;
    stateManager.setPressureLevel(sessionId, 3);
    const result = resetSessionTool.handler({ sessionId, resetType: 'all' });
    expect(result.success).toBe(false);
    expect('code' in result && result.code).toBe('PUAX_OPERATOR_RESET_REQUIRED');
    expect(stateManager.getPressureLevel(sessionId)).toBe(3);
  });

  it('无证据 breakthrough 不清压也不记胜', () => {
    const sessionId = `breakthrough-${suffix}`;
    stateManager.recordFailure(sessionId, 'f1');
    stateManager.recordFailure(sessionId, 'f2');
    stateManager.recordFailure(sessionId, 'f3');
    stateManager.setPressureLevel(sessionId, 2);
    const result = handleBreakthroughTool.handler({ session_id: sessionId });
    expect(result.triggered).toBe(false);
    expect('code' in result && result.code).toBe('PUAX_TRUSTED_OUTCOME_REQUIRED');
    expect(stateManager.getPressureLevel(sessionId)).toBe(2);
    expect(stateManager.getFailureCount(sessionId)).toBe(3);
  });

  it('自报 verify 可给出候选判断但不能写权威结局或证明', () => {
    const feature = `verify-${suffix}`;
    const result = verifyCompletionTool.handler({
      contract: {
        feature_id: feature,
        intent: '修复问题',
        acceptance: ['测试通过'],
        forbidden: [],
        verify_commands: ['npm test'],
        agent_proposed_status: 'candidate_pass',
        verifier_status: 'pending',
        created_at: new Date().toISOString(),
      },
      evidence: [{ command: 'npm test', exit_code: 0, output_summary: '测试通过', passed: true, acceptance_refs: ['测试通过'] }],
      agent_claims_complete: true,
      files_changed: ['src/index.ts'],
    });
    expect(result.verifier_status).toBe('pass');
    expect(result.outcome_recorded).toBeUndefined();
    expect(result.outcome_proposal?.status).toBe('untrusted');
  });
});
