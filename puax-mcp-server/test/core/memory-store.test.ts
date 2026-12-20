import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { MemoryStore, redactSensitiveText } from '../../src/core/memory-store.js';
import { CompletionCredentialStore } from '../../src/core/completion-credential.js';
import { StateConflictError } from '../../src/utils/file-lock.js';

describe('MemoryStore (L0/L1/两段式验真/配额/脱敏/迁移)', () => {
  let dir: string;
  let credStore: CompletionCredentialStore;
  let store: MemoryStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'puax-mem-store-'));
    credStore = new CompletionCredentialStore(dir);
    store = new MemoryStore({ baseDir: dir, credentialStore: credStore });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('L0 默认脱敏密钥与 Bearer token', () => {
    const clean = redactSensitiveText('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456 password=mysecretpass sk-abcdefghijklmnop1234');
    expect(clean).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(clean).not.toContain('mysecretpass');
    expect(clean).not.toContain('abcdefghijklmnop1234');
    expect(clean).toContain('[REDACTED]');

    const tr = store.appendTranscript('project:demo', {
      session_id: 's1',
      event: 'PostToolUse',
      summary: 'failed with token=supersecretvalue1234',
      salience_tags: ['consecutive_failure'],
    });
    expect(tr.summary).not.toContain('supersecretvalue1234');
    expect(tr.salience_score).toBe(0.7);
  });

  test('L0 超配额时仅淘汰已巩固低显著性记录，保留未巩固高显著性记录', () => {
    const smallStore = new MemoryStore({ baseDir: dir, maxL0Bytes: 350, credentialStore: credStore });
    const t1 = smallStore.appendTranscript('global', {
      session_id: 's1',
      event: 'Stop',
      summary: 'low salience noise A ' + 'x'.repeat(120),
      salience_score: 0.2,
    });
    const t2 = smallStore.appendTranscript('global', {
      session_id: 's1',
      event: 'PostToolUse',
      summary: 'critical correction B ' + 'y'.repeat(120),
      salience_tags: ['contradiction'],
    });
    // 标记 t1 已被巩固
    smallStore.appendConsolidationLog('global', {
      pass_id: 'p1',
      ts: new Date().toISOString(),
      layer: 'B',
      pass_mode: 'all',
      last_transcript_cursor: t1.seq,
      digested_sessions: ['s1'],
      pending_orphans: [],
      notes_corrected: 0,
      notes_promoted: 0,
      notes_demoted: 0,
      wiki_pages_updated: 0,
      summary: 'done',
    });
    // 触发配额淘汰
    smallStore.appendTranscript('global', {
      session_id: 's2',
      event: 'Stop',
      summary: 'new entry C ' + 'z'.repeat(120),
      salience_tags: ['user_correction'],
    });
    const all = smallStore.readAllTranscripts('global');
    expect(all.some(e => e.id === t1.id)).toBe(false);
    expect(all.some(e => e.id === t2.id)).toBe(true);
  });

  test('L1 拒写 volatility=ephemeral 瞬时状态', () => {
    expect(() =>
      store.saveNote('global', {
        kind: 'verified_fact',
        volatility: 'ephemeral',
        prediction: '当前行号',
        rule: 'line 42',
      }),
    ).toThrow('PUAX_MEMORY_EPHEMERAL_REJECTED');
  });

  test('L1 乐观锁 CAS 拒绝过期 revision 覆盖', () => {
    const n1 = store.saveNote('global', {
      kind: 'rule',
      volatility: 'slow',
      prediction: '并发写防丢',
      rule: '初始规则',
    });
    store.saveNote('global', { ...n1, rule: '更新后规则' }, n1.revision);
    expect(() => store.saveNote('global', { ...n1, rule: '陈旧写入' }, n1.revision)).toThrow(StateConflictError);
  });

  test('两段式验真：agent_supplied 止步 agent_checked 且拒升 verified；active 凭证可升格 verified', () => {
    const cand = store.saveNote('project:p1', {
      kind: 'rule',
      volatility: 'slow',
      prediction: '避免死锁',
      rule: '先获取 L0 锁再获取 L1 锁',
      artifact_ref: 'artifact-abc',
      dream_context_ref: 'dream-1',
      entities: ['locking'],
    });
    const checked = store.markAgentChecked('project:p1', 'artifact-abc', 'verifier_status=pass');
    expect(checked?.status).toBe('agent_checked');

    expect(() =>
      store.settleFromTrustedVerification({
        scope: 'project:p1',
        artifactRef: 'artifact-abc',
        rule: cand.rule,
        evidenceSource: 'agent_supplied',
        evidenceRef: 'fake',
        success: true,
      }),
    ).toThrow('PUAX_UNTRUSTED_MEMORY_PROMOTION');

    const cred = credStore.issue({
      outcome_id: 'out-1',
      contract_id: 'c1',
      contract_revision: 1,
      code_revision: 'rev-a',
      evidence_source: 'runtime_executed',
      evidence_ref: 'verification-run:out-1',
      acceptance: ['@commands'],
      commands: [{ command: 'npm test', exit_code: 0, output_sha256: 'abc' }],
    });
    const verified = store.settleFromTrustedVerification({
      scope: 'project:p1',
      artifactRef: 'artifact-abc',
      rule: cand.rule,
      evidenceSource: 'runtime_executed',
      evidenceRef: 'verification-run:out-1',
      credentialId: cred.credential_id,
      contractRevision: 1,
      codeRevision: 'rev-a',
      success: true,
      entities: ['locking'],
    });
    expect(verified.status).toBe('verified');
    expect(store.isCredentialActive(verified, { contract_revision: 1, code_revision: 'rev-a' })).toBe(true);

    // 代码 revision 变更后自动降级 stale
    const demoted = store.syncCredentialFreshness('project:p1', { contract_revision: 1, code_revision: 'rev-b' });
    expect(demoted).toContain(verified.note_id);
    expect(store.getNote('project:p1', verified.note_id)?.status).toBe('stale');
  });

  test('旧版 evolution.json 只读迁移为 candidate，绝不伪造为 verified', () => {
    writeFileSync(
      join(dir, 'evolution.json'),
      JSON.stringify({
        project_memory: { demo: ['规则一'] },
        anti_patterns: [{ pattern: '打补丁', lesson: '先查根因', date: '2026-12-01' }],
      }),
    );
    const res1 = store.importLegacyMemory('global', dir);
    expect(res1.imported).toBe(2);
    const res2 = store.importLegacyMemory('global', dir);
    expect(res2.imported).toBe(0);
    expect(res2.skipped).toBe(2);
    for (const note of store.listNotes('global')) {
      expect(note.status).toBe('candidate');
    }
  });
});
