import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { MemoryStore } from '../../src/core/memory-store.js';
import { MemoryWiki } from '../../src/core/memory-wiki.js';
import { CompletionCredentialStore } from '../../src/core/completion-credential.js';
import {
  approveDreamPolicyRevision,
  buildMemorySteeringPrompt,
  proposeDreamPolicyRevision,
  readDreamPolicy,
  runLayerAConsolidation,
  runNightDreamConsolidation,
} from '../../src/core/dream-consolidator.js';

describe('DreamConsolidator (Layer A/B, Mt. Moon 纠错, Second-Pass 补链, 回滚, Steering, Meta-Dreaming)', () => {
  let dir: string;
  let credStore: CompletionCredentialStore;
  let store: MemoryStore;
  let wiki: MemoryWiki;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'puax-dream-cons-'));
    credStore = new CompletionCredentialStore(dir);
    store = new MemoryStore({ baseDir: dir, credentialStore: credStore });
    wiki = new MemoryWiki(store);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('Mt. Moon Transcript 纠错：对照 L0 地面真值揪出旧错记并生成替代记录', async () => {
    const wrong = store.saveNote('global', {
      status: 'candidate',
      kind: 'route_plan',
      volatility: 'slow',
      prediction: '穿过月见山洞',
      rule: 'PokéCenter 在山洞东侧，月见山已通关',
      entities: ['mt-moon'],
    });
    store.appendTranscript('global', {
      session_id: 'poke-1',
      event: 'UserPromptSubmit',
      summary: '纠错：PokéCenter 位于月见山西侧入口，仍需进入洞穴前往 Cerulean City',
      salience_tags: ['contradiction'],
      corrects_note_id: wrong.note_id,
    });

    const result = await runNightDreamConsolidation({ scope: 'global', store, wiki });
    expect(result.ok).toBe(true);
    expect(result.corrected_notes.length).toBe(1);
    const oldAfter = store.getNote('global', wrong.note_id);
    expect(oldAfter?.status).toBe('superseded');
    expect(oldAfter?.superseded_by).toBeTruthy();
    const newNote = store.getNote('global', oldAfter!.superseded_by!);
    expect(newNote?.rule).toContain('西侧入口');
    // 未持新受信凭证之纠偏笔记绝不越权进 L3
    expect(wiki.readInjectedIndex('global')).not.toContain('西侧入口');
  });

  test('Second-Pass 悬空链接修复与高重叠页合并', async () => {
    wiki.upsertEntityPage('global', {
      entity: 'auth-service',
      title: 'Auth Service',
      summary: '统一令牌鉴权与会话过期校验服务',
      links: ['auth-serv'], // 悬空断链，指向不存在的 auth-serv
    });
    wiki.upsertEntityPage('global', {
      entity: 'auth-gateway',
      title: 'Auth Gateway',
      summary: '统一令牌鉴权与会话过期校验服务',
    });

    const res = await runNightDreamConsolidation({ scope: 'global', pass: 'wiki', store, wiki });
    expect(res.ok).toBe(true);
    expect(res.merged_wiki_pairs.length).toBe(1);
    expect(res.repaired_links.some(r => r.old_target === 'auth-serv')).toBe(true);
  });

  test('预算超限自动回滚至 state-migration 快照，状态无半成品污染', async () => {
    const n = store.saveNote('global', {
      status: 'candidate',
      kind: 'rule',
      volatility: 'slow',
      prediction: 'p',
      rule: '原始笔记内容',
    });
    store.appendTranscript('global', {
      session_id: 's-big',
      event: 'Stop',
      summary: 'word '.repeat(500),
      salience_tags: ['user_correction'],
    });
    const failed = await runNightDreamConsolidation({
      scope: 'global',
      budgetTokens: 10,
      store,
      wiki,
    });
    expect(failed.ok).toBe(false);
    expect(failed.rolled_back).toBe(true);
    expect(failed.backup_id).toBeTruthy();
    expect(store.getNote('global', n.note_id)?.rule).toBe('原始笔记内容');
  });

  test('Layer A 轻巩固：零 LLM、联动凭证失效自动降级出 L3', () => {
    const cred = credStore.issue({
      outcome_id: 'o-la',
      contract_id: 'c-la',
      contract_revision: 1,
      code_revision: 'r1',
      evidence_source: 'runtime_executed',
      evidence_ref: 'verification-run:o-la',
      acceptance: ['@commands'],
      commands: [{ command: 'npm test', exit_code: 0, output_sha256: 'h' }],
    });
    const note = store.saveNote('project:s1', {
      status: 'verified',
      kind: 'verified_fact',
      volatility: 'slow',
      prediction: 'p',
      rule: 'SHOULD_DROP_WHEN_REVOKED',
      credential_id: cred.credential_id,
      entities: ['x'],
    });
    const r1 = runLayerAConsolidation({
      scope: 'project:s1',
      session_id: 's1',
      event: 'Stop',
      summary: 'session closed',
      store,
      wiki,
    });
    expect(r1.ok).toBe(true);
    expect(wiki.readInjectedIndex('project:s1')).toContain('SHOULD_DROP_WHEN_REVOKED');

    credStore.revoke(cred.credential_id, 'manual revoke');
    const r2 = runLayerAConsolidation({
      scope: 'project:s1',
      session_id: 's1',
      event: 'PreCompact',
      store,
      wiki,
    });
    expect(r2.ok).toBe(true);
    expect(r2.demoted_notes).toContain(note.note_id);
    expect(wiki.readInjectedIndex('project:s1')).not.toContain('SHOULD_DROP_WHEN_REVOKED');
  });

  test('Adaptive Steering 区分强弱模型（强模型不含“只记失败”窄规则）', () => {
    const strong = buildMemorySteeringPrompt({ modelTier: 'strong' });
    expect(strong).toContain('AUTONOMOUS');
    expect(strong).not.toContain('只记失败');

    const weak = buildMemorySteeringPrompt({ modelTier: 'standard' });
    expect(weak).toContain('SCAFFOLD');
    expect(weak).toContain('puax_search_memory');
  });

  test('Meta-Dreaming 元指令提案与生效分离', () => {
    const initial = readDreamPolicy('global', store);
    expect(initial).toContain('单实体单页');
    proposeDreamPolicyRevision('global', '契约逐字引用优化', '# Custom Policy\n- quote verbatim', store);
    expect(readDreamPolicy('global', store)).toBe(initial);
    approveDreamPolicyRevision('global', store);
    expect(readDreamPolicy('global', store)).toContain('quote verbatim');
  });
});
