/**
 * PUAX 四层可证明记忆塔 · L0 Transcript / L1 Salient Notes / 共享巩固游标。
 *
 * 契约要点（见 梦的演进.md v1.1）：
 * - 默认 L0 仅记录脱敏结构化摘录；PUAX_MEMORY_FULL_TRANSCRIPT=1 方保留较长原文摘录；
 * - L0 支持化学信号显著性标签（salience_tags / salience_score）与 50 MB 保底淘汰；
 * - L1 严禁落盘 volatility === 'ephemeral' 之瞬时易读状态；
 * - 两段式验真：puax_verify_completion (agent_supplied) 仅推进至 agent_checked（禁入 L3）；
 *   唯有受信执行器（runtime_executed / trusted_attestation）签发 active 凭证方可升格 verified；
 * - 联动 completion-credential.ts evaluateCredential()，凭证失效或 code_revision 变更自动降级 stale；
 * - 锁顺序约定：L0 → L1 → L2(字典序) → L3。
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'fs';
import { join, resolve } from 'path';
import { randomBytes } from 'crypto';
import { getPuaxHome } from '../utils/storage-paths.js';
import { atomicWriteFileSync } from '../utils/atomic-write.js';
import { readJsonFile } from '../utils/json-store.js';
import { withFileLock, StateConflictError } from '../utils/file-lock.js';
import { isPathInside } from '../utils/path-security.js';
import type { EvidenceSource } from './outcome-settlement.js';
import {
  CompletionCredentialStore,
  completionCredentialStore as defaultCredentialStore,
  evaluateCredential,
} from './completion-credential.js';

export type SalienceTag =
  | 'user_correction'
  | 'consecutive_failure'
  | 'trusted_breakthrough'
  | 'dream_verified'
  | 'contradiction';

export type MemoryStatus =
  | 'candidate'
  | 'agent_checked'
  | 'verified'
  | 'disputed'
  | 'stale'
  | 'superseded'
  | 'failure_trap';

export type MemoryKind = 'rule' | 'verified_fact' | 'trap' | 'route_plan' | 'preference';

export type Volatility = 'immutable' | 'slow' | 'fast' | 'ephemeral';

export interface TranscriptEntry {
  id: string;
  seq: number;
  ts: string;
  session_id: string;
  event: string;
  command?: string;
  exit_code?: number;
  file_path?: string;
  summary: string;
  raw_excerpt?: string;
  salience_score: number;
  salience_tags: SalienceTag[];
  evidence_ref?: string;
  corrects_note_id?: string;
}

export interface AppendTranscriptInput {
  session_id: string;
  event: string;
  command?: string;
  exit_code?: number;
  file_path?: string;
  summary: string;
  raw_excerpt?: string;
  salience_score?: number;
  salience_tags?: SalienceTag[];
  evidence_ref?: string;
  corrects_note_id?: string;
  ts?: string;
}

export interface MemoryNote {
  note_id: string;
  scope: string;
  status: MemoryStatus;
  kind: MemoryKind;
  volatility: Volatility;
  prediction: string;
  rule: string;
  evidence_basis: string[];
  trap_warning?: string;
  credential_id?: string;
  contract_revision?: number;
  code_revision?: string;
  dream_context_ref?: string;
  artifact_ref?: string;
  salience_tags?: SalienceTag[];
  entities: string[];
  access_count: number;
  last_accessed_at?: string;
  last_verified_at?: string;
  created_at: string;
  updated_at: string;
  superseded_by?: string;
  revision: number;
}

export interface SaveNoteInput {
  note_id?: string;
  status?: MemoryStatus;
  kind: MemoryKind;
  volatility: Volatility;
  prediction: string;
  rule: string;
  evidence_basis?: string[];
  trap_warning?: string;
  credential_id?: string;
  contract_revision?: number;
  code_revision?: string;
  dream_context_ref?: string;
  artifact_ref?: string;
  salience_tags?: SalienceTag[];
  entities?: string[];
  last_verified_at?: string;
  superseded_by?: string;
}

export interface ConsolidationLogEntry {
  pass_id: string;
  ts: string;
  layer: 'A' | 'B';
  pass_mode: 'light' | 'all' | 'correct' | 'wiki' | 'promote';
  last_transcript_cursor: number;
  digested_sessions: string[];
  pending_orphans: string[];
  notes_corrected: number;
  notes_promoted: number;
  notes_demoted: number;
  wiki_pages_updated: number;
  dry_run?: boolean;
  summary: string;
}

export interface SettleTrustedVerificationInput {
  scope: string;
  artifactRef?: string;
  dreamContextRef?: string;
  rule: string;
  prediction?: string;
  evidenceSource: EvidenceSource;
  evidenceRef: string;
  credentialId?: string;
  contractRevision?: number;
  codeRevision?: string;
  success: boolean;
  trapWarning?: string;
  entities?: string[];
}

export interface MemoryStoreOptions {
  baseDir?: string;
  maxL0Bytes?: number;
  credentialStore?: CompletionCredentialStore;
}

export const DEFAULT_MAX_L0_BYTES = 50 * 1024 * 1024; // 50 MB
const MAX_DEFAULT_SUMMARY_CHARS = 400;
const MAX_FULL_EXCERPT_CHARS = 4000;

/** 脱敏密钥、Token 与敏感键值，默认阻止原文凭据落盘。 */
export function redactSensitiveText(input: string): string {
  if (!input) return '';
  return input
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\b(sk|pk|ghp|gho|ghu|ghs|glpat|xox[baprs]|AKIA|ASIA|zca)[-_]?[A-Za-z0-9]{12,}\b/g, '$1_[REDACTED]')
    .replace(/((?:password|passwd|secret|token|api[_-]?key|access[_-]?key)\s*[:=]\s*["']?)[^\s"',;]{4,}/gi, '$1[REDACTED]');
}

export function normalizeScope(scope?: string): string {
  const raw = (scope || 'global').trim();
  if (!raw || raw === 'global') return 'global';
  const stripped = raw.startsWith('project:') ? raw.slice('project:'.length) : raw;
  const safe = stripped.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.+/g, '.').slice(0, 80);
  if (!safe || safe === '.' || safe === '..') return 'global';
  return `project:${safe}`;
}

export function sanitizeNoteId(id: string): string {
  const safe = id.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 96);
  if (!safe) throw new Error('PUAX_MEMORY_INVALID_NOTE_ID: note_id 为空或非法');
  return safe;
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
}

