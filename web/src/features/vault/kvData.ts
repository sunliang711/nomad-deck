export type KVValueType = 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array';

export interface KVDataRow {
  key: string;
  value: string;
  type: KVValueType;
  allowEmptyKey?: boolean;
}

export class KVDataError extends Error {
  code: 'invalid_json' | 'not_object' | 'empty_key' | 'duplicate_key' | 'invalid_value';
  key: string;

  constructor(code: KVDataError['code'], key = '') {
    super(code);
    this.code = code;
    this.key = key;
  }
}

export function parseKVData(source: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(source, (_, value) => {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Non-finite number');
      return value;
    });
  } catch {
    throw new KVDataError('invalid_json');
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new KVDataError('not_object');
  }
  return data as Record<string, unknown>;
}

export function kvValueType(value: unknown): KVValueType {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value as KVValueType;
}

export function kvDataToRows(data: Record<string, unknown>): KVDataRow[] {
  return Object.entries(data).map(([key, value]) => ({
    key,
    type: kvValueType(value),
    value: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
    allowEmptyKey: key === '',
  }));
}

export function kvRowsToData(rows: KVDataRow[]): Record<string, unknown> {
  const entries: Array<[string, unknown]> = [];
  const keys = new Set<string>();
  for (const row of rows) {
    // 全空的新增行可忽略，已有键名保留原始空白，避免切换时改名。
    if (!row.key && !row.value && row.type === 'string' && !row.allowEmptyKey) continue;
    if (!row.key && !row.allowEmptyKey) throw new KVDataError('empty_key');
    if (keys.has(row.key)) throw new KVDataError('duplicate_key', row.key);
    keys.add(row.key);
    let value: unknown = row.value;
    if (row.type !== 'string') {
      try {
        value = JSON.parse(row.value, (_, nested) => {
          if (typeof nested === 'number' && !Number.isFinite(nested)) throw new Error('Non-finite number');
          return nested;
        });
      } catch {
        throw new KVDataError('invalid_value', row.key);
      }
      if (kvValueType(value) !== row.type || (typeof value === 'number' && !Number.isFinite(value))) {
        throw new KVDataError('invalid_value', row.key);
      }
    }
    entries.push([row.key, value]);
  }
  // 使用 entries 保留 __proto__ 等合法键名，避免原型赋值。
  return Object.fromEntries(entries);
}

export function maskKVData(data: Record<string, unknown>): string {
  return JSON.stringify(Object.fromEntries(Object.keys(data).map((key) => [key, '••••••••'])), null, 2);
}

export function normalizeKVDirectory(path: string): string {
  return path.trim().replace(/^\/+|\/+$/g, '');
}

export function parentKVDirectory(path: string): string {
  const normalized = normalizeKVDirectory(path);
  return normalized.includes('/') ? normalized.slice(0, normalized.lastIndexOf('/')) : '';
}
