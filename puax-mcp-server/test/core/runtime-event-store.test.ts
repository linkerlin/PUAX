import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createCanonicalEvent } from '../../src/core/canonical-event.js';
import { RuntimeEventStore } from '../../src/core/runtime-event-store.js';
import { StateManager } from '../../src/core/state-manager.js';
import { createStateBackup, planStateRestore, restoreStateBackup } from '../../src/core/state-migration.js';

describe('运行时事件日志与显式快照恢复', () => {
  it('事件追加幂等，恢复快照时 revision 继续递增', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puax-runtime-events-'));
    const store = new RuntimeEventStore(dir);
    const manager = new StateManager(dir);
    const event = createCanonicalEvent({ eventId: 'event-1', eventType: 'UserPromptSubmit', sessionId: 'session-1', source: 'test' });
    const state = manager.getSessionState('session-1');
    const record = {
      event,
      result: { cycle_id: 'cycle-1', action: 'inject', happened: true, signals: ['user_frustration'], selected_role: 'military-warrior' },
      session_revision: state.revision,
    };
    store.record(record);
    store.record(record);
    expect(store.readRecent()).toHaveLength(1);
    store.snapshot(state);
    manager.updateSessionState('session-1', { pressureLevel: 4 });
    const snapshot = store.latestSnapshot('session-1')!;
    const restored = manager.restoreSessionState(snapshot);
    expect(restored.pressureLevel).toBe(0);
    expect(restored.revision).toBeGreaterThan(snapshot.revision);
    rmSync(dir, { recursive: true, force: true });
  });

  it('状态恢复前可预览差异并自动生成回滚备份', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puax-state-migration-'));
    const manager = new StateManager(dir);
    manager.setPressureLevel('session-1', 2);
    const backup = createStateBackup(dir);
    manager.setPressureLevel('session-1', 4);
    const plan = planStateRestore(backup.id, dir);
    expect(plan[0].current_sha256).not.toBe(plan[0].sha256);
    const restored = restoreStateBackup(backup.id, dir);
    expect(restored.restored).toBeGreaterThan(0);
    expect(restored.rollbackId).not.toBe(backup.id);
    expect(manager.getSessionState('session-1').pressureLevel).toBe(2);
    rmSync(dir, { recursive: true, force: true });
  });

  it('损坏事件日志显式报错而非静默跳过', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puax-events-corrupt-'));
    const file = join(dir, 'events.jsonl');
    writeFileSync(file, '{broken\n', 'utf-8');
    expect(() => new RuntimeEventStore(dir).readRecent()).toThrow('PUAX_EVENT_LOG_CORRUPT');
    rmSync(dir, { recursive: true, force: true });
  });
});
