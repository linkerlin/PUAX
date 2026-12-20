#!/usr/bin/env node
/**
 * PUAX Hook CLI — 原生 hook 的引擎共享层入口
 *
 * 供宿主运行时（Claude Code / Cursor / opencode 等）的事件脚本与进程内插件调用：
 *   npx puax-mcp-server hook session-start [--session-id X] [--harness claude]
 *
 * 设计（见 docs/HOOK-ARCHITECTURE.md）：
 * - Shape A（shell hook）与 Shape B（进程内插件）都经此单一通路调用检测引擎，
 *   避免两份实现漂移（Hook机制演进方案.md 4.3 引擎共享层）。
 * - stdout 只输出宿主 JSON（严格一种形状，防止双重注入），日志走 stderr。
 * - 优雅降级契约：任何异常都以 `{}` 输出并退出 0，绝不中断宿主会话。
 */

import { getGlobalLogger } from '../utils/logger.js';
import { stateManager } from '../core/state-manager.js';
import { enhancedTriggerDetector } from '../core/trigger-detector-enhanced.js';
import { deterministicTriggersEngine, TriggerType, type TriggerContext } from '../core/deterministic-triggers.js';
import { globalAntiCheatGuard } from '../core/anti-cheat-guard.js';
import { isPuaxHookEvent, type PuaxHookEvent } from '../core/hook-event.js';
import type { PressureLevel } from '../types.js';
import { runEvolveCycle, normalizeTriggerId, isProcessedEvent } from '../core/evolve-cycle.js';
import { tryRunViaHookd } from './hookd.js';
import { toUserFacingError } from '../utils/user-error.js';
import { diagnosticStore } from '../core/diagnostic-store.js';
import { memoryWiki } from '../core/memory-wiki.js';

const logger = getGlobalLogger();

// ============================================================================
// 宿主 JSON 形状（per-harness，严格互斥）
// ============================================================================

export type Harness = 'auto' | 'claude' | 'cursor' | 'copilot' | 'sdk' | 'unknown';

export interface HookCliOptions {
  event: PuaxHookEvent;
  sessionId?: string;
  eventId?: string;
  message?: string;
  toolName?: string;
  toolResult?: unknown;
  toolArgs?: Record<string, unknown>;
  errorMessage?: string;
  harness?: Harness;
  metadata?: Record<string, unknown>;
}

export interface HookCliOutput {
  /** stdout 原样输出的宿主 JSON（字符串） */
  json: string;
  /** 事件处理是否产生内容（注入/决策） */
  produced: boolean;
}

/** 自动探测宿主：按环境变量区分（与 superpowers 的 session-start 同法） */
export function detectHarness(env: NodeJS.ProcessEnv = process.env): Exclude<Harness, 'auto'> {
  if (env.CURSOR_PLUGIN_ROOT) return 'cursor'; // Cursor 可能同时设置 CLAUDE_PLUGIN_ROOT，须先判
  if (env.CLAUDE_PLUGIN_ROOT && !env.COPILOT_CLI) return 'claude';
  if (env.COPILOT_CLI) return 'copilot';
  return 'unknown'; // 未识别平台显式返回 unknown，平稳降级至标准 additionalContext 载荷
}

// ============================================================================
// 事件处理
// ============================================================================

function buildRestoreContext(sessionId: string): string {
  const state = stateManager.getSessionState(sessionId);
  if (state.pressureLevel === 0 && state.failureCount === 0) {
    return '';
  }
  const compaction = stateManager.getCompactionRestoreContext(sessionId);
  const lines = [
    '<EXTREMELY_IMPORTANT>',
    '[PUAX 会话恢复]',
    `压力等级 L${state.pressureLevel}，失败 ${state.failureCount} 次，触发 ${state.triggerCount} 次。`,
    `活跃角色：${state.activeRole || '无'}。`,
    compaction.should_restore ? `断点上下文：${compaction.context}` : '',
    '请继续按 PUAX 激励协议行动：先诊断，再行动，失败即换思路。',
    '</EXTREMELY_IMPORTANT>'
  ];
  return lines.filter(Boolean).join('\n');
}

