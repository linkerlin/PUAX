export interface UserFacingError {
  code: string;
  summary: string;
  cause: string;
  impact: string;
  next_action: string;
  recovery: string;
  diagnostic_ref: string;
  docs_ref: string;
}

export function toUserFacingError(error: unknown): UserFacingError {
  const message = error instanceof Error ? error.message : String(error);
  return {
    code: message.match(/PUAX_[A-Z0-9_]+/)?.[0] || 'PUAX_UNKNOWN_ERROR',
    summary: '操作未完成',
    cause: message,
    impact: '当前命令未产生其承诺的完整结果；请勿把部分输出当作成功。',
    next_action: '按原因修正输入或环境后重试；涉及安装时先检查 status。',
    recovery: '安装异常可执行 npx puax rollback；其余异常可保留诊断后安全重试。',
    diagnostic_ref: 'npx puax diagnostic',
    docs_ref: 'docs/USER-GUIDE.md#10-故障排除',
  };
}
