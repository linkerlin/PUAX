/**
 * PUAX 状态管理器
 * 实现跨会话状态持久化，全面对齐 PUA 原版能力
 *
 * 存储位置: ~/.puax/
 * - session-state.json: 会话状态
 * - failure-count.json: 失败计数
 * - builder-journal.md: 构建日志
 * - feedback-history.json: 反馈历史
 *
 * v4.3 起：运行时状态层归 core（解 core↔hooks 环），
 * src/hooks/state-manager.ts 为兼容转出口。
 */

import { readFileSync, existsSync, mkdirSync, appendFileSync, statSync } from 'fs';
import { join } from 'path';
import { getGlobalLogger } from '../utils/logger.js';
import { getPuaxHome } from '../utils/storage-paths.js';
import { atomicWriteFileSync } from '../utils/atomic-write.js';
import { readJsonFile } from '../utils/json-store.js';
import { StateConflictError, withFileLock } from '../utils/file-lock.js';
import { createHash } from 'crypto';

const logger = getGlobalLogger();

// ============================================================================
// 类型定义
// ============================================================================

export interface SessionState {
  sessionId: string;
  revision: number;
  lifecycle: 'active' | 'stopped' | 'expired';
  stoppedAt?: string;
  startTime: number;
  lastActivity: number;
  pressureLevel: number;  // L0-L4
  failureCount: number;
  lastFailureAt?: number;
  triggerCount: number;
  activeRole?: string;
  currentFlavor?: string;
  lastTriggerTime?: number;
  methodologyHistory: string[];
  /** Compaction 保护：推理状态 */
  triedApproaches: string[];
  excludedPossibilities: string[];
  nextHypothesis?: string;
  activeTask?: string;
  peakPressureLevel: number;
  lastCheckpointTime?: number;
  /** v4：首次压力发生的 epoch ms。用于 Time-to-First-Pressure。 */
  firstPressureAt?: number;
}

export interface FailureRecord {
  timestamp: number;
  sessionId: string;
  errorMessage: string;
  toolName?: string;
  context?: string;
}

export interface TriggerRecord {
  timestamp: number;
  sessionId: string;
  triggerType: string;
  confidence: number;
  roleId: string;
  pressureLevel: number;
}

export interface FeedbackRecord {
  timestamp: number;
  sessionId: string;
  pressureLevel: number;
  rating: number;  // 1-5
  success: boolean;
  comments?: string;
}

export interface PressureEscalationConfig {
  l1Threshold: number;  // 首次触发
  l2Threshold: number;  // 第二次
  l3Threshold: number;  // 第三次
  l4Threshold: number;  // 第四次及以上
  resetAfterSuccess: boolean;
  resetAfterMinutes: number;
}

// ============================================================================
// 状态管理器类
// ============================================================================

export class StateManager {
  private readonly baseDir: string;
  private readonly stateFile: string;
  private readonly failureFile: string;
  private readonly triggerFile: string;
  private readonly feedbackFile: string;
  private readonly journalFile: string;
  private inMemoryCache: Map<string, SessionState> = new Map();
  private stateFingerprint: string | null | undefined;

  constructor(customDir?: string) {
    this.baseDir = customDir || getPuaxHome();
    this.stateFile = join(this.baseDir, 'session-state.json');
    this.failureFile = join(this.baseDir, 'failure-count.json');
    this.triggerFile = join(this.baseDir, 'trigger-history.json');
    this.feedbackFile = join(this.baseDir, 'feedback-history.json');
    this.journalFile = join(this.baseDir, 'builder-journal.md');

    this.ensureDirectory();
  }

  private ensureDirectory(): void {
    if (!existsSync(this.baseDir)) {
      mkdirSync(this.baseDir, { recursive: true });
    }
  }

  // ============================================================================
  // 会话状态管理
  // ============================================================================

