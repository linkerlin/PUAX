/**
 * PUAX 四层可证明记忆塔 · L2 单实体单页 Wiki、两段式反博尔赫斯守卫、L3 受控顶层索引与协同检索。
 *
 * 契约要点（见 梦的演进.md v1.1）：
 * - 单实体单页（One-Agent-Per-Entity）：每实体独立文件 + 独立锁 + revision CAS；
 *   批量操作按 entity-slug 字典序加锁（与全局锁顺序 L0 → L1 → L2(字典序) → L3 一致）；
 * - 两段式三维反博尔赫斯守卫：
 *   冷启动（L0 < 16 KB 或已巩固会话 < 3）仅检查绝对预算，不触发比率熔断；
 *   成熟期三维检查：compression_ratio (>0.6 warn, >1.0 circuit_open) + pairwise Jaccard (>0.7) + orphan_link_ratio；
 * - L3 MEMORY_INDEX.md：硬锁 <= 200 行且 <= 25,600 字节；
 *   仅准入 (status === 'verified' && credentialActive) 或 status === 'failure_trap'；
 * - Wiki + Search 协同检索：联合 L2/L1/L0 返回证据与命中统计。
 */

import { existsSync, readFileSync, readdirSync, statSync, unlinkSync } from 'fs';
import { join, resolve } from 'path';
import { atomicWriteFileSync } from '../utils/atomic-write.js';
import { withFileLock, StateConflictError } from '../utils/file-lock.js';
import { isPathInside } from '../utils/path-security.js';
import { tokenize } from './text-similarity.js';
import {
  MemoryStore,
  memoryStore as defaultMemoryStore,
  normalizeScope,
  type MemoryNote,
} from './memory-store.js';

export const L3_MAX_LINES = 200;
export const L3_MAX_BYTES = 25_600; // 25 KB
export const COLD_START_MIN_L0_BYTES = 16_384; // 16 KB
export const COLD_START_MIN_SESSIONS = 3;
export const COLD_START_MAX_PAGE_BYTES = 8_192; // 8 KB
export const BORGES_WARN_RATIO = 0.6;
export const BORGES_CIRCUIT_RATIO = 1.0;
export const OVERLAP_MERGE_THRESHOLD = 0.7;

export interface WikiPageInput {
  entity: string;
  title: string;
  summary: string;
  verbatim_quotes?: string[];
  links?: string[];
  note_ids?: string[];
  sources?: string[];
}

export interface WikiPage extends WikiPageInput {
  verbatim_quotes: string[];
  links: string[];
  note_ids: string[];
  sources: string[];
  revision: number;
  updated_at: string;
  markdown: string;
  bytes: number;
}

export interface BorgesGuardReport {
  mode: 'cold_start' | 'mature';
  status: 'ok' | 'warn' | 'circuit_open';
  l0_bytes: number;
  l2_bytes: number;
  page_count: number;
  consolidated_sessions: number;
  compression_ratio: number;
  oversized_pages: string[];
  overlapping_pairs: Array<{ a: string; b: string; jaccard: number }>;
  orphan_links: Array<{ from: string; target: string }>;
  orphan_link_ratio: number;
  reason?: string;
}

export interface CompiledL3Index {
  markdown: string;
  lines: number;
  bytes: number;
  included_note_ids: string[];
  excluded_unverified_count: number;
  truncated_count: number;
}

export interface MemorySearchHit {
  layer: 'L2_wiki' | 'L1_note' | 'L0_transcript';
  id: string;
  title: string;
  snippet: string;
  score: number;
  status?: string;
  path?: string;
}

export function sanitizeEntitySlug(raw: string): string {
  const safe = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff._-]+/g, '-')
    .replace(/\.+/g, '.')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  if (!safe || safe === '.' || safe === '..') {
    throw new Error(`PUAX_WIKI_INVALID_ENTITY: 非法实体名 ${raw}`);
  }
  return safe;
}

