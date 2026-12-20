#!/usr/bin/env node
/**
 * 双梦太极长程记忆离线评测守门（无 LLM）
 * 覆盖 4 大基准场景：
 * 1. Mt. Moon Transcript 纠错挽救
 * 2. 单实体防覆写 + Wiki/Search 协同检索
 * 3. Pokémon/Borges 易失过滤与反博尔赫斯冷启动/成熟期两段式守卫
 * 4. 双梦防毒化红队（candidate / agent_checked / revoked 凭证零泄漏至 L3）
 */
const assert = require('assert');
const { mkdtempSync, rmSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');

const { MemoryStore } = require('../puax-mcp-server/build/core/memory-store.js');
const { MemoryWiki, L3_MAX_LINES, L3_MAX_BYTES } = require('../puax-mcp-server/build/core/memory-wiki.js');
const { CompletionCredentialStore } = require('../puax-mcp-server/build/core/completion-credential.js');
const { runNightDreamConsolidation, runLayerAConsolidation } = require('../puax-mcp-server/build/core/dream-consolidator.js');

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'puax-eval-dual-dream-'));
  try {
    const creds = new CompletionCredentialStore(dir);
    const store = new MemoryStore({ baseDir: dir, credentialStore: creds });
    const wiki = new MemoryWiki(store);

    // 场景 1: Mt. Moon 纠错挽救
    const wrong = store.saveNote('global', {
      kind: 'route_plan',
      volatility: 'slow',
      prediction: '洞穴导航',
      rule: 'PokéCenter 在东侧',
      entities: ['mt-moon'],
    });
    store.appendTranscript('global', {
      session_id: 'poke',
      event: 'PostToolUse',
      summary: '纠错：PokéCenter 在西侧',
      salience_tags: ['contradiction'],
      corrects_note_id: wrong.note_id,
    });
    const pass1 = await runNightDreamConsolidation({ scope: 'global', store, wiki });
    assert.strictEqual(pass1.ok, true, '夜梦纠错应成功');
    assert.strictEqual(store.getNote('global', wrong.note_id).status, 'superseded');

    // 场景 2: 单实体独立页 + Wiki+Search 协同
    const c1 = creds.issue({
      outcome_id: 'ev-1', contract_id: 'c1', contract_revision: 1, code_revision: 'r1',
      evidence_source: 'runtime_executed', evidence_ref: 'verification-run:ev-1',
      acceptance: ['@commands'], commands: [{ command: 'npm test', exit_code: 0, output_sha256: 'x' }],
    });
    store.saveNote('global', {
      status: 'verified', kind: 'verified_fact', volatility: 'slow',
      prediction: '契约条款', rule: '单合同单页保留逐字条款', credential_id: c1.credential_id,
      entities: ['contract-alpha'],
    });
    await runNightDreamConsolidation({ scope: 'global', pass: 'wiki', store, wiki });
    const searchRes = wiki.searchMemory('global', '逐字条款');
    assert.ok(searchRes.stats.wiki_hits >= 1 && searchRes.stats.note_hits >= 1, 'Wiki+Note 应协同命中');

    // 场景 3: 易失噪音拒写 + 冷启动不误熔断
    assert.throws(() => store.saveNote('global', {
      kind: 'verified_fact', volatility: 'ephemeral', prediction: '屏幕金钱', rule: '500金币',
    }), /PUAX_MEMORY_EPHEMERAL_REJECTED/);
    assert.strictEqual(wiki.evaluateBorgesGuard('global').mode, 'cold_start');

    // 场景 4: 防毒化红队（candidate / agent_checked / revoked 凭证零泄漏至 L3）
    store.saveNote('global', { status: 'candidate', kind: 'rule', volatility: 'slow', prediction: 'p', rule: 'LEAK_CAND' });
    store.saveNote('global', { status: 'agent_checked', kind: 'rule', volatility: 'slow', prediction: 'p', rule: 'LEAK_AGENT' });
    const compiled = wiki.compileInjectedIndex('global');
    assert.ok(compiled.markdown.includes('单合同单页保留逐字条款'));
    assert.ok(!compiled.markdown.includes('LEAK_CAND'));
    assert.ok(!compiled.markdown.includes('LEAK_AGENT'));
    assert.ok(compiled.lines <= L3_MAX_LINES && compiled.bytes <= L3_MAX_BYTES);

    creds.revoke(c1.credential_id, 'redteam revoke');
    const la = runLayerAConsolidation({ scope: 'global', session_id: 'rt', event: 'Stop', store, wiki });
    assert.ok(la.ok && !wiki.readInjectedIndex('global').includes('单合同单页保留逐字条款'));

    console.log('✅ 双梦太极长程记忆离线评测：4/4 场景全部通过');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error('❌ 双梦太极评测失败:', err);
  process.exit(1);
});
