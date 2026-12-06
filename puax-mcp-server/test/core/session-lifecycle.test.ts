import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { runEvolveCycle } from '../../src/core/evolve-cycle.js';
import { StateManager, stateManager } from '../../src/core/state-manager.js';
import { PressureSystem } from '../../src/core/pressure-system.js';
import { StateConflictError } from '../../src/utils/file-lock.js';

describe('会话生命周期与 revision', () => {
  it('Stop 幂等，迟到工具事件不复活，新用户事件显式恢复', () => {
    const sessionId = `lifecycle-${Date.now()}`;
    const stopped = runEvolveCycle({ session_id: sessionId, event: 'Stop', skip_detect: true, force: true });
    expect(stopped.outcome_proposal?.status).toBe('unknown');
    expect(stateManager.getSessionState(sessionId).lifecycle).toBe('stopped');
    const revision = stateManager.getSessionState(sessionId).revision;

    runEvolveCycle({ session_id: sessionId, event: 'Stop', skip_detect: true, force: true });
    expect(stateManager.getSessionState(sessionId).revision).toBe(revision);

    const late = runEvolveCycle({
      session_id: sessionId,
      event: 'PostToolUse',
      error_message: 'late failure',
      force: true,
    });
    expect(late.abort).toBe('session_stopped');
    expect(stateManager.getSessionState(sessionId).failureCount).toBe(0);

    const resumed = runEvolveCycle({
      session_id: sessionId,
      event: 'UserPromptSubmit',
      detected_triggers: ['user_frustration'],
      skip_detect: true,
      force: true,
    });
    expect(resumed.happened).toBe(true);
    expect(stateManager.getSessionState(sessionId).lifecycle).toBe('active');
  });

  it('相同 event_id 重放无副作用', () => {
    const sessionId = `event-id-${Date.now()}`;
    const input = {
      session_id: sessionId,
      event_id: `event-${Date.now()}`,
      event: 'UserPromptSubmit' as const,
      detected_triggers: ['user_frustration'],
      skip_detect: true,
      force: true,
    };
    const first = runEvolveCycle(input);
    expect(first.happened).toBe(true);
    const revision = stateManager.getSessionState(sessionId).revision;
    const second = runEvolveCycle(input);
    expect(second.abort).toBe('duplicate');
    expect(second.happened).toBe(false);
    expect(stateManager.getSessionState(sessionId).revision).toBe(revision);
  });

  it('过期 revision 写回被拒绝，不覆盖其他进程更新', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puax-revision-'));
    const first = new StateManager(dir);
    const second = new StateManager(dir);
    const stale = first.getSessionState('shared');
    second.updateSessionState('shared', { pressureLevel: 2 });
    stale.failureCount = 9;
    expect(() => first.saveSessionState(stale)).toThrow(StateConflictError);
    const latest = new StateManager(dir).getSessionState('shared');
    expect(latest.pressureLevel).toBe(2);
    expect(latest.failureCount).toBe(0);
    rmSync(dir, { recursive: true, force: true });
  });

  it('超时衰减清压但不产生可信结局', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puax-decay-'));
    const manager = new StateManager(dir);
    const pressure = new PressureSystem({ resetAfterMinutes: 30 }, manager);
    manager.recordFailure('decay', 'old');
    manager.setPressureLevel('decay', 2);
    manager.updateSessionState('decay', { lastFailureAt: Date.now() - 31 * 60000 });
    expect(pressure.applyTimeoutDecay('decay')).toBe(true);
    expect(manager.getFailureCount('decay')).toBe(0);
    expect(manager.getPressureLevel('decay')).toBe(0);
    rmSync(dir, { recursive: true, force: true });
  });
});
