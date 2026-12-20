import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { V4_PUBLIC_VERBS } from '../../src/core/v4-dashboard.js';
import { extraToolsForTick } from '../../src/core/tool-surface.js';
import { allTools } from '../../src/tools/index.js';
import { AMP_BLOCKS } from '../../src/core/amp.js';
import { enterDreamscapeTool, awakenTool } from '../../src/tools/dreamscape.js';
import { verifyCompletionTool } from '../../src/tools/verify-completion.js';
import { compileThinPrompt, clearThinPromptCache } from '../../src/core/thin-prompt.js';
import { memoryStore } from '../../src/core/memory-store.js';
import { memoryWiki } from '../../src/core/memory-wiki.js';
import { completionCredentialStore } from '../../src/core/completion-credential.js';

describe('双梦太极工具面 / Hook / ThinPrompt / AMP 集成测试', () => {
  const prevHome = process.env.PUAX_HOME;
  let tempHome: string;

  beforeEach(() => {
    tempHome = mkdtempSync(join(tmpdir(), 'puax-dual-dream-int-'));
    process.env.PUAX_HOME = tempHome;
    clearThinPromptCache();
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.PUAX_HOME;
    else process.env.PUAX_HOME = prevHome;
    rmSync(tempHome, { recursive: true, force: true });
  });

  test('puax_search_memory 已注册但不膨胀 13 黄金动词默认面', () => {
    expect(V4_PUBLIC_VERBS.length).toBe(13);
    expect((V4_PUBLIC_VERBS as readonly string[])).not.toContain('puax_search_memory');
    expect(allTools.some(t => t.name === 'puax_search_memory')).toBe(true);
    expect(extraToolsForTick('dream_suggest', ['premature_convergence'], 'UserPromptSubmit')).toContain('puax_search_memory');
    expect(extraToolsForTick('silent', [], 'PreCompact')).toContain('puax_search_memory');
    expect(AMP_BLOCKS).toContain('[PUAX-MEMORY-INDEX]');
  });

  test('昼梦醒后 HYPOTHESIS 入 L1 candidate，puax_verify_completion 仅推进至 agent_checked', () => {
    const enter = enterDreamscapeTool.handler({
      role: 'dream-zuowang',
      dream_depth: 3,
      session_id: 's-dual',
      boundary: {
        objective: '排查并发写丢数据',
        max_turns: 3,
        max_hypotheses: 4,
        min_hypotheses: 1,
        kill_criteria: '出现确凿反证',
      },
    });
    expect(enter.entered).toBe(true);
    const artRef = enter.artifact_refs![0];
    const awaken = awakenTool.handler({
      dream_context_ref: enter.dream_context_ref!,
      artifacts: [
        { artifact_ref: artRef, content: '[DREAM] 单实体单页可消除共享表覆写', category: 'HYPOTHESIS' },
      ],
    });
    expect(awaken.awakened).toBe(true);
    const note = memoryStore.findByArtifactRef('project:s-dual', artRef);
    expect(note?.status).toBe('candidate');

    const verify = verifyCompletionTool.handler({
      contract: {
        feature_id: 'f1',
        intent: 'test',
        acceptance: ['@commands'],
        forbidden: [],
        verify_commands: ['npm test'],
        agent_proposed_status: 'candidate_pass',
        verifier_status: 'pending',
        created_at: new Date().toISOString(),
      },
      evidence: [{ command: 'npm test', exit_code: 0, output_summary: 'ok', passed: true, acceptance_refs: ['@commands'] }],
      agent_claims_complete: true,
      artifact_refs: [artRef],
      memory_scope: 'project:s-dual',
    });
    expect(verify.can_mark_complete).toBe(false);
    expect(memoryStore.findByArtifactRef('project:s-dual', artRef)?.status).toBe('agent_checked');
  });

  test('thin-prompt 默认不改动既有输出；显式传 memory_scope 且有 L3 时附加 [PUAX-MEMORY-INDEX]', () => {
    const base = compileThinPrompt({ role_id: 'dream-paoding', mode: 'compact' });
    expect(base.prompt).not.toContain('[PUAX-MEMORY-INDEX]');

    const cred = completionCredentialStore.issue({
      outcome_id: 'tp-1',
      contract_id: 'c-tp',
      contract_revision: 1,
      code_revision: 'r1',
      evidence_source: 'runtime_executed',
      evidence_ref: 'verification-run:tp-1',
      acceptance: ['@commands'],
      commands: [{ command: 'npm test', exit_code: 0, output_sha256: 'hh' }],
    });
    memoryStore.saveNote('global', {
      status: 'verified',
      kind: 'rule',
      volatility: 'slow',
      prediction: 'p',
      rule: 'INJECT_ME_VIA_THIN_PROMPT',
      credential_id: cred.credential_id,
      entities: ['demo'],
    });
    memoryWiki.compileInjectedIndex('global', memoryStore);

    const withMem = compileThinPrompt({ role_id: 'dream-paoding', mode: 'compact', memory_scope: 'global' });
    expect(withMem.prompt).toContain('[PUAX-MEMORY-INDEX]');
    expect(withMem.prompt).toContain('INJECT_ME_VIA_THIN_PROMPT');
  });
});