function mergeTick(base: string, sessionId: string, event: 'SessionStart' | 'UserPromptSubmit' | 'PostToolUse' | 'Stop', extra?: {
  message?: string;
  toolName?: string;
  errorMessage?: string;
  eventId?: string;
  triggers?: string[];
}): string {
  const validTriggers = (extra?.triggers || []).filter(t => t && t !== 'none');
  const hasTrigger = validTriggers.length > 0;
  const tick = runEvolveCycle({
    session_id: sessionId,
    event_id: extra?.eventId,
    event,
    message: extra?.message,
    tool_name: extra?.toolName,
    error_message: extra?.errorMessage,
    skip_detect: true,
    detected_triggers: validTriggers.map(normalizeTriggerId),
    force: hasTrigger,
  });
  if (!base && !hasTrigger && tick.action !== 'arena') {
    return '';
  }
  const extraText = tick.happened && tick.action !== 'inject' ? (tick.injection || '') : '';
  return [base, extraText].filter(Boolean).join('\n\n');
}

function handleSessionStart(sessionId: string, eventId?: string): string {
  const restore = buildRestoreContext(sessionId);
  if (restore) {
    stateManager.readBuilderJournal();
  }
  let memoryIndex = '';
  try {
    const scope = sessionId ? `project:${sessionId}` : 'global';
    memoryIndex = memoryWiki.projectInjectedIndex(scope, 'compact')
      || memoryWiki.projectInjectedIndex('global', 'compact');
  } catch {
    // 记忆读取失败绝不中断会话启动
  }
  const text = [restore, memoryIndex].filter(Boolean).join('\n\n');
  return mergeTick(text, sessionId, 'SessionStart', { eventId });
}

function handleUserPromptSubmit(opts: HookCliOptions): string {
  const sessionId = opts.sessionId || 'hook-cli';
  const result = enhancedTriggerDetector.detect({
    sessionId,
    eventType: 'UserPromptSubmit',
    message: opts.message || '',
    metadata: opts.metadata
  });
  const base = result.triggered ? (result.injectionPrompt || '') : '';
  const triggers = result.triggered && result.triggerType && result.triggerType !== 'none'
    ? [result.triggerType]
    : [];
  return mergeTick(base, sessionId, 'UserPromptSubmit', {
    message: opts.message,
    eventId: opts.eventId,
    triggers,
  });
}

function handlePostToolUse(opts: HookCliOptions): string {
  const sessionId = opts.sessionId || 'hook-cli';
  const result = enhancedTriggerDetector.detect({
    sessionId,
    eventType: 'PostToolUse',
    toolName: opts.toolName || 'Bash',
    toolResult: opts.toolResult,
    errorMessage: opts.errorMessage,
    metadata: opts.metadata
  });
  const base = result.triggered ? (result.injectionPrompt || '') : '';
  const triggers = result.triggered && result.triggerType && result.triggerType !== 'none'
    ? [result.triggerType]
    : [];
  return mergeTick(base, sessionId, 'PostToolUse', {
    toolName: opts.toolName,
    errorMessage: opts.errorMessage,
    eventId: opts.eventId,
    triggers,
  });
}

function handlePreCompact(opts: HookCliOptions): string {
  const sessionId = opts.sessionId || 'hook-cli';
  enhancedTriggerDetector.detect({
    sessionId,
    eventType: 'PreCompact',
    metadata: opts.metadata
  });
  runEvolveCycle({
    session_id: sessionId,
    event_id: opts.eventId,
    event: 'PreCompact',
    skip_detect: true,
    force: true,
  });
  return ''; // 状态与 L0/L3 轻巩固已落盘，无需向宿主注入
}

