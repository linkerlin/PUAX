/**
 * PUAX 夜梦巩固引擎（Offline Consolidation Dreaming / Sleep-time Compute）。
 *
 * 双层调度（见 梦的演进.md v1.1）：
 * - Layer A（零 LLM 确定性轻巩固）：挂载 Stop / PreCompact Hook 自动触发，毫秒级且永不抛异常中断宿主；
 * - Layer B（深度夜梦巩固流水线）：坐忘 → 庖丁 → 齐物 → 秋水 → 薪火，
 *   支持共享游标增量回放、salience 加权、Second-Pass 断链修复、预算硬顶与 state-migration SHA-256 回滚；
 * - Adaptive Steering：强模型释放显著性自主权（禁施「只记失败」窄规则）；弱模型挂载先读+先验脚手架；
 * - Meta-Dreaming：dream-policy.md 草案须经确认方可生效，防元指令静默漂移。
 */

import { existsSync, readFileSync, openSync, writeSync, closeSync, statSync, unlinkSync } from 'fs';
import { join } from 'path';
import { randomBytes } from 'crypto';
import { atomicWriteFileSync } from '../utils/atomic-write.js';
import { withFileLock } from '../utils/file-lock.js';
import { createStateBackup, restoreStateBackup } from './state-migration.js';
import { tokenize } from './text-similarity.js';
import {
  MemoryStore,
  memoryStore as defaultMemoryStore,
  normalizeScope,
  type ConsolidationLogEntry,
  type SalienceTag,
  type TranscriptEntry,
} from './memory-store.js';
import {
  MemoryWiki,
  sanitizeEntitySlug,
  type BorgesGuardReport,
  type CompiledL3Index,
} from './memory-wiki.js';

export type NightDreamPass = 'all' | 'correct' | 'wiki' | 'promote';

export interface LayerAConsolidationInput {
  scope?: string;
  session_id: string;
  event: 'Stop' | 'PreCompact';
  summary?: string;
  salience_tags?: SalienceTag[];
  current_code_revision?: string;
  current_contract_revision?: number;
  candidate_ttl_ms?: number;
  store?: MemoryStore;
  wiki?: MemoryWiki;
}

export interface LayerAConsolidationResult {
  ok: boolean;
  skipped?: boolean;
  pass_id: string;
  transcript_seq?: number;
  demoted_notes: string[];
  stale_candidates: string[];
  borges_guard?: BorgesGuardReport;
  l3_index?: Pick<CompiledL3Index, 'lines' | 'bytes' | 'included_note_ids' | 'excluded_unverified_count'>;
  error?: string;
}

export interface CustomConsolidationCorrection {
  note_id: string;
  corrected_rule: string;
  evidence_transcript_id: string;
  reason?: string;
}

export interface NightDreamOptions {
  scope?: string;
  pass?: NightDreamPass;
  dryRun?: boolean;
  budgetTokens?: number;
  modelTier?: 'strong' | 'standard';
  candidateTtlMs?: number;
  currentCodeRevision?: string;
  currentContractRevision?: number;
  store?: MemoryStore;
  wiki?: MemoryWiki;
  customConsolidator?: (context: {
    scope: string;
    weightedTranscripts: TranscriptEntry[];
    policy: string;
    steering: string;
  }) => Promise<{ corrections?: CustomConsolidationCorrection[]; tokensUsed?: number }> | { corrections?: CustomConsolidationCorrection[]; tokensUsed?: number };
}

export interface NightDreamResult {
  ok: boolean;
  pass_id: string;
  scope: string;
  pass: NightDreamPass;
  dry_run: boolean;
  rolled_back: boolean;
  backup_id?: string;
  cursor_before: number;
  cursor_after: number;
  digested_count: number;
  weighted_top_ids: string[];
  pruned_stale: string[];
  corrected_notes: Array<{ old_note_id: string; status: string; new_note_id?: string; evidence_ref: string }>;
  merged_wiki_pairs: Array<{ kept: string; merged: string }>;
  repaired_links: Array<{ from: string; old_target: string; new_target: string }>;
  wiki_pages_updated: string[];
  demoted_notes: string[];
  borges_guard: BorgesGuardReport;
  l3_index: CompiledL3Index;
  tokens_used: number;
  error?: string;
}