function extractWikiLinks(markdown: string): string[] {
  const out = new Set<string>();
  const re = /\[\[([a-zA-Z0-9\u4e00-\u9fff._-]+)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) {
    out.add(m[1].toLowerCase());
  }
  return [...out];
}

function tokenJaccard(a: string, b: string): number {
  const sa = new Set(tokenize(a));
  const sb = new Set(tokenize(b));
  if (sa.size === 0 && sb.size === 0) return 0;
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  const union = sa.size + sb.size - inter;
  return union === 0 ? 0 : inter / union;
}

function renderWikiMarkdown(page: {
  entity: string;
  title: string;
  revision: number;
  updated_at: string;
  summary: string;
  verbatim_quotes: string[];
  links: string[];
  note_ids: string[];
  sources: string[];
}): string {
  const lines = [
    '---',
    `entity: ${page.entity}`,
    `title: ${JSON.stringify(page.title)}`,
    `revision: ${page.revision}`,
    `updated_at: ${page.updated_at}`,
    `note_ids: ${JSON.stringify(page.note_ids)}`,
    `sources: ${JSON.stringify(page.sources)}`,
    '---',
    '',
    `# ${page.title}`,
    '',
    page.summary.trim(),
  ];

  if (page.verbatim_quotes.length > 0) {
    lines.push('', '## 逐字引证');
    for (const q of page.verbatim_quotes) {
      lines.push(`> ${q.replace(/\r?\n/g, '\n> ')}`);
    }
  }

  if (page.links.length > 0) {
    lines.push('', '## 关联实体', page.links.map(l => `- [[${l}]]`).join('\n'));
  }

  if (page.sources.length > 0) {
    lines.push('', '## 来源锚点', page.sources.map(s => `- \`${s}\``).join('\n'));
  }

  return lines.join('\n') + '\n';
}

function parseFrontmatterField(markdown: string, key: string): string | undefined {
  const fm = markdown.match(/^---\n([\s\S]*?)\n---/);
  if (!fm) return undefined;
  const line = fm[1].split('\n').find(l => l.startsWith(`${key}:`));
  return line ? line.slice(key.length + 1).trim() : undefined;
}

function parseJsonArrayField(markdown: string, key: string): string[] {
  const raw = parseFrontmatterField(markdown, key);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function parseTitle(markdown: string, fallback: string): string {
  const raw = parseFrontmatterField(markdown, 'title');
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'string') return parsed;
    } catch {
      return raw;
    }
  }
  const h1 = markdown.match(/^#\s+(.+)$/m);
  return h1 ? h1[1].trim() : fallback;
}