export function estimateSalienceFromTags(tags: SalienceTag[], explicit?: number): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) {
    return Math.max(0, Math.min(1, explicit));
  }
  const weights: Record<SalienceTag, number> = {
    contradiction: 0.95,
    user_correction: 0.9,
    dream_verified: 0.85,
    trusted_breakthrough: 0.8,
    consecutive_failure: 0.7,
  };
  let best = 0.25;
  for (const tag of tags) {
    best = Math.max(best, weights[tag] ?? 0.5);
  }
  return best;
}

export class MemoryStore {
  private readonly baseDir?: string;
  private readonly maxL0Bytes: number;
  private readonly credentialStore?: CompletionCredentialStore;

  constructor(options?: string | MemoryStoreOptions) {
    if (typeof options === 'string') {
      this.baseDir = options;
      this.maxL0Bytes = DEFAULT_MAX_L0_BYTES;
    } else {
      this.baseDir = options?.baseDir;
      this.maxL0Bytes = options?.maxL0Bytes ?? DEFAULT_MAX_L0_BYTES;
      this.credentialStore = options?.credentialStore;
    }
  }

  getBaseDir(): string {
    const dir = resolve(this.baseDir || getPuaxHome());
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    return dir;
  }

  getScopeDir(scope = 'global'): string {
    const normalized = normalizeScope(scope);
    const root = join(this.getBaseDir(), 'memory');
    const rel = normalized === 'global'
      ? 'global'
      : join('projects', normalized.slice('project:'.length));
    const target = resolve(root, rel);
    if (!isPathInside(target, resolve(root))) {
      throw new Error(`PUAX_MEMORY_PATH_ESCAPE: ${scope}`);
    }
    return target;
  }

