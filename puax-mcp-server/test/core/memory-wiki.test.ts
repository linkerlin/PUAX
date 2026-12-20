import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { MemoryStore } from '../../src/core/memory-store.js';
import { MemoryWiki, L3_MAX_BYTES, L3_MAX_LINES } from '../../src/core/memory-wiki.js';
import { CompletionCredentialStore } from '../../src/core/completion-credential.js';
import { StateConflictError } from '../../src/utils/file-lock.js';

describe('MemoryWiki (L2 单实体单页/反博尔赫斯/L3 双硬顶/协同检索)', () => {
  let dir: string;
  let credStore: CompletionCredentialStore;
  let store: MemoryStore;
  let wiki: MemoryWiki;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'puax-mem-wiki-'));
    credStore = new CompletionCredentialStore(dir);
    store = new MemoryStore({ baseDir: dir, credentialStore: credStore });
    wiki = new MemoryWiki(store);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function issueActiveCred(idSuffix: string) {
    return credStore.issue({
      outcome_id: `out-${idSuffix}`,
      contract_id: `c-${idSuffix}`,
      contract_revision: 1,
      code_revision: 'head-1',
      evidence_source: 'runtime_executed',
      evidence_ref: `verification-run:${idSuffix}`,
      acceptance: ['@commands'],
      commands: [{ command: 'npm test', exit_code: 0, output_sha256: 'hash' }],
    });
  }

  test('单实体单页与 CAS 并发冲突防护', () => {
    const p1 = wiki.upsertEntityPage('global', {
      entity: 'auth-contract',
      title: '鉴权契约',
      summary: '所有写操作必须携带有效会话凭证。',
      verbatim_quotes: ['401 Unauthorized when session token missing'],
      links: ['session-store'],
    });
    expect(p1.revision).toBe(1);
    const p2 = wiki.upsertEntityPage('global', { ...p1, summary: '更新后的鉴权契约' }, { expectedRevision: 1 });
    expect(p2.revision).toBe(2);
    expect(() => wiki.upsertEntityPage('global', { ...p1, summary: '过期写' }, { expectedRevision: 1 })).toThrow(StateConflictError);
  });

  test('两段式反博尔赫斯守卫：冷启动不误熔断，成熟期 >1.0 强制熔断新建', () => {
    // 冷启动（L0 仅少量字节）仍可顺利建页
    store.appendTranscript('global', { session_id: 's1', event: 'Stop', summary: 'tiny init' });
    wiki.upsertEntityPage('global', { entity: 'alpha', title: 'Alpha', summary: 'A'.repeat(600) });
    const cold = wiki.evaluateBorgesGuard('global');
    expect(cold.mode).toBe('cold_start');
    expect(cold.status).not.toBe('circuit_open');

    // 推入 >= 16KB L0（注意默认脱敏摘要截断 400 字符，故写入多条）与 >= 3 个已巩固会话进入成熟期
    let lastSeq = 0;
    for (let i = 1; i <= 50; i++) {
      const tr = store.appendTranscript('global', {
        session_id: `mat-${(i % 3) + 1}`,
        event: 'Stop',
        summary: 'm'.repeat(380),
      });
      lastSeq = tr.seq;
    }
    store.appendConsolidationLog('global', {
      pass_id: 'p-mature',
      ts: new Date().toISOString(),
      layer: 'B',
      pass_mode: 'all',
      last_transcript_cursor: lastSeq,
      digested_sessions: ['mat-1', 'mat-2', 'mat-3'],
      pending_orphans: [],
      notes_corrected: 0,
      notes_promoted: 0,
      notes_demoted: 0,
      wiki_pages_updated: 0,
      summary: 'ok',
    });
    // 写入远超 L0 的冗余页触发熔断
    for (let i = 0; i < 4; i++) {
      wiki.upsertEntityPage('global', { entity: `bloat-${i}`, title: `Bloat ${i}`, summary: 'B'.repeat(7000) }, { allowWhenCircuitOpen: true });
    }
    const mature = wiki.evaluateBorgesGuard('global');
    expect(mature.mode).toBe('mature');
    expect(mature.status).toBe('circuit_open');
    expect(() => wiki.upsertEntityPage('global', { entity: 'blocked-new', title: 'Blocked', summary: 'should fail' })).toThrow('PUAX_WIKI_CIRCUIT_OPEN');
  });

  test('L3 MEMORY_INDEX.md 严拒未验证假设/agent_checked，并严守 200 行 / 25 KB 双硬顶', () => {
    store.saveNote('global', {
      status: 'candidate',
      kind: 'rule',
      volatility: 'slow',
      prediction: 'p',
      rule: 'SECRET_UNVERIFIED_CANDIDATE',
    });
    store.saveNote('global', {
      status: 'agent_checked',
      kind: 'rule',
      volatility: 'slow',
      prediction: 'p',
      rule: 'SECRET_AGENT_CHECKED_ONLY',
    });
    const activeCred = issueActiveCred('ok');
    store.saveNote('global', {
      status: 'verified',
      kind: 'verified_fact',
      volatility: 'slow',
      prediction: 'p',
      rule: 'ALLOWED_VERIFIED_RULE',
      credential_id: activeCred.credential_id,
      entities: ['core'],
    });
    store.saveNote('global', {
      status: 'failure_trap',
      kind: 'trap',
      volatility: 'slow',
      prediction: 'p',
      rule: 'ALLOWED_FAILURE_TRAP',
      trap_warning: 'avoid blind retry',
      entities: ['core'],
    });

    const compiled = wiki.compileInjectedIndex('global');
    expect(compiled.markdown).toContain('ALLOWED_VERIFIED_RULE');
    expect(compiled.markdown).toContain('ALLOWED_FAILURE_TRAP');
    expect(compiled.markdown).not.toContain('SECRET_UNVERIFIED_CANDIDATE');
    expect(compiled.markdown).not.toContain('SECRET_AGENT_CHECKED_ONLY');
    expect(compiled.excluded_unverified_count).toBe(2);

    // 注入 260 条已验证规则验证 <= 200 行 / <= 25 KB 硬顶
    for (let i = 0; i < 260; i++) {
      store.saveNote('global', {
        status: 'verified',
        kind: 'verified_fact',
        volatility: 'slow',
        prediction: 'p',
        rule: `RULE_${i}_` + 'k'.repeat(90),
        credential_id: activeCred.credential_id,
        entities: ['scale'],
      });
    }
    const capped = wiki.compileInjectedIndex('global');
    expect(capped.lines).toBeLessThanOrEqual(L3_MAX_LINES);
    expect(capped.bytes).toBeLessThanOrEqual(L3_MAX_BYTES);
    expect(capped.truncated_count).toBeGreaterThan(0);

    // 投影档位验证
    const minimal = wiki.projectInjectedIndex('global', 'minimal');
    expect(minimal).toContain('ALLOWED_FAILURE_TRAP');
    expect(minimal).toContain('puax_search_memory');
  });

  test('Wiki + Notes + Transcript 协同检索命中并递增 access_count', () => {
    const cred = issueActiveCred('s');
    const note = store.saveNote('global', {
      status: 'verified',
      kind: 'rule',
      volatility: 'slow',
      prediction: 'SQLite 锁冲突',
      rule: 'sqlite busy_timeout 设 5000ms 并使用 WAL 模式',
      credential_id: cred.credential_id,
      entities: ['sqlite-lock'],
    });
    wiki.upsertEntityPage('global', {
      entity: 'sqlite-lock',
      title: 'SQLite 并发锁',
      summary: '批量导入时启用 WAL 与 busy_timeout 解决 database is locked',
    });
    store.appendTranscript('global', {
      session_id: 's1',
      event: 'PostToolUse',
      summary: 'sqlite database is locked on batch insert',
      salience_tags: ['consecutive_failure'],
    });
    const res = wiki.searchMemory('global', 'sqlite locked');
    expect(res.stats.wiki_hits).toBe(1);
    expect(res.stats.note_hits).toBe(1);
    expect(res.stats.transcript_hits).toBe(1);
    expect(store.getNote('global', note.note_id)?.access_count).toBe(1);
  });
});