export interface MemoryMetricsSnapshot {
  updated_at: string;
  scope: string;
  l0_bytes: number;
  l1_note_counts: Record<string, number>;
  borges_guard: BorgesGuardReport;
  l3_lines: number;
  l3_bytes: number;
  last_cursor: number;
  consolidated_sessions: number;
}

const DEFAULT_CANDIDATE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const activeConsolidations = new Set<string>();

function newPassId(layer: 'A' | 'B'): string {
  return `dream-${layer.toLowerCase()}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf-8') / 3));
}

function jaccardTokens(a: string, b: string): number {
  const sa = new Set(tokenize(a));
  const sb = new Set(tokenize(b));
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  const union = sa.size + sb.size - inter;
  return union === 0 ? 0 : inter / union;
}

function writeMetrics(scope: string, store: MemoryStore, wiki: MemoryWiki, guard: BorgesGuardReport, l3: CompiledL3Index): MemoryMetricsSnapshot {
  const counts: Record<string, number> = {};
  for (const note of store.listNotes(scope)) {
    counts[note.status] = (counts[note.status] || 0) + 1;
  }
  const snapshot: MemoryMetricsSnapshot = {
    updated_at: new Date().toISOString(),
    scope: normalizeScope(scope),
    l0_bytes: store.getL0Bytes(scope),
    l1_note_counts: counts,
    borges_guard: guard,
    l3_lines: l3.lines,
    l3_bytes: l3.bytes,
    last_cursor: store.getLastConsolidationCursor(scope),
    consolidated_sessions: store.getConsolidatedSessionCount(scope),
  };
  const file = join(store.ensureScopeDirs(scope).metaDir, 'metrics.json');
  withFileLock(file, () => atomicWriteFileSync(file, JSON.stringify(snapshot, null, 2)));
  return snapshot;
}

export function readMemoryMetrics(scope = 'global', storeOverride?: MemoryStore): MemoryMetricsSnapshot | null {
  const store = storeOverride || defaultMemoryStore;
  const file = join(store.ensureScopeDirs(scope).metaDir, 'metrics.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf-8')) as MemoryMetricsSnapshot;
  } catch {
    return null;
  }
}

export function isConsolidationActive(scope?: string): boolean {
  if (!scope) return activeConsolidations.size > 0;
  return activeConsolidations.has(normalizeScope(scope));
}

function consolidationLockPath(scope: string, store: MemoryStore): string {
  return join(store.ensureScopeDirs(scope).metaDir, 'consolidate.lock');
}

function isStaleConsolidationLock(lockFile: string): boolean {
  try {
    if (Date.now() - statSync(lockFile).mtimeMs > 30000) return true;
    const firstLine = readFileSync(lockFile, 'utf-8').split(/\r?\n/)[0]?.trim() || '';
    const owner = Number(firstLine);
    if (!Number.isInteger(owner) || owner <= 0) return false;
    try {
      process.kill(owner, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'EPERM';
    }
  } catch {
    return false;
  }
}

export function isConsolidationLocked(scope: string, storeOverride?: MemoryStore): boolean {
  const store = storeOverride || defaultMemoryStore;
  const normalized = normalizeScope(scope);
  const lockKey = `${store.getBaseDir()}::${normalized}`;
  if (activeConsolidations.has(lockKey)) return true;
  const lockFile = consolidationLockPath(normalized, store);
  if (!existsSync(lockFile)) return false;
  if (isStaleConsolidationLock(lockFile)) {
    try {
      unlinkSync(lockFile);
    } catch {
      // 锁可能正被持有者释放
    }
    return false;
  }
  return true;
}

function acquireCrossProcessLock(lockFile: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockFile, 'wx');
      writeSync(fd, `${process.pid}\n${Date.now()}`);
      closeSync(fd);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') {
        if (attempt === 0 && isStaleConsolidationLock(lockFile)) {
          try {
            unlinkSync(lockFile);
            continue;
          } catch {
            return false;
          }
        }
        return false;
      }
      throw error;
    }
  }
  return false;
}

function releaseCrossProcessLock(lockFile: string): void {
  try {
    if (existsSync(lockFile)) unlinkSync(lockFile);
  } catch {
    // 忽略释放瞬态竞争
  }
}

/**
 * 自适应引导策略（Adaptive Steering）：
 * - 强模型：告知记忆用途与底线（禁存易失状态、禁混未验假设），释放显著性自主权，绝不强加「只记失败」类窄规则；
 * - 标准/弱模型或低命中率：挂载显式脚手架（先查记忆 + 假设必验）。
 */
export function buildMemorySteeringPrompt(options: {
  modelTier?: 'strong' | 'standard';
  recentMemoryHitRate?: number;
}): string {
  const needsScaffold = options.modelTier === 'standard'
    || (typeof options.recentMemoryHitRate === 'number' && options.recentMemoryHitRate < 0.5);

  if (!needsScaffold) {
    return [
      '[PUAX-MEMORY-STEERING:AUTONOMOUS]',
      '记忆用于帮助未来会话避免重复试错、复用已验证模式与跨模块结构。',
      '请自主判断显著性，可维护精炼的自写记忆规则。',
      '底线：不记录屏幕上可随时读出的易失瞬时状态；不将未经受信验证之假设冒充事实。',
    ].join('\n');
  }

  return [
    '[PUAX-MEMORY-STEERING:SCAFFOLD]',
    '1. 行动前先查阅 L3 MEMORY_INDEX.md 或调用 puax_search_memory 检索既有规则与陷阱。',
    '2. 提出假设后必须绑定可证伪验证；未持 active 凭证者仅作 candidate / agent_checked。',
    '3. 记录经验时尽量写全四要素：规则、成立依据、适用预测与踩坑警告。',
  ].join('\n');
}

// ============================================================================
// Meta-Dreaming: 目标导向元指令（提案与审批分离，防静默漂移）
// ============================================================================

const DEFAULT_DREAM_POLICY = `# PUAX 夜梦巩固元指令（dream-policy）

- 核心目标：从已验证证据与 L0 地面真值中提炼高信噪比、跨会话可复用之经验。
- 并发纪律：严禁多个写者并发覆写共享汇总表；坚持单实体单页（L2/wiki/<entity>.md）。
- 引证纪律：关键契约、API 约束与报错原文须保留逐字引证与来源锚点。
- 安全底线：未经受信执行器验证之假设永不得晋升入 L3 MEMORY_INDEX.md。
`;

export function readDreamPolicy(scope = 'global', storeOverride?: MemoryStore): string {
  const store = storeOverride || defaultMemoryStore;
  const file = join(store.ensureScopeDirs(scope).metaDir, 'dream-policy.md');
  if (!existsSync(file)) return DEFAULT_DREAM_POLICY;
  return readFileSync(file, 'utf-8');
}

export function proposeDreamPolicyRevision(
  scope: string,
  rationale: string,
  draftContent: string,
  storeOverride?: MemoryStore,
): { pendingPath: string; applied: false } {
  const store = storeOverride || defaultMemoryStore;
  const metaDir = store.ensureScopeDirs(scope).metaDir;
  const pendingPath = join(metaDir, 'dream-policy.pending.md');
  const payload = [
    `<!-- rationale: ${rationale.replace(/\n/g, ' ')} -->`,
    `<!-- proposed_at: ${new Date().toISOString()} -->`,
    '',
    draftContent.trim(),
    '',
  ].join('\n');
  withFileLock(pendingPath, () => atomicWriteFileSync(pendingPath, payload));
  return { pendingPath, applied: false };
}

export function approveDreamPolicyRevision(
  scope: string,
  storeOverride?: MemoryStore,
): { applied: boolean; policyPath: string } {
  const store = storeOverride || defaultMemoryStore;
  const metaDir = store.ensureScopeDirs(scope).metaDir;
  const pendingPath = join(metaDir, 'dream-policy.pending.md');
  const policyPath = join(metaDir, 'dream-policy.md');
  if (!existsSync(pendingPath)) {
    throw new Error(`PUAX_DREAM_POLICY_PENDING_NOT_FOUND: ${pendingPath}`);
  }
  const content = readFileSync(pendingPath, 'utf-8');
  withFileLock(policyPath, () => atomicWriteFileSync(policyPath, content));
  return { applied: true, policyPath };
}

// ============================================================================
// Layer A: 零 LLM 确定性轻巩固（毫秒级，永不抛异常中断宿主）
// ============================================================================

export function runLayerAConsolidation(input: LayerAConsolidationInput): LayerAConsolidationResult {
  const store = input.store || defaultMemoryStore;
  const wiki = input.wiki || new MemoryWiki(store);
  const scope = normalizeScope(input.scope || 'global');
  const passId = newPassId('A');
  const lockKey = `${store.getBaseDir()}::${scope}`;

  if (activeConsolidations.has(lockKey)) {
    return {
      ok: true,
      skipped: true,
      pass_id: passId,
      demoted_notes: [],
      stale_candidates: [],
    };
  }

  activeConsolidations.add(lockKey);
  try {
    let transcriptSeq: number | undefined;
    if (input.summary?.trim()) {
      const tr = store.appendTranscript(scope, {
        session_id: input.session_id,
        event: input.event,
        summary: input.summary,
        salience_tags: input.salience_tags,
      });
      transcriptSeq = tr.seq;
    }

    const demotedNotes = store.syncCredentialFreshness(scope, {
      code_revision: input.current_code_revision,
      contract_revision: input.current_contract_revision,
    });

    const ttlMs = input.candidate_ttl_ms ?? DEFAULT_CANDIDATE_TTL_MS;
    const now = Date.now();
    const staleCandidates: string[] = [];
    for (const note of store.listNotes(scope, { status: ['candidate', 'agent_checked'] })) {
      const age = now - new Date(note.updated_at).getTime();
      if (Number.isFinite(age) && age > ttlMs) {
        store.saveNote(scope, { ...note, status: 'stale' }, note.revision);
        staleCandidates.push(note.note_id);
      }
    }

    const borgesGuard = wiki.evaluateBorgesGuard(scope, store);
    const l3 = wiki.compileInjectedIndex(scope, store, {
      code_revision: input.current_code_revision,
      contract_revision: input.current_contract_revision,
    });
    writeMetrics(scope, store, wiki, borgesGuard, l3);

    return {
      ok: true,
      pass_id: passId,
      transcript_seq: transcriptSeq,
      demoted_notes: demotedNotes,
      stale_candidates: staleCandidates,
      borges_guard: borgesGuard,
      l3_index: {
        lines: l3.lines,
        bytes: l3.bytes,
        included_note_ids: l3.included_note_ids,
        excluded_unverified_count: l3.excluded_unverified_count,
      },
    };
  } catch (err) {
    return {
      ok: false,
      pass_id: passId,
      demoted_notes: [],
      stale_candidates: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    activeConsolidations.delete(lockKey);
  }
}

// ============================================================================
// Layer B: 深度夜梦巩固（坐忘 → 庖丁 → 齐物 → 秋水 → 薪火）
// ============================================================================

export async function runNightDreamConsolidation(options: NightDreamOptions = {}): Promise<NightDreamResult> {
  const store = options.store || defaultMemoryStore;
  const wiki = options.wiki || new MemoryWiki(store);
  const scope = normalizeScope(options.scope || 'global');
  const pass: NightDreamPass = options.pass || 'all';
  const dryRun = options.dryRun === true;
  const passId = newPassId('B');
  const lockKey = `${store.getBaseDir()}::${scope}`;

  const lockFile = consolidationLockPath(scope, store);
  if (activeConsolidations.has(lockKey) || !acquireCrossProcessLock(lockFile)) {
    throw new Error(`PUAX_DREAM_REENTRY_BLOCKED: 作用域 ${scope} 正在巩固中，禁止梦中套梦`);
  }

  activeConsolidations.add(lockKey);
  const cursorBefore = store.getLastConsolidationCursor(scope);
  const baseDir = store.getBaseDir();
  const backup = !dryRun ? createStateBackup(baseDir) : undefined;

  const prunedStale: string[] = [];
  const correctedNotes: NightDreamResult['corrected_notes'] = [];
  const mergedWikiPairs: NightDreamResult['merged_wiki_pairs'] = [];
  const repairedLinks: NightDreamResult['repaired_links'] = [];
  const wikiPagesUpdated: string[] = [];
  let demotedNotes: string[] = [];
  let tokensUsed = 0;

  try {
    const weightedTranscripts = store.readTranscriptsSince(scope, cursorBefore, { weighted: true });
    const cursorAfter = weightedTranscripts.length > 0
      ? Math.max(...weightedTranscripts.map(t => t.seq))
      : cursorBefore;
    const digestedSessions = [...new Set(weightedTranscripts.map(t => t.session_id))];
    const weightedTopIds = weightedTranscripts.slice(0, 10).map(t => t.id);

    // 预算检查辅助
    const checkBudget = (delta: number) => {
      tokensUsed += delta;
      if (options.budgetTokens !== undefined && tokensUsed > options.budgetTokens) {
        throw new Error(`PUAX_DREAM_BUDGET_EXCEEDED: 消耗 ${tokensUsed} > 预算 ${options.budgetTokens}`);
      }
    };

    checkBudget(estimateTokens(weightedTranscripts.map(t => t.summary).join('\n')));

    // ── 1. 坐忘（dream-zuowang）：清理过期未验草稿 ──
    if (pass === 'all' || pass === 'correct') {
      const ttlMs = options.candidateTtlMs ?? DEFAULT_CANDIDATE_TTL_MS;
      const now = Date.now();
      for (const note of store.listNotes(scope, { status: ['candidate', 'agent_checked'] })) {
        const age = now - new Date(note.updated_at).getTime();
        if (Number.isFinite(age) && age > ttlMs) {
          prunedStale.push(note.note_id);
          if (!dryRun) {
            store.saveNote(scope, { ...note, status: 'stale' }, note.revision);
          }
        }
      }
    }

    // ── 2. 庖丁（dream-paoding）：对照 L0 Transcript 纠错（加权回放） ──
    if (pass === 'all' || pass === 'correct') {
      const transcriptById = new Map(weightedTranscripts.map(t => [t.id, t]));
      const policy = readDreamPolicy(scope, store);
      const steering = buildMemorySteeringPrompt({ modelTier: options.modelTier || 'strong' });

      // 确定性矛盾/纠偏检测：显式 corrects_note_id 或带 contradiction / user_correction 标签
      for (const tr of weightedTranscripts) {
        if (!tr.corrects_note_id) continue;
        const target = store.getNote(scope, tr.corrects_note_id);
        if (!target || target.status === 'superseded') continue;

        const isTrustedEvidence = tr.salience_tags.includes('contradiction')
          || tr.salience_tags.includes('user_correction')
          || Boolean(tr.evidence_ref);
        if (!isTrustedEvidence) continue;

        if (!dryRun) {
          // 旧错记标为 disputed（若证据来源含新纠偏摘要则记为 superseded 并产出待验纠偏笔记，绝不绕过受信凭证）
          const hasCorrectionText = Boolean(tr.summary.trim());
          const newStatus = hasCorrectionText ? 'superseded' : 'disputed';
          let newNoteId: string | undefined;
          if (hasCorrectionText) {
            // 新纠偏规则未经独立受信验证，严禁盗用旧笔记的 active credential_id；一律置 disputed 待重验
            const replacement = store.saveNote(scope, {
              status: 'disputed',
              kind: target.kind,
              volatility: target.volatility,
              prediction: target.prediction,
              rule: tr.summary.replace(/^纠错[:：]\s*/i, '').trim() || tr.summary,
              evidence_basis: [`l0:${tr.id}`, ...(tr.evidence_ref ? [tr.evidence_ref] : [])],
              salience_tags: ['user_correction'],
              entities: target.entities,
            });
            newNoteId = replacement.note_id;
          }
          store.saveNote(scope, {
            ...target,
            status: newStatus,
            superseded_by: newNoteId,
            trap_warning: `被 L0 ${tr.id} 纠偏: ${tr.summary.slice(0, 120)}`,
          }, target.revision);
          correctedNotes.push({
            old_note_id: target.note_id,
            status: newStatus,
            new_note_id: newNoteId,
            evidence_ref: `l0:${tr.id}`,
          });
        } else {
          correctedNotes.push({
            old_note_id: target.note_id,
            status: 'would_correct',
            evidence_ref: `l0:${tr.id}`,
          });
        }
      }

      // 可选 LLM 深度纠错回调（必须锚定真实 L0 transcript_id）
      if (options.customConsolidator) {
        const res = await options.customConsolidator({ scope, weightedTranscripts, policy, steering });
        checkBudget(res.tokensUsed ?? 0);
        for (const corr of res.corrections || []) {
          const evidence = transcriptById.get(corr.evidence_transcript_id);
          if (!evidence) continue; // 无 L0 Ground Truth 锚定则拒收（INV-DREAM-2）
          const target = store.getNote(scope, corr.note_id);
          if (!target) continue;
          if (!dryRun) {
            const replacement = store.saveNote(scope, {
              status: 'disputed',
              kind: target.kind,
              volatility: target.volatility,
              prediction: target.prediction,
              rule: corr.corrected_rule,
              evidence_basis: [`l0:${evidence.id}`],
              salience_tags: ['contradiction'],
              entities: target.entities,
            });
            store.saveNote(scope, {
              ...target,
              status: 'superseded',
              superseded_by: replacement.note_id,
              trap_warning: corr.reason || `被 L0 ${evidence.id} 纠偏`,
            }, target.revision);
            correctedNotes.push({
              old_note_id: target.note_id,
              status: 'superseded',
              new_note_id: replacement.note_id,
              evidence_ref: `l0:${evidence.id}`,
            });
          }
        }
      }
    }

    // ── 3. 秋水（dream-qiushui）：单实体增量建/更 Wiki 页（字典序加锁） ──
    if (pass === 'all' || pass === 'wiki') {
      const grouped = new Map<string, { quotes: string[]; noteIds: string[]; sources: string[]; summaries: string[] }>();
      for (const note of store.listNotes(scope, { status: ['verified', 'failure_trap'] })) {
        const entities = note.entities.length > 0 ? note.entities : ['general'];
        for (const rawEntity of entities) {
          const slug = sanitizeEntitySlug(rawEntity);
          const bucket = grouped.get(slug) || { quotes: [], noteIds: [], sources: [], summaries: [] };
          const prefix = note.status === 'failure_trap' ? '[陷阱]' : '[已验]';
          bucket.summaries.push(`- ${prefix} ${note.rule}`);
          if (note.trap_warning) bucket.quotes.push(note.trap_warning);
          bucket.noteIds.push(note.note_id);
          bucket.sources.push(...note.evidence_basis);
          grouped.set(slug, bucket);
        }
      }

      const sortedEntities = [...grouped.keys()].sort();
      for (const slug of sortedEntities) {
        const data = grouped.get(slug)!;
        wikiPagesUpdated.push(slug);
        if (!dryRun) {
          const existing = wiki.getPage(scope, slug);
          wiki.upsertEntityPage(scope, {
            entity: slug,
            title: existing?.title || slug,
            summary: data.summaries.join('\n'),
            verbatim_quotes: data.quotes,
            links: existing?.links || [],
            note_ids: data.noteIds,
            sources: data.sources,
          });
        }
      }
    }

    // ── 4. 齐物（dream-qiwu）：高重叠合并 + Second-Pass 断链修复 ──
    if (pass === 'all' || pass === 'wiki') {
      const guardBefore = wiki.evaluateBorgesGuard(scope, store);

      // 4a. 合并高重叠实体页
      const removed = new Set<string>();
      for (const pair of guardBefore.overlapping_pairs) {
        if (removed.has(pair.a) || removed.has(pair.b)) continue;
        const [kept, merged] = [pair.a, pair.b].sort();
        const pKept = wiki.getPage(scope, kept);
        const pMerged = wiki.getPage(scope, merged);
        if (!pKept || !pMerged) continue;
        mergedWikiPairs.push({ kept, merged });
        removed.add(merged);
        if (!dryRun) {
          wiki.upsertEntityPage(scope, {
            entity: kept,
            title: pKept.title,
            summary: `${pKept.summary}\n${pMerged.summary}`,
            verbatim_quotes: [...pKept.verbatim_quotes, ...pMerged.verbatim_quotes],
            links: [...pKept.links, ...pMerged.links].filter(l => l !== merged && l !== kept),
            note_ids: [...pKept.note_ids, ...pMerged.note_ids],
            sources: [...pKept.sources, ...pMerged.sources],
          }, { allowWhenCircuitOpen: true });
          wiki.deleteEntityPage(scope, merged);
        }
      }

      // 4b. Second-Pass 悬空链接修复（重指至语义最接近既有页）
      const allSlugs = wiki.listEntitySlugs(scope);
      for (const orphan of guardBefore.orphan_links) {
        if (allSlugs.length === 0) continue;
        let bestSlug: string | undefined;
        let bestScore = 0;
        for (const candidate of allSlugs) {
          if (candidate === orphan.from) continue;
          const score = Math.max(
            jaccardTokens(orphan.target, candidate),
            candidate.includes(orphan.target) || orphan.target.includes(candidate) ? 0.6 : 0,
          );
          if (score > bestScore) {
            bestScore = score;
            bestSlug = candidate;
          }
        }
        if (bestSlug && bestScore >= 0.35) {
          repairedLinks.push({ from: orphan.from, old_target: orphan.target, new_target: bestSlug });
          if (!dryRun) {
            const page = wiki.getPage(scope, orphan.from);
            if (page) {
              const updatedLinks = [...new Set(page.links.map(l => (l === orphan.target ? bestSlug : l)))];
              wiki.upsertEntityPage(scope, {
                entity: page.entity,
                title: page.title,
                summary: page.summary.replace(new RegExp(`\\[\\[${orphan.target}\\]\\]`, 'gi'), `[[${bestSlug}]]`),
                verbatim_quotes: page.verbatim_quotes,
                links: updatedLinks,
                note_ids: page.note_ids,
                sources: page.sources,
              }, { allowWhenCircuitOpen: true });
            }
          }
        }
      }

      if (!dryRun) wiki.rebuildWikiIndex(scope);
    }

    // ── 5. 薪火（dream-xinhuo）：凭证新鲜度核验 + L3 双硬顶晋升 + 共享进度日志 ──
    if (!dryRun) {
      demotedNotes = store.syncCredentialFreshness(scope, {
        code_revision: options.currentCodeRevision,
        contract_revision: options.currentContractRevision,
      });
    }
    const borgesGuard = wiki.evaluateBorgesGuard(scope, store);
    const l3Index = dryRun
      ? {
          markdown: wiki.readInjectedIndex(scope),
          lines: wiki.readInjectedIndex(scope) ? wiki.readInjectedIndex(scope).trim().split('\n').length : 0,
          bytes: Buffer.byteLength(wiki.readInjectedIndex(scope), 'utf-8'),
          included_note_ids: [],
          excluded_unverified_count: 0,
          truncated_count: 0,
        }
      : wiki.compileInjectedIndex(scope, store, {
          code_revision: options.currentCodeRevision,
          contract_revision: options.currentContractRevision,
        });

    if (!dryRun) {
      const logEntry: ConsolidationLogEntry = {
        pass_id: passId,
        ts: new Date().toISOString(),
        layer: 'B',
        pass_mode: pass,
        last_transcript_cursor: cursorAfter,
        digested_sessions: digestedSessions,
        pending_orphans: borgesGuard.orphan_links.map(o => `${o.from}->${o.target}`),
        notes_corrected: correctedNotes.length,
        notes_promoted: l3Index.included_note_ids.length,
        notes_demoted: demotedNotes.length,
        wiki_pages_updated: wikiPagesUpdated.length,
        dry_run: false,
        summary: `digested=${weightedTranscripts.length}, corrected=${correctedNotes.length}, merged=${mergedWikiPairs.length}, repaired=${repairedLinks.length}, l3=${l3Index.included_note_ids.length}`,
      };
      store.appendConsolidationLog(scope, logEntry);
      writeMetrics(scope, store, wiki, borgesGuard, l3Index);
    }

    return {
      ok: true,
      pass_id: passId,
      scope,
      pass,
      dry_run: dryRun,
      rolled_back: false,
      backup_id: backup?.id,
      cursor_before: cursorBefore,
      cursor_after: cursorAfter,
      digested_count: weightedTranscripts.length,
      weighted_top_ids: weightedTopIds,
      pruned_stale: prunedStale,
      corrected_notes: correctedNotes,
      merged_wiki_pairs: mergedWikiPairs,
      repaired_links: repairedLinks,
      wiki_pages_updated: wikiPagesUpdated,
      demoted_notes: demotedNotes,
      borges_guard: borgesGuard,
      l3_index: l3Index,
      tokens_used: tokensUsed,
    };
  } catch (err) {
    let rolledBack = false;
    if (backup) {
      try {
        restoreStateBackup(backup.id, baseDir, { purgeExtraInSubdirs: ['memory'] });
        rolledBack = true;
      } catch {
        rolledBack = false;
      }
    }
    const emptyGuard = wiki.evaluateBorgesGuard(scope, store);
    return {
      ok: false,
      pass_id: passId,
      scope,
      pass,
      dry_run: dryRun,
      rolled_back: rolledBack,
      backup_id: backup?.id,
      cursor_before: cursorBefore,
      cursor_after: cursorBefore,
      digested_count: 0,
      weighted_top_ids: [],
      pruned_stale: [],
      corrected_notes: [],
      merged_wiki_pairs: [],
      repaired_links: [],
      wiki_pages_updated: [],
      demoted_notes: [],
      borges_guard: emptyGuard,
      l3_index: {
        markdown: '',
        lines: 0,
        bytes: 0,
        included_note_ids: [],
        excluded_unverified_count: 0,
        truncated_count: 0,
      },
      tokens_used: tokensUsed,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    activeConsolidations.delete(lockKey);
    releaseCrossProcessLock(lockFile);
  }
}