  ensureScopeDirs(scope = 'global'): {
    root: string;
    l0Dir: string;
    transcriptsDir: string;
    l1Dir: string;
    notesDir: string;
    l2Dir: string;
    wikiDir: string;
    l3Dir: string;
    metaDir: string;
  } {
    const root = this.getScopeDir(scope);
    const dirs = {
      root,
      l0Dir: join(root, 'L0'),
      transcriptsDir: join(root, 'L0', 'transcripts'),
      l1Dir: join(root, 'L1'),
      notesDir: join(root, 'L1', 'notes'),
      l2Dir: join(root, 'L2'),
      wikiDir: join(root, 'L2', 'wiki'),
      l3Dir: join(root, 'L3'),
      metaDir: join(root, 'meta'),
    };
    for (const d of Object.values(dirs)) {
      if (!existsSync(d)) mkdirSync(d, { recursive: true });
    }
    return dirs;
  }

  private streamPath(scope: string): string {
    return join(this.ensureScopeDirs(scope).l0Dir, 'stream.jsonl');
  }

  private sessionTranscriptPath(scope: string, sessionId: string): string {
    const safeSession = sessionId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'default';
    return join(this.ensureScopeDirs(scope).transcriptsDir, `${safeSession}.jsonl`);
  }

  private evidenceIndexPath(scope: string): string {
    return join(this.ensureScopeDirs(scope).l0Dir, 'evidence-index.json');
  }

  private notePath(scope: string, noteId: string): string {
    const dirs = this.ensureScopeDirs(scope);
    const safe = sanitizeNoteId(noteId);
    const target = resolve(dirs.notesDir, `${safe}.json`);
    if (!isPathInside(target, resolve(dirs.notesDir))) {
      throw new Error(`PUAX_MEMORY_PATH_ESCAPE: note ${noteId}`);
    }
    return target;
  }

  private consolidationLogPath(scope: string): string {
    return join(this.ensureScopeDirs(scope).metaDir, 'consolidation-log.jsonl');
  }

  // ==========================================================================
  // L0: Transcript & Evidence (脱敏摘录 + 显著性打标 + 配额保底淘汰)
  // ==========================================================================

  appendTranscript(scope: string, input: AppendTranscriptInput): TranscriptEntry {
    const normalized = normalizeScope(scope);
    const stream = this.streamPath(normalized);
    const fullMode = process.env.PUAX_MEMORY_FULL_TRANSCRIPT === '1';
    const tags = [...new Set(input.salience_tags || [])];
    const score = estimateSalienceFromTags(tags, input.salience_score);

    const summary = redactSensitiveText(input.summary).slice(
      0,
      fullMode ? MAX_FULL_EXCERPT_CHARS : MAX_DEFAULT_SUMMARY_CHARS,
    );
    const rawExcerpt = fullMode && input.raw_excerpt
      ? redactSensitiveText(input.raw_excerpt).slice(0, MAX_FULL_EXCERPT_CHARS)
      : undefined;

    return withFileLock(stream, () => {
      const existing = this.readStreamUnlocked(stream);
      const nextSeq = existing.length > 0 ? existing[existing.length - 1].seq + 1 : 1;
      const entry: TranscriptEntry = {
        id: newId('tr'),
        seq: nextSeq,
        ts: input.ts || new Date().toISOString(),
        session_id: input.session_id || 'unknown',
        event: input.event,
        command: input.command ? redactSensitiveText(input.command).slice(0, 300) : undefined,
        exit_code: input.exit_code,
        file_path: input.file_path,
        summary,
        raw_excerpt: rawExcerpt,
        salience_score: score,
        salience_tags: tags,
        evidence_ref: input.evidence_ref,
        corrects_note_id: input.corrects_note_id,
      };
      const line = JSON.stringify(entry) + '\n';
      appendFileSync(stream, line, 'utf-8');
      appendFileSync(this.sessionTranscriptPath(normalized, entry.session_id), line, 'utf-8');
      this.enforceL0QuotaUnlocked(normalized, stream);
      return entry;
    });
  }

