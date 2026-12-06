#!/usr/bin/env node

import { z } from 'zod';

const HandleBreakthroughInputSchema = z.object({
  session_id: z.string(),
  record_lesson: z.object({
    root_cause: z.string(),
    effective_method: z.string(),
    shortcut: z.string(),
    flavor: z.string().optional(),
  }).optional(),
});

export const handleBreakthroughTool = {
  name: 'puax_handle_breakthrough',
  description: '提交突破提议。可信突破必须由统一结局结算确认；Agent 自报不能清压、记胜或沉淀可信教训。',
  inputSchema: HandleBreakthroughInputSchema,

  handler: (args: z.infer<typeof HandleBreakthroughInputSchema>) => {
    return {
      triggered: false,
      code: 'PUAX_TRUSTED_OUTCOME_REQUIRED',
      outcome_proposal: {
        status: 'untrusted',
        session_id: args.session_id,
        has_lesson: !!args.record_lesson,
      },
      message: '突破尚未由可信验证确认。压力、战绩、信任与教训均保持不变；请经可信验证后由统一结局结算处理。',
    };
  },
};
