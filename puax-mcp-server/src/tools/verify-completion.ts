#!/usr/bin/env node
/**
 * MCP Tool: puax_verify_completion
 * 独立验证闸门（非 Agent 自评）
 */

import { z } from 'zod';
import { verifyCompletion, type TaskContract } from '../core/governance.js';
import { taskContractStore } from '../core/contract-store.js';
import { memoryStore } from '../core/memory-store.js';

const TaskContractSchema = z.object({
  feature_id: z.string(),
  intent: z.string(),
  acceptance: z.array(z.string()),
  forbidden: z.array(z.string()),
  verify_commands: z.array(z.string()),
  agent_proposed_status: z.enum(['pending', 'candidate_pass', 'blocked']),
  verifier_status: z.enum(['pending', 'pass', 'fail']),
  created_at: z.string(),
});

const VerifyCompletionInputSchema = z.object({
  contract: TaskContractSchema.optional(),
  contract_id: z.string().optional(),
  contract_revision: z.number().int().positive().optional(),
  evidence: z.array(z.object({
    command: z.string(),
    exit_code: z.number(),
    output_summary: z.string(),
    passed: z.boolean(),
    acceptance_refs: z.array(z.string()).optional(),
  })).describe('验证命令的实际运行结果'),
  agent_claims_complete: z.boolean().describe('Agent 是否声称完成'),
  files_changed: z.array(z.string()).optional().describe('本次修改的文件列表（防 grader gaming）'),
  artifact_refs: z.array(z.string()).optional().describe('关联的昼梦 artifact_ref（仅标 agent_checked，严禁升格 verified）'),
  memory_scope: z.string().optional().describe('关联的记忆作用域（默认 global）'),
});

export const verifyCompletionTool = {
  name: 'puax_verify_completion',
  description: '独立判定候选完成状态：对照 Task Contract 检查调用方证据。Agent 自报只形成提议，不写权威结局或证明。' +
    '可信结局须由受信执行器或 attestor 经统一结算产生。',
  inputSchema: VerifyCompletionInputSchema,

  handler: (args: z.infer<typeof VerifyCompletionInputSchema>) => {
    const stored = args.contract_id ? taskContractStore.get(args.contract_id, args.contract_revision) : null;
    if (args.contract_id && !stored) throw new Error(`PUAX_CONTRACT_NOT_FOUND: ${args.contract_id}`);
    const contract = stored?.contract || args.contract;
    if (!contract) throw new Error('PUAX_CONTRACT_REQUIRED: 请提供 contract_id 或兼容 contract 对象');
    const result = verifyCompletion({
      contract: contract as TaskContract,
      evidence: args.evidence,
      agent_claims_complete: args.agent_claims_complete,
      files_changed: args.files_changed,
    });

    const agentCheckedNoteIds: string[] = [];
    if (args.artifact_refs?.length) {
      const scope = args.memory_scope || 'global';
      for (const ref of args.artifact_refs) {
        const updated = memoryStore.markAgentChecked(scope, ref, `verifier_status=${result.verifier_status}`);
        if (updated) agentCheckedNoteIds.push(updated.note_id);
      }
    }

    return {
      ...result,
      can_mark_complete: false,
      agent_checked_notes: agentCheckedNoteIds.length > 0 ? agentCheckedNoteIds : undefined,
      recommendation: result.verifier_status === 'pass'
        ? '候选判定通过；证据由 Agent / 调用方提交，不可标记可信完成或推进权威账本。'
        : result.recommendation,
      outcome_recorded: undefined,
      outcome_proposal: {
        status: 'untrusted',
        evidence_source: 'agent_supplied',
        verifier_status: result.verifier_status,
        reason: '当前证据由调用方提交，只能形成候选判断，不能推进战绩、信任、段位或真实战绩。',
      },
      updated_contract: {
        ...contract,
        agent_proposed_status: result.agent_proposed_status,
        verifier_status: result.verifier_status,
      },
    };
  },
};