  private enforceL0QuotaUnlocked(scope: string, stream: string): void {
    const total = this.getL0Bytes(scope);
    if (total <= this.maxL0Bytes) return;

    const cursor = this.getLastConsolidationCursor(scope);
    const all = this.readStreamUnlocked(stream);
    const targetBytes = Math.floor(this.maxL0Bytes * 0.8);
    // 持续淘汰已巩固（seq <= cursor）且低显著性（< 0.6）之旧条目，直至回落配额目标内；绝不丢弃未巩固高显著性记录。
    let remainingBytes = this.estimateBytes(all);
    const kept: TranscriptEntry[] = [];
    let dropped = 0;
    for (const entry of all) {
      const entryBytes = Buffer.byteLength(JSON.stringify(entry) + '\n', 'utf-8');
      if (remainingBytes > targetBytes && entry.seq <= cursor && entry.salience_score < 0.6) {
        remainingBytes -= entryBytes;
        dropped++;
        continue;
      }
      kept.push(entry);
    }
    if (dropped > 0) {
      const content = kept.map(e => JSON.stringify(e)).join('\n') + (kept.length ? '\n' : '');
      atomicWriteFileSync(stream, content);
    }
  }

  private estimateBytes(entries: TranscriptEntry[]): number {
    let sum = 0;
    for (const e of entries) sum += Buffer.byteLength(JSON.stringify(e) + '\n', 'utf-8');
    return sum;
  }

  private readStreamUnlocked(stream: string): TranscriptEntry[] {
    if (!existsSync(stream)) return [];
    const lines = readFileSync(stream, 'utf-8').split('\n').filter(Boolean);
    const out: TranscriptEntry[] = [];
    for (const line of lines) {
      try {
        out.push(JSON.parse(line) as TranscriptEntry);
      } catch {
        // 跳过损坏单行，避免阻断全量回放
      }
    }
    return out;
  }

  readAllTranscripts(scope = 'global'): TranscriptEntry[] {
    return this.readStreamUnlocked(this.streamPath(scope));
  }

  readTranscriptsSince(
    scope = 'global',
    cursor = 0,
    options?: { weighted?: boolean; limit?: number },
  ): TranscriptEntry[] {
    let items = this.readAllTranscripts(scope).filter(e => e.seq > cursor);
    if (options?.weighted) {
      items = [...items].sort((a, b) => b.salience_score - a.salience_score || a.seq - b.seq);
    }
    if (options?.limit && options.limit > 0) {
      items = items.slice(0, options.limit);
    }
    return items;
  }

  searchTranscripts(scope = 'global', query: string, limit = 10): TranscriptEntry[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.readAllTranscripts(scope).slice(-limit);
    const terms = q.split(/\s+/).filter(Boolean);
    const scored = this.readAllTranscripts(scope)
      .map(entry => {
        const hay = [
          entry.summary,
          entry.raw_excerpt || '',
          entry.command || '',
          entry.file_path || '',
          entry.salience_tags.join(' '),
        ].join(' ').toLowerCase();
        const hits = terms.filter(t => hay.includes(t)).length;
        return { entry, score: hits * 10 + entry.salience_score };
      })
      .filter(x => x.score >= 10)
      .sort((a, b) => b.score - a.score || b.entry.seq - a.entry.seq);
    return scored.slice(0, limit).map(x => x.entry);
  }

  getL0Bytes(scope = 'global'): number {
    const dirs = this.ensureScopeDirs(scope);
    let total = 0;
    const stream = join(dirs.l0Dir, 'stream.jsonl');
    if (existsSync(stream)) total += statSync(stream).size;
    return total;
  }

  recordEvidenceLink(scope: string, ref: { ref_id: string; source: EvidenceSource; note_id?: string; credential_id?: string; summary: string }): void {
    const file = this.evidenceIndexPath(scope);
    withFileLock(file, () => {
      const idx = readJsonFile<Record<string, typeof ref & { ts: string }>>(file) || {};
      idx[ref.ref_id] = { ...ref, summary: redactSensitiveText(ref.summary).slice(0, 300), ts: new Date().toISOString() };
      atomicWriteFileSync(file, JSON.stringify(idx, null, 2));
    });
  }

  // ==========================================================================
  // L1: Salient Notes (四要素 + 反噪音 + 乐观锁 + 两段式验真)
  // ==========================================================================

