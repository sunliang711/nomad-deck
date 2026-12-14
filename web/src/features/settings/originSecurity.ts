export type OriginMode = 'compat' | 'strict';

export interface OriginConfigState {
  public_url: string;
  origin_mode: OriginMode;
  allowed_origins_text: string;
}

export const defaultOriginConfigState: OriginConfigState = {
  public_url: '',
  origin_mode: 'compat',
  allowed_origins_text: '',
};

/** Splits multiline or comma-separated origins into trimmed non-empty entries. */
export function parseAllowedOriginsText(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Normalizes a candidate origin to lowercase scheme://host[:port] for lockout comparison. */
export function normalizeOriginComparison(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch {
    return trimmed.toLowerCase();
  }
}

export function hydrateOriginConfig(settings?: Record<string, unknown>): OriginConfigState {
  const rawPublic = typeof settings?.['server.public_url'] === 'string' ? settings['server.public_url'] : '';
  const rawMode = settings?.['security.origin_mode'] === 'strict' ? 'strict' : 'compat';
  const rawList = Array.isArray(settings?.['security.allowed_origins'])
    ? settings['security.allowed_origins'].filter((v): v is string => typeof v === 'string')
    : [];
  return {
    public_url: rawPublic.trim(),
    origin_mode: rawMode,
    allowed_origins_text: rawList.join('\n'),
  };
}

export function buildOriginConfigSnap(cfg: OriginConfigState): string {
  return JSON.stringify({
    public_url: cfg.public_url.trim(),
    origin_mode: cfg.origin_mode,
    allowed_origins: parseAllowedOriginsText(cfg.allowed_origins_text),
  });
}

export function collectConfiguredOrigins(cfg: OriginConfigState): string[] {
  const out: string[] = [];
  const push = (raw: string) => {
    const norm = normalizeOriginComparison(raw);
    if (norm && !out.includes(norm)) out.push(norm);
  };
  push(cfg.public_url);
  for (const item of parseAllowedOriginsText(cfg.allowed_origins_text)) {
    push(item);
  }
  return out;
}
