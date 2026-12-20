#!/usr/bin/env node
/**
 * MCP Tool: puax_search_memory（按需揭示随访工具，不加入 V4_PUBLIC_VERBS，保持 13 黄金动词默认面）
 *
 * 联合检索 L2 Wiki + L1 Salient Notes + L0 Transcripts（对齐 Stainless Wiki+Search 协同）。
 */

import { z } from 'zod';
import { memoryWiki } from '../core/memory-wiki.js';
import { memoryStore } from '../core/memory-store.js';

const SearchMemoryInputSchema = z.object({
  query: z.string().min(1).describe('检索关键词（跨 L2 Wiki、L1 笔记与 L0 脱敏摘录）'),
  scope: z.string().optional().default('global').describe('记忆作用域：global 或 project:<slug>'),
  limit: z.number().int().min(1).max(50).optional().default(10).describe('最大返回条数'),
  include_unverified: z.boolean().optional().default(false).describe('是否包含已过时/被替代条目'),
});

export const searchMemoryTool = {
  name: 'puax_search_memory',
  description:
    '联合检索 PUAX 四层可证明记忆塔（L2 单实体 Wiki + L1 结构化笔记 + L0 脱敏 Transcript 摘录）。' +
    '优先返回经受信验证之经验与高危陷阱，并附来源锚点。按需揭示随访工具，不膨胀默认 13 黄金动词面。',
  inputSchema: SearchMemoryInputSchema,

  handler: (args: z.infer<typeof SearchMemoryInputSchema>) => {
    const result = memoryWiki.searchMemory(args.scope, args.query, {
      limit: args.limit,
      includeUnverified: args.include_unverified,
      store: memoryStore,
    });
    return {
      scope: args.scope,
      query: args.query,
      ...result,
      l3_available: memoryWiki.readInjectedIndex(args.scope).length > 0,
    };
  },
};

export const memoryTools = [searchMemoryTool];