  /**
   * 获取或创建会话状态
   */
  private fingerprint(): string | null {
    try {
      const stat = statSync(this.stateFile);
      const content = readFileSync(this.stateFile, 'utf-8');
      return `${stat.size}:${createHash('sha256').update(content).digest('hex')}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  private refreshCacheIfChanged(): void {
    const current = this.fingerprint();
    if (current !== this.stateFingerprint) {
      this.inMemoryCache.clear();
      this.stateFingerprint = current;
    }
  }

  getSessionState(sessionId: string): SessionState {
    this.refreshCacheIfChanged();
    // 先检查内存缓存
    if (this.inMemoryCache.has(sessionId)) {
      return this.inMemoryCache.get(sessionId)!;
    }

    // 从文件加载
    const allStates = this.loadAllSessionStates();
    let state = allStates[sessionId];

    if (!state) {
      state = this.mutateSessionState(sessionId, () => undefined);
    }

    // 更新最后活动时间
    state.lastActivity = Date.now();
    this.inMemoryCache.set(sessionId, state);

    return state;
  }

  private mutateSessionState(sessionId: string, mutate: (state: SessionState) => void): SessionState {
    return withFileLock(this.stateFile, () => {
      const allStates = this.loadAllSessionStates();
      const state = allStates[sessionId] || this.createInitialState(sessionId);
      mutate(state);
      state.lastActivity = Date.now();
      state.revision = (state.revision ?? 0) + 1;
      allStates[sessionId] = state;
      atomicWriteFileSync(this.stateFile, JSON.stringify(allStates, null, 2));
      this.stateFingerprint = this.fingerprint();
      this.inMemoryCache.set(sessionId, state);
      return state;
    });
  }

  /**
   * 保存会话状态
   */
  saveSessionState(state: SessionState): void {
    withFileLock(this.stateFile, () => {
      const allStates = this.loadAllSessionStates();
      const current = allStates[state.sessionId];
      const expectedRevision = state.revision ?? 0;
      if (current && (current.revision ?? 0) !== expectedRevision) {
        throw new StateConflictError(`PUAX_STATE_CONFLICT: ${state.sessionId} revision ${expectedRevision} 已过期`);
      }
      if (!current && expectedRevision > 0) {
        throw new StateConflictError(`PUAX_STATE_CONFLICT: ${state.sessionId} 已被清除`);
      }
      state.lastActivity = Date.now();
      state.revision = expectedRevision + 1;
      allStates[state.sessionId] = state;
      atomicWriteFileSync(this.stateFile, JSON.stringify(allStates, null, 2));
      this.stateFingerprint = this.fingerprint();
      this.inMemoryCache.set(state.sessionId, state);
    });
  }

  /**
   * 更新会话状态
   */
  updateSessionState(sessionId: string, updates: Partial<SessionState>): void {
    this.mutateSessionState(sessionId, state => Object.assign(state, updates));
  }

  stopSession(sessionId: string): SessionState {
    const state = this.getSessionState(sessionId);
    if (state.lifecycle === 'stopped') return state;
    this.mutateSessionState(sessionId, current => {
      current.lifecycle = 'stopped';
      current.stoppedAt = new Date().toISOString();
    });
    return this.getSessionState(sessionId);
  }

  resumeSession(sessionId: string): SessionState {
    const state = this.getSessionState(sessionId);
    if (state.lifecycle === 'expired') throw new Error(`PUAX_SESSION_EXPIRED: ${sessionId}`);
    if (state.lifecycle === 'active') return state;
    this.mutateSessionState(sessionId, current => {
      current.lifecycle = 'active';
      delete current.stoppedAt;
    });
    return this.getSessionState(sessionId);
  }

  restoreSessionState(snapshot: SessionState): SessionState {
    return withFileLock(this.stateFile, () => {
      const allStates = this.loadAllSessionStates();
      const currentRevision = allStates[snapshot.sessionId]?.revision ?? snapshot.revision;
      const restored: SessionState = { ...snapshot, revision: currentRevision + 1, lastActivity: Date.now() };
      allStates[snapshot.sessionId] = restored;
      atomicWriteFileSync(this.stateFile, JSON.stringify(allStates, null, 2));
      this.stateFingerprint = this.fingerprint();
      this.inMemoryCache.set(snapshot.sessionId, restored);
      return restored;
    });
  }

  /**
   * 清除会话状态
   */
  clearSessionState(sessionId: string): void {
    this.inMemoryCache.delete(sessionId);
    const allStates = this.loadAllSessionStates();
    delete allStates[sessionId];

    try {
      atomicWriteFileSync(this.stateFile, JSON.stringify(allStates, null, 2));
      this.stateFingerprint = this.fingerprint();
    } catch (error) {
      logger.error('[StateManager] Failed to clear session state:', error);
    }
  }

  private createInitialState(sessionId: string): SessionState {
    return {
      sessionId,
      revision: 0,
      lifecycle: 'active',
      startTime: Date.now(),
      lastActivity: Date.now(),
      pressureLevel: 0,
      failureCount: 0,
      triggerCount: 0,
      methodologyHistory: [],
      triedApproaches: [],
      excludedPossibilities: [],
      peakPressureLevel: 0,
    };
  }

  /** 合并旧版会话状态（缺字段时补默认值） */
  private normalizeState(raw: Partial<SessionState> & { sessionId: string }): SessionState {
    const base = this.createInitialState(raw.sessionId);
    return {
      ...base,
      ...raw,
      triedApproaches: raw.triedApproaches ?? [],
      excludedPossibilities: raw.excludedPossibilities ?? [],
      methodologyHistory: raw.methodologyHistory ?? [],
      peakPressureLevel: raw.peakPressureLevel ?? raw.pressureLevel ?? 0,
    };
  }

  private loadAllSessionStates(): Record<string, SessionState> {
    const raw = readJsonFile<Record<string, Partial<SessionState> & { sessionId: string }>>(this.stateFile) || {};
    const normalized: Record<string, SessionState> = {};
    for (const [id, state] of Object.entries(raw)) {
      normalized[id] = this.normalizeState({ ...state, sessionId: id });
    }
    return normalized;
  }

  // ============================================================================
  // 失败计数管理
  // ============================================================================

  /**
   * 记录失败
   */
  recordFailure(sessionId: string, errorMessage: string, toolName?: string): number {
    const state = this.mutateSessionState(sessionId, current => {
      current.failureCount++;
      current.lastFailureAt = Date.now();
    });

    withFileLock(this.failureFile, () => {
      const failures = this.loadFailures();
      failures.push({
        timestamp: Date.now(),
        sessionId,
        errorMessage,
        toolName
      });
      atomicWriteFileSync(this.failureFile, JSON.stringify(failures.slice(-100), null, 2));
    });

    return state.failureCount;
  }

  /**
   * 获取失败计数
   */
  getFailureCount(sessionId: string): number {
    return this.getSessionState(sessionId).failureCount;
  }

  /**
   * 重置失败计数
   */
  resetFailureCount(sessionId: string): void {
    this.updateSessionState(sessionId, { failureCount: 0 });
  }

  /**
   * 记录成功（可选：重置失败计数）
   */
  recordSuccess(sessionId: string, resetFailures: boolean = true): void {
    if (resetFailures) {
      this.resetFailureCount(sessionId);
    }
  }

  private loadFailures(): FailureRecord[] {
    return readJsonFile<FailureRecord[]>(this.failureFile) || [];
  }

  // ============================================================================
  // 触发记录管理
  // ============================================================================

  /**
   * 记录触发事件
   */
  recordTrigger(sessionId: string, triggerType: string, confidence: number, roleId: string, pressureLevel: number): void {
    this.mutateSessionState(sessionId, current => {
      current.triggerCount++;
      current.lastTriggerTime = Date.now();
    });

    withFileLock(this.triggerFile, () => {
      const triggers = this.loadTriggers();
      triggers.push({
        timestamp: Date.now(),
        sessionId,
        triggerType,
        confidence,
        roleId,
        pressureLevel
      });
      atomicWriteFileSync(this.triggerFile, JSON.stringify(triggers.slice(-200), null, 2));
    });
  }

  /**
   * 获取触发历史
   */
  getTriggerHistory(sessionId: string): TriggerRecord[] {
    const triggers = this.loadTriggers();
    return triggers.filter(t => t.sessionId === sessionId);
  }

  private loadTriggers(): TriggerRecord[] {
    return readJsonFile<TriggerRecord[]>(this.triggerFile) || [];
  }

  // ============================================================================
  // 构建日志管理 (Builder Journal)
  // ============================================================================

  /**
   * 更新推理状态（Compaction 保护）
   */
  updateReasoningState(sessionId: string, updates: {
    triedApproaches?: string[];
    excludedPossibilities?: string[];
    nextHypothesis?: string;
    activeTask?: string;
  }): void {
    const state = this.getSessionState(sessionId);
    if (updates.triedApproaches) {
      state.triedApproaches = [...new Set([...state.triedApproaches, ...updates.triedApproaches])].slice(-20);
    }
    if (updates.excludedPossibilities) {
      state.excludedPossibilities = [...new Set([...state.excludedPossibilities, ...updates.excludedPossibilities])].slice(-20);
    }
    if (updates.nextHypothesis !== undefined) state.nextHypothesis = updates.nextHypothesis;
    if (updates.activeTask !== undefined) state.activeTask = updates.activeTask;
    state.lastCheckpointTime = Date.now();
    this.saveSessionState(state);
    this.writeBuilderJournal(sessionId, {
      pressureLevel: state.pressureLevel,
      failureCount: state.failureCount,
      currentFlavor: state.currentFlavor,
      activeTask: state.activeTask,
      triedApproaches: state.triedApproaches,
      excludedPossibilities: state.excludedPossibilities,
      nextHypothesis: state.nextHypothesis,
    });
  }

  /**
   * 检测 <2h 断点并返回恢复上下文
   */
  getCompactionRestoreContext(sessionId: string, maxAgeHours: number = 2): {
    should_restore: boolean;
    context: string | null;
    elapsed_minutes: number;
  } {
    const state = this.getSessionState(sessionId);
    const elapsed = Date.now() - state.lastActivity;
    const maxAge = maxAgeHours * 60 * 60 * 1000;
    const shouldRestore = elapsed < maxAge && (
      state.failureCount > 0
      || state.pressureLevel > 0
      || state.triedApproaches.length > 0
    );

    if (!shouldRestore) {
      return { should_restore: false, context: null, elapsed_minutes: Math.round(elapsed / 60000) };
    }

    const lines = [
      '## [PUAX 断点恢复]',
      `压力等级: L${state.pressureLevel}（峰值 L${state.peakPressureLevel}）`,
      `失败计数: ${state.failureCount}`,
      state.activeTask ? `当前任务: ${state.activeTask}` : '',
      state.triedApproaches.length ? `已尝试: ${state.triedApproaches.join('；')}` : '',
      state.excludedPossibilities.length ? `已排除: ${state.excludedPossibilities.join('；')}` : '',
      state.nextHypothesis ? `下一假设: ${state.nextHypothesis}` : '',
    ].filter(Boolean);

    return {
      should_restore: true,
      context: lines.join('\n'),
      elapsed_minutes: Math.round(elapsed / 60000),
    };
  }

  writeBuilderJournal(sessionId: string, entry: {
    pressureLevel: number;
    failureCount: number;
    currentFlavor?: string;
    activeTask?: string;
    triedApproaches?: string[];
    excludedPossibilities?: string[];
    nextHypothesis?: string;
    keyContext?: string;
  }): void {
    const timestamp = new Date().toISOString();
    const content = `
## Checkpoint - ${timestamp}

**Session:** ${sessionId}  
**Pressure Level:** L${entry.pressureLevel}  
**Failure Count:** ${entry.failureCount}  
**Current Flavor:** ${entry.currentFlavor || 'N/A'}

### Active Task
${entry.activeTask || 'N/A'}

### Tried Approaches
${entry.triedApproaches?.map(a => `- ${a}`).join('\n') || '- None recorded'}

### Excluded Possibilities
${entry.excludedPossibilities?.map(e => `- ${e}`).join('\n') || '- None recorded'}

### Next Hypothesis
${entry.nextHypothesis || 'N/A'}

### Key Context
${entry.keyContext || 'N/A'}

---
`;

    try {
      appendFileSync(this.journalFile, content);
    } catch (error) {
      logger.error('[StateManager] Failed to write builder journal:', error);
    }
  }

  /**
   * 读取构建日志
   */
  readBuilderJournal(): string {
    try {
      if (existsSync(this.journalFile)) {
        return readFileSync(this.journalFile, 'utf-8');
      }
    } catch (error) {
      logger.error('[StateManager] Failed to read builder journal:', error);
    }
    return '';
  }

  // ============================================================================
  // 反馈收集
  // ============================================================================

  /**
   * 记录反馈
   */
  recordFeedback(sessionId: string, feedback: {
    pressureLevel: number;
    rating: number;
    success: boolean;
    comments?: string;
  }): void {
    const records = this.loadFeedback();
    records.push({
      timestamp: Date.now(),
      sessionId,
      ...feedback
    });

    try {
      atomicWriteFileSync(this.feedbackFile, JSON.stringify(records, null, 2));
    } catch (error) {
      logger.error('[StateManager] Failed to save feedback:', error);
    }
  }

  /**
   * 获取反馈历史
   */
  getFeedbackHistory(sessionId?: string): FeedbackRecord[] {
    const records = this.loadFeedback();
    if (sessionId) {
      return records.filter(r => r.sessionId === sessionId);
    }
    return records;
  }

  private loadFeedback(): FeedbackRecord[] {
    return readJsonFile<FeedbackRecord[]>(this.feedbackFile) || [];
  }

  // ============================================================================
  // 压力等级管理
  // ============================================================================

  /**
   * 获取当前压力等级
   */
  getPressureLevel(sessionId: string): number {
    return this.getSessionState(sessionId).pressureLevel;
  }

  /**
   * 设置压力等级
   */
  setPressureLevel(sessionId: string, level: number): void {
    const state = this.getSessionState(sessionId);
    const clamped = Math.max(0, Math.min(4, level));
    const peak = Math.max(state.peakPressureLevel, clamped);
    this.updateSessionState(sessionId, { pressureLevel: clamped, peakPressureLevel: peak });
  }

  /**
   * 升级压力等级
   */
  escalatePressure(sessionId: string): number {
    const state = this.getSessionState(sessionId);
    const newLevel = Math.min(4, state.pressureLevel + 1);
    this.updateSessionState(sessionId, { pressureLevel: newLevel });
    return newLevel;
  }

  /**
   * 降级压力等级
   */
  deescalatePressure(sessionId: string): number {
    const state = this.getSessionState(sessionId);
    const newLevel = Math.max(0, state.pressureLevel - 1);
    this.updateSessionState(sessionId, { pressureLevel: newLevel });
    return newLevel;
  }

  // ============================================================================
  // 统计信息
  // ============================================================================

  /**
   * 获取所有活跃会话
   */
  getActiveSessions(): string[] {
    const allStates = this.loadAllSessionStates();
    const now = Date.now();
    const oneHour = 60 * 60 * 1000;

    return Object.values(allStates)
      .filter(s => now - s.lastActivity < oneHour)
      .map(s => s.sessionId);
  }

  /**
   * 获取全局统计
   */
  getGlobalStats(): {
    totalSessions: number;
    totalTriggers: number;
    totalFailures: number;
    averagePressureLevel: number;
    successRate: number;
  } {
    const allStates = Object.values(this.loadAllSessionStates());
    const feedbacks = this.loadFeedback();

    const totalSessions = allStates.length;
    const totalTriggers = allStates.reduce((sum, s) => sum + s.triggerCount, 0);
    const totalFailures = allStates.reduce((sum, s) => sum + s.failureCount, 0);
    const averagePressureLevel = totalSessions > 0
      ? allStates.reduce((sum, s) => sum + s.pressureLevel, 0) / totalSessions
      : 0;

    const successfulSessions = feedbacks.filter(f => f.success).length;
    const successRate = feedbacks.length > 0
      ? successfulSessions / feedbacks.length
      : 0;

    return {
      totalSessions,
      totalTriggers,
      totalFailures,
      averagePressureLevel,
      successRate
    };
  }

  // ============================================================================
  // 清理方法
  // ============================================================================

  /**
   * 清理过期会话（默认7天）
   */
  cleanupExpiredSessions(maxAgeDays: number = 7): number {
    const allStates = this.loadAllSessionStates();
    const now = Date.now();
    const maxAge = maxAgeDays * 24 * 60 * 60 * 1000;
    let cleaned = 0;

    for (const [sessionId, state] of Object.entries(allStates)) {
      if (now - state.lastActivity > maxAge) {
        delete allStates[sessionId];
        this.inMemoryCache.delete(sessionId);
        cleaned++;
      }
    }

    try {
      atomicWriteFileSync(this.stateFile, JSON.stringify(allStates, null, 2));
      this.stateFingerprint = this.fingerprint();
    } catch (error) {
      logger.error('[StateManager] Failed to cleanup sessions:', error);
    }

    return cleaned;
  }
}

// 导出单例
export const stateManager = new StateManager();
export default stateManager;