  saveNote(scope: string, input: SaveNoteInput, expectedRevision?: number): MemoryNote {
    if (input.volatility === 'ephemeral') {
      throw new Error('PUAX_MEMORY_EPHEMERAL_REJECTED: 易失瞬时状态禁止写入 L1 长期记忆');
    }
    if (!input.rule.trim() || !input.prediction.trim()) {
      throw new Error('PUAX_MEMORY_INVALID: rule 与 prediction 皆为必填');
    }
    const normalized = normalizeScope(scope);
    const noteId = sanitizeNoteId(input.note_id || newId('note'));
    const file = this.notePath(normalized, noteId);

    return withFileLock(file, () => {
      const current = readJsonFile<MemoryNote>(file);
      if (expectedRevision !== undefined && (!current || current.revision !== expectedRevision)) {
        throw new StateConflictError(`PUAX_MEMORY_CONFLICT: ${noteId} 已被其他进程更新`);
      }
      const now = new Date().toISOString();
      const note: MemoryNote = {
        note_id: noteId,
        scope: normalized,
        status: input.status ?? current?.status ?? 'candidate',
        kind: input.kind,
        volatility: input.volatility,
        prediction: input.prediction.trim(),
        rule: input.rule.trim(),
        evidence_basis: [...new Set([...(current?.evidence_basis || []), ...(input.evidence_basis || [])])],
        trap_warning: input.trap_warning ?? current?.trap_warning,
        credential_id: input.credential_id ?? current?.credential_id,
        contract_revision: input.contract_revision ?? current?.contract_revision,
        code_revision: input.code_revision ?? current?.code_revision,
        dream_context_ref: input.dream_context_ref ?? current?.dream_context_ref,
        artifact_ref: input.artifact_ref ?? current?.artifact_ref,
        salience_tags: input.salience_tags ?? current?.salience_tags,
        entities: [...new Set((input.entities ?? current?.entities ?? []).map(e => e.trim()).filter(Boolean))],
        access_count: current?.access_count ?? 0,
        last_accessed_at: current?.last_accessed_at,
        last_verified_at: input.last_verified_at ?? current?.last_verified_at,
        created_at: current?.created_at ?? now,
        updated_at: now,
        superseded_by: input.superseded_by ?? current?.superseded_by,
        revision: (current?.revision ?? 0) + 1,
      };
      atomicWriteFileSync(file, JSON.stringify(note, null, 2));
      return note;
    });
  }

  getNote(scope: string, noteId: string): MemoryNote | null {
    const file = this.notePath(scope, noteId);
    return readJsonFile<MemoryNote>(file) ?? null;
  }

  listNotes(scope = 'global', filter?: { status?: MemoryStatus[]; entity?: string }): MemoryNote[] {
    const dirs = this.ensureScopeDirs(scope);
    if (!existsSync(dirs.notesDir)) return [];
    const notes: MemoryNote[] = [];
    for (const entry of readdirSync(dirs.notesDir)) {
      if (!entry.endsWith('.json')) continue;
      const note = readJsonFile<MemoryNote>(join(dirs.notesDir, entry));
      if (!note) continue;
      if (filter?.status && !filter.status.includes(note.status)) continue;
      if (filter?.entity && !note.entities.includes(filter.entity)) continue;
      notes.push(note);
    }
    return notes.sort((a, b) => a.note_id.localeCompare(b.note_id));
  }

  findByArtifactRef(scope: string, artifactRef: string): MemoryNote | null {
    return this.listNotes(scope).find(n => n.artifact_ref === artifactRef) || null;
  }

  incrementAccess(scope: string, noteId: string): MemoryNote | null {
    const file = this.notePath(scope, noteId);
    if (!existsSync(file)) return null;
    return withFileLock(file, () => {
      const note = readJsonFile<MemoryNote>(file);
      if (!note) return null;
      note.access_count += 1;
      note.last_accessed_at = new Date().toISOString();
      note.revision += 1;
      note.updated_at = note.last_accessed_at;
      atomicWriteFileSync(file, JSON.stringify(note, null, 2));
      return note;
    });
  }

  /**
   * 阶段一（未信核查）：puax_verify_completion 的 agent_supplied 证据仅能推至 agent_checked。
   * 永不升格为 verified，亦不得进入 L3。
   */
  markAgentChecked(scope: string, artifactRef: string, summary: string): MemoryNote | null {
    const note = this.findByArtifactRef(scope, artifactRef);
    if (!note) return null;
    if (note.status !== 'candidate') return note;
    return this.saveNote(scope, {
      ...note,
      status: 'agent_checked',
      evidence_basis: [...note.evidence_basis, `agent_supplied:${redactSensitiveText(summary).slice(0, 200)}`],
    }, note.revision);
  }

