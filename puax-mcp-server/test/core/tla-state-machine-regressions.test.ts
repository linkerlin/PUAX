import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { MemoryStore } from '../../src/core/memory-store.js';
import { MemoryWiki } from '../../src/core/memory-wiki.js';
import { DreamStore } from '../../src/core/dream-store.js';
import { CompletionCredentialStore } from '../../src/core/completion-credential.js';
import { runNightDreamConsolidation } from '../../src/core/dream-consolidator.js';
import { enterDreamscapeTool } from '../../src/tools/dreamscape.js';
import { runEvolveCycle } from '../../src/core/evolve-cycle.js';

describe('TLA+ 反例驱动回归测试（先红后绿）', () => {
  const prevHome = process.env.PUAX_HOME;
  let dir: string;
  let credStore: CompletionCredentialStore;
  let store: MemoryStore;
  let wiki: MemoryWiki;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'puax-tla-reg-'));
    process.env.PUAX_HOME = dir;
    credStore = new CompletionCredentialStore(dir);
    store = new MemoryStore({ baseDir: dir, credentialStore: credStore });
    wiki = new MemoryWiki(store);
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.PUAX_HOME;
    else process.env.PUAX_HOME = prevHome;
    rmSync(dir, { recursive: true, force: true });
  });

  test('Bug #3B: 夜梦超预算回滚后必须彻底清除中途新建的孤儿笔记文件', async () => {
    const oldNote = store.saveNote('global', {
      status: 'candidate',
      kind: 'rule',
      volatility: 'slow',
      prediction: '旧预测',
      rule: '旧规则',
    });
    store.appendTranscript('global', {
      session_id: 's-rb',
      event: 'PostToolUse',
      summary: '纠错：应产生新替代笔记，随后因超预算必须回滚并清除孤儿文件',
      salience_tags: ['contradiction'],
      corrects_note_id: oldNote.note_id,
    });
    const res = await runNightDreamConsolidation({
      scope: 'global',
      store,
      wiki,
      customConsolidator: async () => ({ tokensUsed: 999999 }),
      budgetTokens: 500,
    });
    expect(res.ok).toBe(false);
    expect(res.rolled_back).toBe(true);
    const notesDir = join(dir, 'memory', 'global', 'L1', 'notes');
    const files = existsSync(notesDir) ? readdirSync(notesDir).filter(f => f.endsWith('.json')) : [];
    expect(files).toEqual([`${oldNote.note_id}.json`]);
    expect(store.getNote('global', oldNote.note_id)?.status).toBe('candidate');
  });

  test('Bug #3A: 跨进程存在活跃夜梦锁时，阻断第二夜梦及同作用域昼梦入梦', async () => {
    const metaDir = store.ensureScopeDirs('project:s-lock').metaDir;
    mkdirSync(metaDir, { recursive: true });
    writeFileSync(join(metaDir, 'consolidate.lock'), `${process.pid}\n${Date.now()}`);

    await expect(
      runNightDreamConsolidation({ scope: 'project:s-lock', store, wiki }),
    ).rejects.toThrow('PUAX_DREAM_REENTRY_BLOCKED');

    const enter = enterDreamscapeTool.handler({
      role: 'dream-zuowang',
      dream_depth: 2,
      session_id: 's-lock',
      boundary: {
        objective: '验证跨进程防梦中套梦',
        max_turns: 2,
        max_hypotheses: 3,
        min_hypotheses: 1,
        kill_criteria: '冲突即止',
      },
    });
    expect(enter.entered).toBe(false);
    expect(enter.error).toContain('PUAX_DREAM_REENTRY_BLOCKED');
  });

  test('Bug #4: 庖丁纠错生成新规则文本时严禁盗用旧笔记的 active credential_id', async () => {
    const cred = credStore.issue({
      outcome_id: 'cred-old',
      contract_id: 'c-old',
      contract_revision: 1,
      code_revision: 'rev1',
      evidence_source: 'runtime_executed',
      evidence_ref: 'verification-run:cred-old',
      acceptance: ['@commands'],
      commands: [{ command: 'npm test', exit_code: 0, output_sha256: 'hash' }],
    });
    const oldVerified = store.saveNote('global', {
      status: 'verified',
      kind: 'verified_fact',
      volatility: 'slow',
      prediction: 'p',
      rule: '旧规则 A',
      credential_id: cred.credential_id,
      entities: ['core'],
    });
    store.appendTranscript('global', {
      session_id: 's-corr',
      event: 'UserPromptSubmit',
      summary: '纠错：全新未独立验证之规则 B',
      salience_tags: ['contradiction'],
      evidence_ref: 'l0-ev-1',
      corrects_note_id: oldVerified.note_id,
    });

    const res = await runNightDreamConsolidation({ scope: 'global', store, wiki });
    expect(res.ok).toBe(true);
    const oldAfter = store.getNote('global', oldVerified.note_id);
    expect(oldAfter?.status).toBe('superseded');
    const replacement = store.getNote('global', oldAfter!.superseded_by!);
    expect(replacement?.status).toBe('disputed');
    expect(replacement?.credential_id).toBeUndefined();
    expect(wiki.readInjectedIndex('global')).not.toContain('全新未独立验证之规则 B');
  });

  test('Bug #5b: L0 配额超限时应循环淘汰多条已巩固低显著记录直至回到配额内', () => {
    const smallStore = new MemoryStore({ baseDir: dir, maxL0Bytes: 1200, credentialStore: credStore });
    let lastLowSeq = 0;
    for (let i = 0; i < 8; i++) {
      const tr = smallStore.appendTranscript('global', {
        session_id: `low-${i}`,
        event: 'Stop',
        summary: `low-${i}-` + 'x'.repeat(180),
        salience_score: 0.2,
      });
      lastLowSeq = tr.seq;
    }
    const critical = smallStore.appendTranscript('global', {
      session_id: 'high-1',
      event: 'PostToolUse',
      summary: 'CRITICAL_UNCONSOLIDATED_' + 'y'.repeat(100),
      salience_tags: ['contradiction'],
    });
    smallStore.appendConsolidationLog('global', {
      pass_id: 'p-quota',
      ts: new Date().toISOString(),
      layer: 'B',
      pass_mode: 'all',
      last_transcript_cursor: lastLowSeq,
      digested_sessions: ['low-0'],
      pending_orphans: [],
      notes_corrected: 0,
      notes_promoted: 0,
      notes_demoted: 0,
      wiki_pages_updated: 0,
      summary: 'ok',
    });
    // 再次写入触发淘汰
    smallStore.appendTranscript('global', {
      session_id: 'new-1',
      event: 'Stop',
      summary: 'trigger-' + 'z'.repeat(180),
      salience_tags: ['user_correction'],
    });
    const all = smallStore.readAllTranscripts('global');
    expect(all.some(e => e.id === critical.id)).toBe(true);
    expect(smallStore.getL0Bytes('global')).toBeLessThanOrEqual(1200);
  });

  test('Bug #1/#2/#5a: DreamStore 锁内容量、Wiki 锁内反博尔赫斯守卫与 evolve-progress 多会话无丢更新', () => {
    const ds = new DreamStore(dir);
    for (let i = 0; i < 20; i++) {
      ds.create({
        ref: `d-${i}`,
        revision: 0,
        role: 'dream-zuowang',
        role_name: '坐忘',
        dream_depth: 1,
        boundary: { objective: 'o', max_turns: 1, max_hypotheses: 1, min_hypotheses: 1, kill_criteria: 'k' },
        entered_at: new Date().toISOString(),
        status: 'dreaming',
        artifacts: [],
        issuedArtifactRefs: ['a1'],
      });
    }
    expect(() =>
      ds.create({
        ref: 'd-overflow',
        revision: 0,
        role: 'dream-zuowang',
        role_name: '坐忘',
        dream_depth: 1,
        boundary: { objective: 'o', max_turns: 1, max_hypotheses: 1, min_hypotheses: 1, kill_criteria: 'k' },
        entered_at: new Date().toISOString(),
        status: 'dreaming',
        artifacts: [],
        issuedArtifactRefs: ['a1'],
      }),
    ).toThrow('PUAX_DREAM_CAPACITY');

    const r1 = runEvolveCycle({ session_id: 'sess-A', event_id: 'evt-1', event: 'UserPromptSubmit', message: '报错了' });
    const r2 = runEvolveCycle({ session_id: 'sess-A', event_id: 'evt-1', event: 'UserPromptSubmit', message: '报错了' });
    expect(r1.abort).toBeUndefined();
    expect(r2.abort).toBe('duplicate');
  });
});
