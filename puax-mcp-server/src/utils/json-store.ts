import { existsSync, readFileSync } from 'fs';

export class StorageReadError extends Error {
  constructor(
    public readonly code: 'PUAX_STORE_CORRUPT' | 'PUAX_STORE_UNREADABLE',
    public readonly filePath: string,
    options: { cause?: unknown } = {},
  ) {
    super(`${code}: ${filePath}`, options);
    this.name = 'StorageReadError';
  }
}

export function readJsonFile<T>(filePath: string): T | undefined {
  if (!existsSync(filePath)) return undefined;
  let content: string;
  try {
    content = readFileSync(filePath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new StorageReadError('PUAX_STORE_UNREADABLE', filePath, { cause: error });
  }
  try {
    return JSON.parse(content) as T;
  } catch (error) {
    throw new StorageReadError('PUAX_STORE_CORRUPT', filePath, { cause: error });
  }
}
