import { closeSync, existsSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'fs';

const TRANSIENT = new Set(['EEXIST', 'EPERM', 'EBUSY', 'EACCES']);

export class StateConflictError extends Error {
  constructor(message = 'PUAX_STATE_CONFLICT: 状态已被其他进程更新') {
    super(message);
    this.name = 'StateConflictError';
  }
}

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function release(fd: number, lockFile: string): void {
  closeSync(fd);
  for (let attempt = 0; ; attempt++) {
    try {
      if (existsSync(lockFile)) unlinkSync(lockFile);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!code || !TRANSIENT.has(code) || code === 'EEXIST' || attempt >= 2) throw error;
      pause(10);
    }
  }
}

function isStaleLock(lockFile: string): boolean {
  try {
    if (Date.now() - statSync(lockFile).mtimeMs > 30000) return true;
    const owner = Number(readFileSync(lockFile, 'utf-8').trim());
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

export function withFileLock<T>(targetFile: string, operation: () => T): T {
  const lockFile = `${targetFile}.lock`;
  let fd: number | undefined;
  const started = Date.now();
  while (fd === undefined) {
    try {
      fd = openSync(lockFile, 'wx');
      writeSync(fd, String(process.pid));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!code || !TRANSIENT.has(code)) throw error;
      if (code === 'EEXIST') {
        try {
          if (isStaleLock(lockFile)) unlinkSync(lockFile);
        } catch {
          // 锁可能正被持有者释放，下一轮重试。
        }
      }
      if (Date.now() - started > 10000) throw new Error(`PUAX_STORE_LOCK_TIMEOUT: ${targetFile}`);
      pause(10);
    }
  }
  try {
    return operation();
  } finally {
    release(fd, lockFile);
  }
}
