import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { toUserFacingError } from '../../src/utils/user-error.js';
import { DiagnosticStore } from '../../src/core/diagnostic-store.js';

describe('统一错误与脱敏诊断', () => {
  it('公开异常包含可行动字段，诊断包不保存原始正文', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puax-diagnostic-'));
    const error = toUserFacingError(new Error('PUAX_TEST_ERROR: secret body 不应入诊断'));
    expect(error.code).toBe('PUAX_TEST_ERROR');
    expect(error.next_action).toBeTruthy();
    expect(error.recovery).toBeTruthy();
    expect(error.diagnostic_ref).toBe('npx puax diagnostic');
    const store = new DiagnosticStore(dir);
    store.record('cli', error);
    store.record('hook', error);
    const records = store.readRecent();
    expect(records).toHaveLength(2);
    expect(records[0].error.cause).not.toContain('secret body');
    expect(records[1].source).toBe('hook');
    rmSync(dir, { recursive: true, force: true });
  });
});
