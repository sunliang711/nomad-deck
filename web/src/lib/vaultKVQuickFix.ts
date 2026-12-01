export interface ExtraKVRow {
  id: string;
  key: string;
  value: string;
}

export interface KVQuickFixFormState {
  existingData: Record<string, any>;
  requiredKeys: string[];
  optionalKeys: string[];
  values: Record<string, string>;
  extraRows: ExtraKVRow[];
}

export function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFlatKVValue(value: unknown): boolean {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

export function isFlatKVObject(obj: Record<string, any>): boolean {
  return Object.values(obj).every(isFlatKVValue);
}

export function hasNonEmptyKVValue(value: unknown): boolean {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

/**
 * Builds the Vault KV v2 payload from form fields, preserving any untouched
 * keys in existingData.
 */
export function buildKVQuickFixPayload(
  state: KVQuickFixFormState,
  opts: { includeEmptyRequired?: boolean; includeEmptyOptionalFallback?: boolean } = {},
): Record<string, any> {
  const payload: Record<string, any> = { ...state.existingData };
  const includeEmptyRequired = Boolean(opts.includeEmptyRequired);

  for (const k of state.requiredKeys) {
    const val = state.values[k] ?? '';
    if (includeEmptyRequired || val !== '') {
      payload[k] = val;
    }
  }

  for (const k of state.optionalKeys) {
    const raw = state.values[k] ?? '';
    if (raw.trim() !== '') {
      payload[k] = raw;
    } else if (state.existingData[k] !== undefined && raw === '') {
      delete payload[k];
    }
  }

  for (const row of state.extraRows) {
    const k = row.key.trim();
    if (k) payload[k] = row.value;
  }

  if (
    opts.includeEmptyOptionalFallback &&
    Object.keys(payload).length === 0 &&
    state.optionalKeys.length > 0
  ) {
    for (const k of state.optionalKeys) {
      payload[k] = state.values[k] ?? '';
    }
  }

  return payload;
}

/**
 * Serializes current quick-fix form state into pretty-printed JSON so users
 * can switch smoothly to Raw JSON editing with expected keys pre-populated.
 */
export function serializeKVQuickFixToJSON(state: KVQuickFixFormState): string {
  const payload = buildKVQuickFixPayload(state, {
    includeEmptyRequired: true,
    includeEmptyOptionalFallback: true,
  });
  return JSON.stringify(payload, null, 2);
}

export type ParseKVQuickFixJSONResult =
  | {
      ok: true;
      data: Record<string, any>;
      values: Record<string, string>;
      extraRows: ExtraKVRow[];
      hasFilledOptional: boolean;
    }
  | {
      ok: false;
      errorCode: 'invalid_json' | 'not_object' | 'nested_value';
    };

/**
 * Parses raw JSON text for Vault KV quick-fix submission or conversion back to
 * the key-value form mode.
 */
export function parseKVQuickFixJSON(
  jsonText: string,
  requiredKeys: string[],
  optionalKeys: string[],
  opts: { requireFlatForForm?: boolean } = {},
): ParseKVQuickFixJSONResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText.trim() || '{}');
  } catch {
    return { ok: false, errorCode: 'invalid_json' };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, errorCode: 'not_object' };
  }
  if (opts.requireFlatForForm && !isFlatKVObject(parsed)) {
    return { ok: false, errorCode: 'nested_value' };
  }

  const knownSet = new Set([...requiredKeys, ...optionalKeys]);
  const values: Record<string, string> = {};
  for (const k of knownSet) {
    const v = parsed[k];
    values[k] = v === undefined || v === null ? '' : String(v);
  }

  const extraRows: ExtraKVRow[] = [];
  let idx = 0;
  for (const [k, v] of Object.entries(parsed)) {
    if (knownSet.has(k)) continue;
    extraRows.push({
      id: `json-row-${idx++}-${k}`,
      key: k,
      value: v === undefined || v === null ? '' : String(v),
    });
  }

  const hasFilledOptional = optionalKeys.some((k) => hasNonEmptyKVValue(parsed[k]));
  return { ok: true, data: parsed, values, extraRows, hasFilledOptional };
}

/**
 * Returns required keys that are missing or blank in a KV data object.
 */
export function findMissingRequiredKeys(
  data: Record<string, any>,
  requiredKeys: string[],
): string[] {
  return requiredKeys.filter((k) => !hasNonEmptyKVValue(data[k]));
}
