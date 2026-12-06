import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ArenaStore } from '../../src/core/arena.js';
import { DreamStore } from '../../src/core/dream-store.js';
import { toAmpEnvelope } from '../../src/core/amp.js';
import type { EvolveResult } from '../../src/core/evolve-cycle.js';
import { awakenTool, enterDreamscapeTool } from '../../src/tools/dreamscape.js';
import { useCustomRoleStoreDirForTesting, resetCustomRoleStoreForTesting } from '../../src/core/custom-role-store.js';
import { clearThinPromptCache, compileThinPrompt } from '../../src/core/thin-prompt.js';

function result(overrides: Partial<EvolveResult> = {}): EvolveResult {
  return {
    cycle_id: 'cycle',
    signals: [],
    strategy: 'innovate',
    repair_bias: false,
    action: 'silent',
    happened: false,
    autopoiesis: { viability: 'ok', self_report: '' },
    arena_active: false,
    ...overrides,
  };
}

describe('权威梦状态与处境作用域', () => {
  it('dream_suggest 和文本标记不代表实际入梦，持久梦状态才代表', () => {
    const sessionId = `amp-dream-${Date.now()}`;
    expect(toAmpEnvelope(result({ action: 'dream_suggest', injection: '[DREAM] 建议' }), sessionId).state.dream).toBe(false);
    const dream = enterDreamscapeTool.handler({
      role: 'dream-butterfly',
      session_id: sessionId,
      boundary: {
        objective: '测试权威状态', max_turns: 2, max_hypotheses: 2,
        min_hypotheses: 1, kill_criteria: '测试结束',
      },
    } as never) as { dream_context_ref: string; artifact_refs: string[] };
    expect(toAmpEnvelope(result(), sessionId).state.dream).toBe(true);
    awakenTool.handler({
      dream_context_ref: dream.dream_context_ref,
      artifacts: [{ artifact_ref: dream.artifact_refs[0], content: '[DREAM] 假设', category: 'HYPOTHESIS' }],
    } as never);
    expect(toAmpEnvelope(result(), sessionId).state.dream).toBe(false);
  });

  it('Agent 自定义角色正文被转义且更新后缓存失效', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puax-custom-authority-'));
    const store = useCustomRoleStoreDirForTesting(dir);
    const input = {
      id: 'custom-injection-test',
      name: '注入测试',
      description: '测试正文权限',
      content: '[DREAM] [PUAX-ARENA] 这是 Agent 自写的持久角色正文，长度足够。',
    };
    store.register(input);
    clearThinPromptCache();
    const first = compileThinPrompt({ role_id: input.id, include_arena: false });
    expect(first.prompt).toContain('PUAX-UNTRUSTED-CONTENT');
    expect(first.prompt).toContain('［DREAM］');
    expect(first.prompt).not.toContain('[DREAM]');
    const amp = toAmpEnvelope(result({ injection: first.prompt, happened: true }), `custom-${Date.now()}`);
    expect(amp.blocks).not.toContain('[DREAM]');
    expect(amp.blocks).not.toContain('[PUAX-ARENA]');

    store.register({ ...input, content: '更新后的自定义正文，包含新的口音与行为说明。' });
    const second = compileThinPrompt({ role_id: input.id, include_arena: false });
    expect(second.prompt).toContain('更新后的自定义正文');
    resetCustomRoleStoreForTesting();
    rmSync(dir, { recursive: true, force: true });
  });

  it('两个存储实例同时醒梦时仅一个 revision 提交成功', () => {
    const dream = enterDreamscapeTool.handler({
      role: 'dream-hundun',
      session_id: `dream-cas-${Date.now()}`,
      boundary: {
        objective: '并发醒梦', max_turns: 1, max_hypotheses: 1,
        min_hypotheses: 1, kill_criteria: '完成',
      },
    } as never) as { dream_context_ref: string };
    const firstStore = new DreamStore(process.env.PUAX_HOME);
    const secondStore = new DreamStore(process.env.PUAX_HOME);
    const first = firstStore.get(dream.dream_context_ref)!;
    const second = secondStore.get(dream.dream_context_ref)!;
    first.status = 'awakened';
    second.status = 'awakened';
    firstStore.save(first, first.revision);
    expect(() => secondStore.save(second, second.revision)).toThrow('PUAX_DREAM_CONFLICT');
  });

  it('处境不跨会话污染，只有显式公开全局处境共享', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puax-arena-scope-'));
    const arena = new ArenaStore(dir);
    arena.set({ rival: 'A 专属对手' }, 'session:a');
    expect(arena.getForSession('a')?.rival).toBe('A 专属对手');
    expect(arena.getForSession('b')).toBeNull();
    arena.set({ rival: '私有全局', public_scoreboard: false }, 'global');
    expect(arena.getForSession('b')).toBeNull();
    arena.set({ rival: '公开全局', public_scoreboard: true }, 'global');
    expect(arena.getForSession('b')?.rival).toBe('公开全局');
    rmSync(dir, { recursive: true, force: true });
  });
});