function handleStop(sessionId: string, eventId?: string): string {
  const state = stateManager.getSessionState(sessionId);
  runEvolveCycle({
    session_id: sessionId,
    event_id: eventId,
    event: 'Stop',
    skip_detect: true,
    active_role: state.activeRole,
  });
  if (state.triggerCount === 0) {
    return '';
  }
  return [
    '<EXTREMELY_IMPORTANT>',
    '[PUAX 会话结束]',
    `本次会话压力峰值 L${state.peakPressureLevel}，失败 ${state.failureCount} 次，触发 ${state.triggerCount} 次。`,
    '已自动执行 Layer A 轻巩固。如需反馈或深度夜梦，可调用 puax_evolve 或执行 npx puax dream consolidate。',
    '</EXTREMELY_IMPORTANT>'
  ].join('\n');
}

// ============================================================================
// PreToolUse 拦截（强制决策回路）
// ============================================================================

export interface PreToolUseDecision {
  decision: 'block' | 'approve';
  reason?: string;
}

/** 提取工具参数中的路径/命令字段（兼容多宿主命名） */
function extractTarget(toolName: string, args: Record<string, unknown>): { path: string; isCommand: boolean } {
  const normalized = toolName.toLowerCase();
  if (normalized === 'bash' || normalized === 'shell' || normalized === 'execute') {
    const cmd = (args.command as string) || (args.input as string) || (args.cmd as string) || '';
    return { path: cmd, isCommand: true };
  }
  const path = (args.filePath as string) || (args.path as string) || '';
  return { path, isCommand: false };
}

export function evaluatePreToolUse(
  toolName: string,
  args: Record<string, unknown>,
  sessionId: string
): PreToolUseDecision {
  const normalizedTool = toolName.toLowerCase();
  const { path, isCommand } = extractTarget(toolName, args);

  // 1) 确定性引擎（防作弊，PreToolUse 短路）
  const ctx: TriggerContext = {
    sessionId,
    eventType: TriggerType.PRE_TOOL_USE,
    toolName: normalizedTool,
    toolArgs: args,
    pressureLevel: stateManager.getPressureLevel(sessionId) as PressureLevel,
    failureCount: stateManager.getFailureCount(sessionId),
    timestamp: Date.now(),
    metadata: { source: 'hook-cli' }
  };

  const engineResult = deterministicTriggersEngine.evaluate(ctx);
  if (engineResult.blocked) {
    logger.warn(`[HookCli] Engine blocked: ${engineResult.blockReason}`);
    return { decision: 'block', reason: engineResult.blockReason };
  }

  // 2) AntiCheatGuard（文件路径 + bash 命令）
  if (!path) {
    return { decision: 'approve' };
  }
  const operation = isCommand ? 'execute' : (normalizedTool === 'write' ? 'write' : 'read');
  const result = globalAntiCheatGuard.checkAccess({ operation, path, sessionId, toolName: normalizedTool });
  if (!result.allowed) {
    return { decision: 'block', reason: result.reason };
  }
  return { decision: 'approve' };
}

// ============================================================================
// 主入口
// ============================================================================

/** 事件 → 注入文本（PreToolUse 返回 ''，由决策单独处理） */
function runEventLogic(event: PuaxHookEvent, opts: HookCliOptions): string {
  const sessionId = opts.sessionId || 'hook-cli';
  switch (event) {
    case 'SessionStart':
      return handleSessionStart(sessionId, opts.eventId);
    case 'UserPromptSubmit':
      return handleUserPromptSubmit(opts);
    case 'PostToolUse':
      return handlePostToolUse(opts);
    case 'PreCompact':
      return handlePreCompact(opts);
    case 'Stop':
      return handleStop(sessionId, opts.eventId);
    case 'PreToolUse':
      return '';
  }
}

/**
 * 执行一次 hook 事件，返回宿主 JSON。
 * 严格互斥：每次输出恰好一种字段形状（Claude Code 会无去重地同时读取
 * additional_context 与 hookSpecificOutput，双发即双重注入）。
 */