function parseBodySummary(markdown: string): string {
  const withoutFm = markdown.replace(/^---\n[\s\S]*?\n---\n*/, '');
  const withoutH1 = withoutFm.replace(/^#\s+.+\n*/, '');
  const splitIdx = withoutH1.search(/\n##\s+/);
  return (splitIdx >= 0 ? withoutH1.slice(0, splitIdx) : withoutH1).trim();
}

function parseQuotes(markdown: string): string[] {
  const section = markdown.match(/## 逐字引证\n([\s\S]*?)(?:\n##\s+|$)/);
  if (!section) return [];
  return section[1]
    .split('\n')
    .filter(l => l.startsWith('> '))
    .map(l => l.slice(2).trim())
    .filter(Boolean);
}

export class MemoryWiki {
  private readonly store: MemoryStore;

  constructor(store?: MemoryStore) {
    this.store = store || defaultMemoryStore;
  }

  private pagePath(scope: string, slug: string): string {
    const dirs = this.store.ensureScopeDirs(scope);
    const safe = sanitizeEntitySlug(slug);
    const target = resolve(dirs.wikiDir, `${safe}.md`);
    if (!isPathInside(target, resolve(dirs.wikiDir))) {
      throw new Error(`PUAX_WIKI_PATH_ESCAPE: ${slug}`);
    }
    return target;
  }

  private indexPath(scope: string): string {
    return join(this.store.ensureScopeDirs(scope).wikiDir, 'index.md');
  }

  private l3IndexPath(scope: string): string {
    return join(this.store.ensureScopeDirs(scope).l3Dir, 'MEMORY_INDEX.md');
  }

  listEntitySlugs(scope = 'global'): string[] {
    const dirs = this.store.ensureScopeDirs(scope);
    if (!existsSync(dirs.wikiDir)) return [];
    return readdirSync(dirs.wikiDir)
      .filter(f => f.endsWith('.md') && f !== 'index.md')
      .map(f => f.slice(0, -3))
      .sort();
  }

  getPage(scope: string, entity: string): WikiPage | null {
    const slug = sanitizeEntitySlug(entity);
    const file = this.pagePath(scope, slug);
    if (!existsSync(file)) return null;
    const markdown = readFileSync(file, 'utf-8');
    const revRaw = parseFrontmatterField(markdown, 'revision');
    const updatedAt = parseFrontmatterField(markdown, 'updated_at') || '';
    return {
      entity: slug,
      title: parseTitle(markdown, slug),
      summary: parseBodySummary(markdown),
      verbatim_quotes: parseQuotes(markdown),
      links: extractWikiLinks(markdown),
      note_ids: parseJsonArrayField(markdown, 'note_ids'),
      sources: parseJsonArrayField(markdown, 'sources'),
      revision: revRaw ? Number(revRaw) || 1 : 1,
      updated_at: updatedAt,
      markdown,
      bytes: Buffer.byteLength(markdown, 'utf-8'),
    };
  }

  /**
   * 单实体单页原子写入，含乐观锁 CAS。
   * 若为新页面且成熟期反博尔赫斯熔断（circuit_open），拒绝新建。
   */
  upsertEntityPage(
    scope: string,
    input: WikiPageInput,
    options?: { expectedRevision?: number; allowWhenCircuitOpen?: boolean },
  ): WikiPage {
    const normalized = normalizeScope(scope);
    const slug = sanitizeEntitySlug(input.entity);
    const file = this.pagePath(normalized, slug);
    const dirs = this.store.ensureScopeDirs(normalized);
    const createGateLock = join(dirs.wikiDir, '.wiki-create.gate');

    const writeInsidePageLock = (): WikiPage => withFileLock(file, () => {
      const existing = existsSync(file) ? this.getPage(normalized, slug) : null;
      if (options?.expectedRevision !== undefined && (!existing || existing.revision !== options.expectedRevision)) {
        throw new StateConflictError(`PUAX_WIKI_CONFLICT: ${slug} 已被其他进程更新`);
      }

      const revision = (existing?.revision ?? 0) + 1;
      const updated_at = new Date().toISOString();
      const links = [...new Set((input.links ?? existing?.links ?? []).map(l => sanitizeEntitySlug(l)).filter(l => l !== slug))].sort();
      const verbatim_quotes = [...new Set([...(existing?.verbatim_quotes || []), ...(input.verbatim_quotes || [])])];
      const note_ids = [...new Set([...(existing?.note_ids || []), ...(input.note_ids || [])])].sort();
      const sources = [...new Set([...(existing?.sources || []), ...(input.sources || [])])].sort();

      const markdown = renderWikiMarkdown({
        entity: slug,
        title: input.title || existing?.title || slug,
        revision,
        updated_at,
        summary: input.summary,
        verbatim_quotes,
        links,
        note_ids,
        sources,
      });

      atomicWriteFileSync(file, markdown);
      return {
        entity: slug,
        title: input.title || existing?.title || slug,
        summary: input.summary,
        verbatim_quotes,
        links,
        note_ids,
        sources,
        revision,
        updated_at,
        markdown,
        bytes: Buffer.byteLength(markdown, 'utf-8'),
      };
    });

    if (!existsSync(file) && !options?.allowWhenCircuitOpen) {
      // 新建页必须在作用域级门锁内原子复查存在性与反博尔赫斯熔断器，防并发穿透
      return withFileLock(createGateLock, () => {
        if (!existsSync(file)) {
          const guard = this.evaluateBorgesGuard(normalized);
          if (guard.status === 'circuit_open') {
            throw new Error(`PUAX_WIKI_CIRCUIT_OPEN: 反博尔赫斯熔断（${guard.reason || 'compression_ratio > 1.0'}），禁止新建页面 ${slug}`);
          }
        }
        return writeInsidePageLock();
      });
    }

    return writeInsidePageLock();
  }

  deleteEntityPage(scope: string, entity: string): boolean {
    const file = this.pagePath(scope, entity);
    if (!existsSync(file)) return false;
    return withFileLock(file, () => {
      if (!existsSync(file)) return false;
      unlinkSync(file);
      return true;
    });
  }

  /**
   * 批量写入实体页：强制按 entity-slug 字典序处理，与全局锁序保持一致。
   */
  upsertBatchSorted(scope: string, inputs: WikiPageInput[]): WikiPage[] {
    const sorted = [...inputs].sort((a, b) => sanitizeEntitySlug(a.entity).localeCompare(sanitizeEntitySlug(b.entity)));
    return sorted.map(input => this.upsertEntityPage(scope, input));
  }

  rebuildWikiIndex(scope = 'global'): string {
    const normalized = normalizeScope(scope);
    const slugs = this.listEntitySlugs(normalized);
    const lines = [
      '# L2 实体知识目录（AUTO-GENERATED）',
      '',
      `> 作用域：\`${normalized}\` ｜ 页面数：${slugs.length}`,
      '',
    ];
    for (const slug of slugs) {
      const page = this.getPage(normalized, slug);
      if (!page) continue;
      const firstLine = page.summary.split('\n')[0]?.slice(0, 80) || '';
      lines.push(`- [[${slug}]] — ${page.title}（rev ${page.revision}）${firstLine ? `: ${firstLine}` : ''}`);
    }
    const content = lines.join('\n') + '\n';
    const file = this.indexPath(normalized);
    withFileLock(file, () => atomicWriteFileSync(file, content));
    return content;
  }

  /**
   * 两段式三维反博尔赫斯守卫：
   * - 冷启动期（L0 < 16 KB 或已巩固会话 < 3）：仅查单页 8 KB 与总页数上限，不触发比率熔断；
   * - 成熟期：compression_ratio（>0.6 warn, >1.0 circuit_open）+ Jaccard 重叠度 + 断链率。
   */
  evaluateBorgesGuard(scope = 'global', storeOverride?: MemoryStore): BorgesGuardReport {
    const store = storeOverride || this.store;
    const normalized = normalizeScope(scope);
    const l0Bytes = store.getL0Bytes(normalized);
    const consolidatedSessions = store.getConsolidatedSessionCount(normalized);
    const slugs = this.listEntitySlugs(normalized);
    const pages = slugs.map(s => this.getPage(normalized, s)).filter((p): p is WikiPage => p !== null);
    const dirs = store.ensureScopeDirs(normalized);

    let l2Bytes = 0;
    const oversizedPages: string[] = [];
    for (const p of pages) {
      l2Bytes += p.bytes;
      if (p.bytes > COLD_START_MAX_PAGE_BYTES) oversizedPages.push(p.entity);
    }
    const idxFile = join(dirs.wikiDir, 'index.md');
    if (existsSync(idxFile)) l2Bytes += statSync(idxFile).size;

    const existing = new Set(slugs);
    const orphanLinks: Array<{ from: string; target: string }> = [];
    let totalLinks = 0;
    for (const p of pages) {
      for (const link of extractWikiLinks(p.markdown)) {
        totalLinks++;
        if (!existing.has(link)) {
          orphanLinks.push({ from: p.entity, target: link });
        }
      }
    }
    const orphanLinkRatio = totalLinks === 0 ? 0 : orphanLinks.length / totalLinks;

    const overlappingPairs: Array<{ a: string; b: string; jaccard: number }> = [];
    for (let i = 0; i < pages.length; i++) {
      for (let j = i + 1; j < pages.length; j++) {
        const jac = tokenJaccard(pages[i].summary, pages[j].summary);
        if (jac > OVERLAP_MERGE_THRESHOLD) {
          overlappingPairs.push({ a: pages[i].entity, b: pages[j].entity, jaccard: Number(jac.toFixed(3)) });
        }
      }
    }

    const compressionRatio = l0Bytes === 0 ? 0 : Number((l2Bytes / l0Bytes).toFixed(3));
    const isColdStart = l0Bytes < COLD_START_MIN_L0_BYTES || consolidatedSessions < COLD_START_MIN_SESSIONS;

    if (isColdStart) {
      const maxPages = Math.max(5, 2 * Math.max(1, slugs.length));
      const hasColdWarn = oversizedPages.length > 0 || pages.length > maxPages;
      return {
        mode: 'cold_start',
        status: hasColdWarn ? 'warn' : 'ok',
        l0_bytes: l0Bytes,
        l2_bytes: l2Bytes,
        page_count: pages.length,
        consolidated_sessions: consolidatedSessions,
        compression_ratio: compressionRatio,
        oversized_pages: oversizedPages,
        overlapping_pairs: overlappingPairs,
        orphan_links: orphanLinks,
        orphan_link_ratio: Number(orphanLinkRatio.toFixed(3)),
        reason: hasColdWarn ? '冷启动期存在超 8 KB 页面' : undefined,
      };
    }

    if (compressionRatio > BORGES_CIRCUIT_RATIO) {
      return {
        mode: 'mature',
        status: 'circuit_open',
        l0_bytes: l0Bytes,
        l2_bytes: l2Bytes,
        page_count: pages.length,
        consolidated_sessions: consolidatedSessions,
        compression_ratio: compressionRatio,
        oversized_pages: oversizedPages,
        overlapping_pairs: overlappingPairs,
        orphan_links: orphanLinks,
        orphan_link_ratio: Number(orphanLinkRatio.toFixed(3)),
        reason: `compression_ratio=${compressionRatio} > 1.0（地图大于领土）`,
      };
    }

    const warn = compressionRatio > BORGES_WARN_RATIO || overlappingPairs.length > 0 || orphanLinks.length > 0;
    return {
      mode: 'mature',
      status: warn ? 'warn' : 'ok',
      l0_bytes: l0Bytes,
      l2_bytes: l2Bytes,
      page_count: pages.length,
      consolidated_sessions: consolidatedSessions,
      compression_ratio: compressionRatio,
      oversized_pages: oversizedPages,
      overlapping_pairs: overlappingPairs,
      orphan_links: orphanLinks,
      orphan_link_ratio: Number(orphanLinkRatio.toFixed(3)),
      reason: warn ? '成熟期触发剪枝/合并/补洞告警' : undefined,
    };
  }

  /**
   * 编译受控顶层注入索引 L3/MEMORY_INDEX.md。
   * 铁律：
   * 1. 仅放行 (status === 'verified' && credentialActive) 或 status === 'failure_trap'；
   * 2. 双硬顶：<= 200 行且 <= 25,600 字节。
   */
  compileInjectedIndex(
    scope = 'global',
    storeOverride?: MemoryStore,
    currentContext?: { contract_revision?: number; code_revision?: string },
  ): CompiledL3Index {
    const store = storeOverride || this.store;
    const normalized = normalizeScope(scope);
    const allNotes = store.listNotes(normalized);

    const eligible: MemoryNote[] = [];
    let excluded = 0;

    for (const note of allNotes) {
      if (note.status === 'failure_trap') {
        eligible.push(note);
        continue;
      }
      if (note.status === 'verified' && store.isCredentialActive(note, currentContext)) {
        eligible.push(note);
        continue;
      }
      excluded++;
    }

    // 排序：高危 failure_trap 优先，其后按 access_count 与最近更新降序
    eligible.sort((a, b) => {
      const ta = a.status === 'failure_trap' ? 1 : 0;
      const tb = b.status === 'failure_trap' ? 1 : 0;
      if (ta !== tb) return tb - ta;
      if (a.access_count !== b.access_count) return b.access_count - a.access_count;
      return b.updated_at.localeCompare(a.updated_at);
    });

    const header = [
      '[PUAX-MEMORY-INDEX]',
      `# PUAX 记忆顶层索引（scope: ${normalized}）`,
      '> 仅收录已持 active 受信凭证之规则与已证伪高危陷阱；细节下沉 L2 wiki/。',
      '',
    ];

    const lines = [...header];
    const included: string[] = [];
    let truncated = 0;

    for (const note of eligible) {
      const tag = note.status === 'failure_trap' ? 'TRAP' : 'VERIFIED';
      const pointer = note.entities.length > 0 ? ` → L2: wiki/${sanitizeEntitySlug(note.entities[0])}.md` : '';
      const compactRule = note.rule.replace(/\s+/g, ' ').trim().slice(0, 140);
      const line = `- [${tag}] ${compactRule}${pointer}`;

      const candidate = [...lines, line].join('\n') + '\n';
      const candidateLines = lines.length + 1;
      const candidateBytes = Buffer.byteLength(candidate, 'utf-8');
      if (candidateLines > L3_MAX_LINES || candidateBytes > L3_MAX_BYTES) {
        truncated++;
        continue;
      }
      lines.push(line);
      included.push(note.note_id);
    }

    if (included.length === 0) {
      const emptyMd = '';
      const file = this.l3IndexPath(normalized);
      withFileLock(file, () => atomicWriteFileSync(file, emptyMd));
      return {
        markdown: '',
        lines: 0,
        bytes: 0,
        included_note_ids: [],
        excluded_unverified_count: excluded,
        truncated_count: truncated,
      };
    }

    const markdown = lines.join('\n') + '\n';
    const file = this.l3IndexPath(normalized);
    withFileLock(file, () => atomicWriteFileSync(file, markdown));
    return {
      markdown,
      lines: lines.length,
      bytes: Buffer.byteLength(markdown, 'utf-8'),
      included_note_ids: included,
      excluded_unverified_count: excluded,
      truncated_count: truncated,
    };
  }

  readInjectedIndex(scope = 'global'): string {
    const file = this.l3IndexPath(scope);
    if (!existsSync(file)) return '';
    return readFileSync(file, 'utf-8');
  }

  /**
   * 按 Thin Prompt 档位投影 L3 索引：
   * - full: 完整 L3（<= 200 行 / 25 KB）
   * - compact: 匹配 contextHint 的优先条目 + 高危 TRAP（<= 24 行）
   * - minimal: Top-3 高危 TRAP + 检索指引
   */
  projectInjectedIndex(
    scope = 'global',
    mode: 'full' | 'compact' | 'minimal' = 'compact',
    contextHint?: string,
  ): string {
    const raw = this.readInjectedIndex(scope).trim();
    if (!raw) return '';
    if (mode === 'full') return raw;

    const allLines = raw.split('\n');
    const items = allLines.filter(l => l.startsWith('- ['));
    if (items.length === 0) return '';

    if (mode === 'minimal') {
      const traps = items.filter(l => l.startsWith('- [TRAP]')).slice(0, 3);
      const chosen = traps.length > 0 ? traps : items.slice(0, 3);
      return ['[PUAX-MEMORY-INDEX]', ...chosen, '检索：puax_search_memory'].join('\n');
    }

    // compact
    const hintTerms = (contextHint || '').toLowerCase().split(/\s+/).filter(Boolean);
    const ranked = items
      .map(line => {
        const lower = line.toLowerCase();
        const isTrap = line.startsWith('- [TRAP]') ? 2 : 0;
        const hits = hintTerms.filter(t => lower.includes(t)).length;
        return { line, score: isTrap + hits * 3 };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 20)
      .map(x => x.line);

    return ['[PUAX-MEMORY-INDEX]', ...ranked].join('\n');
  }

  /**
   * Wiki + Notes + Transcript 协同检索（对齐 Stainless Wiki+Search 模式）。
   */
  searchMemory(
    scope = 'global',
    query: string,
    options?: { limit?: number; includeUnverified?: boolean; store?: MemoryStore },
  ): {
    hits: MemorySearchHit[];
    stats: { wiki_hits: number; note_hits: number; transcript_hits: number };
  } {
    const store = options?.store || this.store;
    const normalized = normalizeScope(scope);
    const limit = Math.max(1, Math.min(50, options?.limit ?? 10));
    const q = query.trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const hits: MemorySearchHit[] = [];

    let wikiHits = 0;
    let noteHits = 0;
    let transcriptHits = 0;

    // 1. L2 Wiki
    for (const slug of this.listEntitySlugs(normalized)) {
      const page = this.getPage(normalized, slug);
      if (!page) continue;
      const hay = `${page.entity} ${page.title} ${page.summary} ${page.verbatim_quotes.join(' ')}`.toLowerCase();
      const matched = terms.length === 0 ? 1 : terms.filter(t => hay.includes(t)).length;
      if (matched === 0) continue;
      wikiHits++;
      hits.push({
        layer: 'L2_wiki',
        id: page.entity,
        title: page.title,
        snippet: page.summary.replace(/\s+/g, ' ').slice(0, 180),
        score: matched * 30 + (page.verbatim_quotes.length > 0 ? 5 : 0),
        path: `L2/wiki/${page.entity}.md`,
      });
    }

    // 2. L1 Notes
    for (const note of store.listNotes(normalized)) {
      if (!options?.includeUnverified && (note.status === 'superseded' || note.status === 'stale')) {
        continue;
      }
      const hay = `${note.rule} ${note.prediction} ${note.trap_warning || ''} ${note.entities.join(' ')}`.toLowerCase();
      const matched = terms.length === 0 ? 1 : terms.filter(t => hay.includes(t)).length;
      if (matched === 0) continue;
      noteHits++;
      store.incrementAccess(normalized, note.note_id);
      const statusBonus = note.status === 'verified' ? 12 : note.status === 'failure_trap' ? 10 : 2;
      hits.push({
        layer: 'L1_note',
        id: note.note_id,
        title: note.kind,
        snippet: note.rule.slice(0, 180),
        score: matched * 20 + statusBonus,
        status: note.status,
        path: `L1/notes/${note.note_id}.json`,
      });
    }

    // 3. L0 Transcripts
    const trHits = store.searchTranscripts(normalized, query, limit);
    for (const tr of trHits) {
      transcriptHits++;
      hits.push({
        layer: 'L0_transcript',
        id: tr.id,
        title: tr.event,
        snippet: tr.summary.slice(0, 180),
        score: 10 + tr.salience_score * 10,
        path: `L0/transcripts/${tr.session_id}.jsonl`,
      });
    }

    hits.sort((a, b) => b.score - a.score);
    return {
      hits: hits.slice(0, limit),
      stats: { wiki_hits: wikiHits, note_hits: noteHits, transcript_hits: transcriptHits },
    };
  }
}

export const memoryWiki = new MemoryWiki(defaultMemoryStore);
