#!/usr/bin/env node
/**
 * MCP Tool: puax_define_contract
 * Task Contract 定义（防作弊治理）
 */

import { z } from 'zod';
import { GOVERNANCE_PRINCIPLES } from '../core/governance.js';
import { taskContractStore } from '../core/contract-store.js';

export const DefineContractInputSchema = z.object({
  feature_id: z.string().describe('任务/功能 ID'),
  intent: z.string().describe('用户意图（一句话）'),
  acceptance: z.array(z.string()).min(1).describe('验收标准列表'),
  forbidden: z.array(z.string()).optional().describe('禁止事项'),
  verify_commands: z.array(z.string()).min(1).describe('验证命令，如 npm test'),
});

export const defineContractTool = {
  name: 'puax_define_contract',
  description: '持久化候选 Task Contract 并返回合同引用。Agent 定义的是候选合同；可信执行默认要求操作者合同。' +
    'Agent 只能提出 candidate_pass，可信结局由受信执行器统一结算。',
  inputSchema: DefineContractInputSchema,

  handler: (args: z.infer<typeof DefineContractInputSchema>) => {
    const stored = taskContractStore.define(args, 'agent');
    return {
      contract: stored.contract,
      contract_id: stored.contract.feature_id,
      contract_revision: stored.revision,
      origin: stored.origin,
      trust: 'candidate_contract',
      governance_principles: GOVERNANCE_PRINCIPLES,
      reminder: '开始工作前确认 contract。完成时调用 puax_verify_completion，禁止自评自判。',
    };
  },
};