  /**
   * 阶段二（受信结算）：唯有 runtime_executed / trusted_attestation 可升格 verified 或转入 failure_trap。
   */
  settleFromTrustedVerification(input: SettleTrustedVerificationInput): MemoryNote {
    if (input.evidenceSource !== 'runtime_executed' && input.evidenceSource !== 'trusted_attestation') {
      throw new Error('PUAX_UNTRUSTED_MEMORY_PROMOTION: 未经受信执行器验证，严禁升格记忆为 verified 或 failure_trap');
    }
    if (input.success && !input.credentialId) {
      throw new Error('PUAX_MEMORY_CREDENTIAL_REQUIRED: 升格 verified 必须绑定 active credential_id');
    }

    const scope = normalizeScope(input.scope);
    const existing = input.artifactRef ? this.findByArtifactRef(scope, input.artifactRef) : null;
    const now = new Date().toISOString();

    const tr = this.appendTranscript(scope, {
      session_id: input.dreamContextRef || 'trusted-verifier',
      event: input.success ? 'trusted_verification_pass' : 'trusted_verification_fail',
      summary: `${input.success ? '验证通过' : '验证证伪'}: ${input.rule}`,
      salience_tags: input.success ? ['dream_verified', 'trusted_breakthrough'] : ['contradiction', 'consecutive_failure'],
      evidence_ref: input.evidenceRef,
    });

    this.recordEvidenceLink(scope, {
      ref_id: input.evidenceRef,
      source: input.evidenceSource,
      note_id: existing?.note_id,
      credential_id: input.credentialId,
      summary: input.rule,
    });

    if (input.success) {
      return this.saveNote(scope, {
        note_id: existing?.note_id,
        status: 'verified',
        kind: existing?.kind || 'verified_fact',
        volatility: existing?.volatility || 'slow',
        prediction: existing?.prediction || input.prediction || `后续任务涉及相关契约/模块时可复用此已验结论`,
        rule: existing?.rule || input.rule,
        evidence_basis: [`${input.evidenceSource}:${input.evidenceRef}`, `l0:${tr.id}`],
        credential_id: input.credentialId,
        contract_revision: input.contractRevision,
        code_revision: input.codeRevision,
        dream_context_ref: input.dreamContextRef || existing?.dream_context_ref,
        artifact_ref: input.artifactRef || existing?.artifact_ref,
        salience_tags: ['dream_verified'],
        entities: input.entities ?? existing?.entities ?? [],
        last_verified_at: now,
      }, existing?.revision);
    }

    return this.saveNote(scope, {
      note_id: existing?.note_id,
      status: 'failure_trap',
      kind: 'trap',
      volatility: existing?.volatility || 'slow',
      prediction: existing?.prediction || input.prediction || '后续若出现相同假设或路径，先警惕此已证伪陷阱',
      rule: existing?.rule || input.rule,
      trap_warning: input.trapWarning || `受信验证证伪（${input.evidenceRef}）`,
      evidence_basis: [`${input.evidenceSource}:${input.evidenceRef}`, `l0:${tr.id}`],
      contract_revision: input.contractRevision,
      code_revision: input.codeRevision,
      dream_context_ref: input.dreamContextRef || existing?.dream_context_ref,
      artifact_ref: input.artifactRef || existing?.artifact_ref,
      salience_tags: ['contradiction'],
      entities: input.entities ?? existing?.entities ?? [],
      last_verified_at: now,
    }, existing?.revision);
  }

  /**
   * 检查单条笔记之凭证是否仍然 active。
   */
  isCredentialActive(note: MemoryNote, currentContext?: { contract_revision?: number; code_revision?: string }): boolean {
    if (!note.credential_id) return false;
    const credStore = this.credentialStore || defaultCredentialStore;
    const cred = credStore.get(note.credential_id);
    if (!cred) return false;
    const evaluation = evaluateCredential(cred, {
      contract_revision: currentContext?.contract_revision ?? cred.contract_revision,
      code_revision: currentContext?.code_revision ?? cred.code_revision,
    });
    return evaluation.valid;
  }