export function runHook(opts: HookCliOptions): HookCliOutput {
  const harness = opts.harness === 'auto' || !opts.harness ? detectHarness() : opts.harness;
  const { event, sessionId } = opts;
  const session = sessionId || 'hook-cli';

  if (harness === 'unknown') {
    logger.warn('[HookCli] Unrecognized host harness, falling back to standard additionalContext payload');
  }

  try {
    if (event === 'PreToolUse') {
      const decision = evaluatePreToolUse(
        opts.toolName || '',
        opts.toolArgs || {},
        session
      );
      if (harness === 'claude') {
        const payload: Record<string, unknown> = {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            decision: decision.decision,
            ...(decision.reason ? { reason: decision.reason } : {})
          }
        };
        return { json: JSON.stringify(payload), produced: decision.decision === 'block' };
      }
      // cursor / copilot / sdk：无 PreToolUse 决策协议 → 空输出，静默放行
      return { json: '{}', produced: false };
    }

    if (opts.eventId && isProcessedEvent(session, opts.eventId)) {
      return { json: '{}', produced: false };
    }

    const injectionText = runEventLogic(event, opts);
    const payload: Record<string, unknown> = {};
    if (injectionText) {
      if (harness === 'claude') {
        payload.hookSpecificOutput = { hookEventName: event, additionalContext: injectionText };
      } else if (harness === 'cursor') {
        payload.additional_context = injectionText;
      } else {
        payload.additionalContext = injectionText;
      }
    }
    return { json: JSON.stringify(payload), produced: !!injectionText };
  } catch (error) {
    // 优雅降级契约：hook 故障绝不中断宿主会话
    logger.error('[HookCli] Error:', error);
    try { diagnosticStore.record('hook', toUserFacingError(error)); } catch { /* 诊断故障不改变 Hook 降级契约 */ }

    // P0-4：PreToolUse 是唯一例外——原先此处与其余事件一样返回 `{}`，
    // 即"失败即放行"，等于把闸门交给异常。判别逻辑自身出错的时刻，恰是
    // 最不该放行高危动作的时刻。故保守拒绝，并留下可诊断缘由（误伤可重试，
    // 绕过则整个防作弊面失效）。
    if (event === 'PreToolUse' && harness === 'claude') {
      return {
        json: JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            decision: 'block',
            reason:
              'PUAX_GUARD_ERROR: 防作弊判别自身异常，保守拒绝。此为守卫故障而非策略判定——非高危动作可重试。'
          }
        }),
        produced: true
      };
    }
    return { json: '{}', produced: false };
  }
}

// ============================================================================
// CLI 参数解析
// ============================================================================

/** CLI kebab-case 事件名 → 统一枚举（也接受直接 PascalCase） */
const EVENT_ALIASES: Record<string, PuaxHookEvent> = {
  'session-start': 'SessionStart',
  'user-prompt': 'UserPromptSubmit',
  'user-prompt-submit': 'UserPromptSubmit',
  'post-tool-use': 'PostToolUse',
  'pre-tool-use': 'PreToolUse',
  'pre-compact': 'PreCompact',
  stop: 'Stop'
};

export function parseHookArgs(args: string[]): { event: PuaxHookEvent; opts: HookCliOptions } | null {
  const [event, ...rest] = args;
  if (!event) {
    return null;
  }
  const normalizedEvent: PuaxHookEvent | null =
    EVENT_ALIASES[event] || (isPuaxHookEvent(event) ? event : null);
  if (!normalizedEvent) {
    return null;
  }

  const opts: HookCliOptions = { event: normalizedEvent, harness: 'auto' };
  // 只对已知带值 flag 消耗下一个 token；未知 token 直接跳过，
  // 避免未知 flag 吞掉相邻参数导致错位（如 --foo --message X 时 message 丢失）。
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    switch (arg) {
      case '--session-id':
        opts.sessionId = rest[++i];
        break;
      case '--event-id':
        opts.eventId = rest[++i];
        break;
      case '--message':
        opts.message = rest[++i];
        break;
      case '--tool':
        opts.toolName = rest[++i];
        break;
      case '--error':
        opts.errorMessage = rest[++i];
        break;
      case '--harness':
        opts.harness = rest[++i] as Harness;
        break;
      case '--tool-args': {
        const raw = rest[++i];
        if (raw !== undefined) {
          try { opts.toolArgs = JSON.parse(raw) as Record<string, unknown>; } catch { /* 忽略非法 JSON */ }
        }
        break;
      }
      case '--result': {
        const raw = rest[++i];
        if (raw === undefined) break;
        try { opts.toolResult = JSON.parse(raw) as unknown; } catch { opts.toolResult = raw; }
        break;
      }
      case '--metadata': {
        const raw = rest[++i];
        if (raw !== undefined) {
          try { opts.metadata = JSON.parse(raw) as Record<string, unknown>; } catch { /* 忽略非法 JSON */ }
        }
        break;
      }
      default:
        // 未知 flag：不消耗任何 token，跳过
        break;
    }
  }
  return { event: normalizedEvent, opts };
}

