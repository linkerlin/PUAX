import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { getPuaxHome } from '../utils/storage-paths.js';
import { withFileLock } from '../utils/file-lock.js';
import type { UserFacingError } from '../utils/user-error.js';

export interface DiagnosticRecord {
  at: string;
  source: 'cli' | 'hook';
  error: UserFacingError;
}

function diagnosticPath(dir?: string): string {
  const base = dir || getPuaxHome();
  if (!existsSync(base)) mkdirSync(base, { recursive: true });
  return join(base, 'diagnostics.jsonl');
}

export class DiagnosticStore {
  constructor(private readonly baseDir?: string) {}

  record(source: 'cli' | 'hook', error: UserFacingError): void {
    const sanitized: UserFacingError = {
      ...error,
      cause: '原始错误正文不进入诊断包；请在本地安全日志中查看。',
    };
    withFileLock(diagnosticPath(this.baseDir), () => {
      appendFileSync(diagnosticPath(this.baseDir), JSON.stringify({ at: new Date().toISOString(), source, error: sanitized }) + '\n', 'utf-8');
    });
  }

  readRecent(limit = 20): DiagnosticRecord[] {
    const file = diagnosticPath(this.baseDir);
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf-8').split('\n').filter(Boolean).slice(-Math.max(0, limit)).map((line, index) => {
      try {
        return JSON.parse(line) as DiagnosticRecord;
      } catch (cause) {
        throw new Error(`PUAX_DIAGNOSTIC_CORRUPT: ${file} 第 ${index + 1} 行`, { cause });
      }
    });
  }
}

export const diagnosticStore = new DiagnosticStore();