  /**
   * 联动 completion-credential.ts：凭证不存在、被 revoked/stale 或 code_revision 变化时，将 verified 自动降级为 stale。
   */
  syncCredentialFreshness(
    scope: string,
    context?: { code_revision?: string; contract_revision?: number },
  ): string[] {
    const demoted: string[] = [];
    for (const note of this.listNotes(scope, { status: ['verified'] })) {
      if (!this.isCredentialActive(note, context)) {
        this.saveNote(scope, {
          ...note,
          status: 'stale',
          trap_warning: note.trap_warning || '关联完成凭证已失效或代码 revision 变更，须重新受信验证',
        }, note.revision);
        demoted.push(note.note_id);
      }
    }
    return demoted;
  }

  // ==========================================================================
  // Meta: 共享巩固进度日志（对齐 Stainless shared coordination log）
  // ==========================================================================

  appendConsolidationLog(scope: string, entry: ConsolidationLogEntry): void {
    const file = this.consolidationLogPath(scope);
    withFileLock(file, () => {
      appendFileSync(file, JSON.stringify(entry) + '\n', 'utf-8');
    });
  }

  readConsolidationLogs(scope = 'global'): ConsolidationLogEntry[] {
    const file = this.consolidationLogPath(scope);
    if (!existsSync(file)) return [];
    const out: ConsolidationLogEntry[] = [];
    for (const line of readFileSync(file, 'utf-8').split('\n').filter(Boolean)) {
      try {
        out.push(JSON.parse(line) as ConsolidationLogEntry);
      } catch {
        // skip corrupt line
      }
    }
    return out;
  }

  getLastConsolidationCursor(scope = 'global'): number {
    const logs = this.readConsolidationLogs(scope).filter(l => !l.dry_run);
    if (logs.length === 0) return 0;
    return Math.max(...logs.map(l => l.last_transcript_cursor));
  }

  getConsolidatedSessionCount(scope = 'global'): number {
    const sessions = new Set<string>();
    for (const log of this.readConsolidationLogs(scope)) {
      if (log.dry_run) continue;
      for (const s of log.digested_sessions) sessions.add(s);
    }
    return sessions.size;
  }

  // ==========================================================================
  // 旧版只读迁移桥（绝不将旧无溯源数据伪造为 verified）
  // ==========================================================================

  importLegacyMemory(scope = 'global', legacyBaseDir?: string): { imported: number; skipped: number } {
    const evoFile = join(legacyBaseDir || this.getBaseDir(), 'evolution.json');
    if (!existsSync(evoFile)) return { imported: 0, skipped: 0 };
    const evo = readJsonFile<{
      project_memory?: Record<string, string[]>;
      anti_patterns?: Array<{ pattern: string; lesson: string; date?: string }>;
    }>(evoFile);
    if (!evo) return { imported: 0, skipped: 0 };

    const existingRules = new Set(this.listNotes(scope).map(n => n.rule));
    let imported = 0;
    let skipped = 0;

    for (const [proj, facts] of Object.entries(evo.project_memory || {})) {
      for (const fact of facts) {
        if (!fact.trim() || existingRules.has(fact.trim())) {
          skipped++;
          continue;
        }
        this.saveNote(scope, {
          status: 'candidate',
          kind: 'rule',
          volatility: 'slow',
          prediction: `旧版项目记忆（${proj}）迁移，待受信复核`,
          rule: fact.trim(),
          evidence_basis: [`legacy:evolution.json:project_memory:${proj}`],
          entities: [proj.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase()],
        });
        existingRules.add(fact.trim());
        imported++;
      }
    }

    for (const ap of evo.anti_patterns || []) {
      const rule = `${ap.pattern}: ${ap.lesson}`.trim();
      if (!rule || existingRules.has(rule)) {
        skipped++;
        continue;
      }
      this.saveNote(scope, {
        status: 'candidate',
        kind: 'trap',
        volatility: 'slow',
        prediction: `旧版反模式迁移，待复核`,
        rule,
        trap_warning: ap.lesson,
        evidence_basis: [`legacy:evolution.json:anti_patterns:${ap.date || 'unknown'}`],
        entities: ['anti-patterns'],
      });
      existingRules.add(rule);
      imported++;
    }

    return { imported, skipped };
  }
}

export const memoryStore = new MemoryStore();