// ============================================================================
// stdin JSON 补充（Claude Code 等宿主在事件时经 stdin 传入工具上下文）
// ============================================================================

interface StdinHookPayload {
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_response?: unknown;
  session_id?: string;
  event_id?: string;
  source?: string;
}

/**
 * 从 stdin 读取宿主 JSON（非阻塞读取，读不到返回 null）。
 * 4.5.2：若 process.stdin.isTTY 为真立即 resolve(null)；
 * 非 TTY 且无管道数据时，设短超时（20ms）快速放行，并对 timer.unref 避免阻滞事件循环。
 */
export function readStdinPayload(): Promise<StdinHookPayload | null> {
  if (process.stdin.isTTY) {
    return Promise.resolve(null);
  }
  return new Promise(resolve => {
    let data = '';
    let received = false;
    let timer: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: Buffer | string) => {
      received = true;
      data += chunk.toString();
    });
    process.stdin.once('end', () => {
      cleanup();
      if (!data.trim()) return resolve(null);
      try { resolve(JSON.parse(data) as StdinHookPayload); }
      catch { resolve(null); }
    });
    // 无输入或错误时迅速放行
    process.stdin.once('error', () => {
      cleanup();
      resolve(null);
    });
    timer = setTimeout(() => {
      if (!received) {
        cleanup();
        resolve(null);
      }
    }, 20);
    timer.unref?.();
  });
}

/** 用 stdin 载荷补充 CLI 参数（缺省字段才补，显式参数优先） */
export function mergeStdinPayload(opts: HookCliOptions, payload: StdinHookPayload | null): HookCliOptions {
  if (!payload) return opts;
  const merged: HookCliOptions = { ...opts };
  if (!merged.sessionId) merged.sessionId = payload.session_id;
  if (!merged.eventId) merged.eventId = payload.event_id;
  if (!merged.toolName) merged.toolName = payload.tool_name;
  if (payload.tool_input && !merged.toolArgs) merged.toolArgs = payload.tool_input;
  if (payload.tool_response !== undefined && merged.toolResult === undefined) {
    merged.toolResult = payload.tool_response;
  }
  if (payload.tool_response && typeof payload.tool_response === 'object') {
    const tr = payload.tool_response as Record<string, unknown>;
    if (!merged.errorMessage && (typeof tr.error === 'string' || tr.exit_code !== 0)) {
      merged.errorMessage = typeof tr.error === 'string' ? tr.error : 'command exited non-zero';
    }
  }
  return merged;
}

/** 完整进程入口：解析参数 → 合并 stdin → 执行 → 输出宿主 JSON */
export async function mainHookCliWithStdin(args: string[]): Promise<void> {
  const parsed = parseHookArgs(args);
  if (!parsed) {
    process.stdout.write('{}\n');
    process.exit(0);
  }
  const payload = await readStdinPayload();
  const opts = mergeStdinPayload(parsed.opts, payload);
  const remote = await tryRunViaHookd(opts);
  const json = remote ?? runHook(opts).json;
  process.stdout.write(`${json}\n`);
  process.exit(0);
}
