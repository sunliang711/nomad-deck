export type DurationUnit = 'm' | 'h' | 'd';

export const DURATION_UNITS: { value: DurationUnit; labelZh: string; labelEn: string }[] = [
  { value: 'm', labelZh: '分钟', labelEn: 'min' },
  { value: 'h', labelZh: '小时', labelEn: 'hours' },
  { value: 'd', labelZh: '天', labelEn: 'days' },
];

export const DEFAULT_SESSION_TTL = '30d';
export const DEFAULT_SESSION_IDLE = '1d';

export const SESSION_TTL_MIN_MINUTES = 60;
export const SESSION_TTL_MAX_MINUTES = 400 * 24 * 60;
export const SESSION_IDLE_MIN_MINUTES = 5;

const UNIT_MINUTES: Record<DurationUnit, number> = {
  m: 1,
  h: 60,
  d: 24 * 60,
};

const DURATION_RE = /^([1-9][0-9]*)([mhd])$/;

export interface ParsedDuration {
  value: number;
  unit: DurationUnit;
  minutes: number;
}

export function parseSessionDuration(raw: unknown): ParsedDuration | null {
  if (typeof raw !== 'string') return null;
  const match = DURATION_RE.exec(raw.trim());
  if (!match) return null;
  const value = Number(match[1]);
  const unit = match[2] as DurationUnit;
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  const minutes = value * UNIT_MINUTES[unit];
  if (!Number.isSafeInteger(minutes) || minutes > SESSION_TTL_MAX_MINUTES) return null;
  return { value, unit, minutes };
}

export function formatSessionDuration(value: number, unit: DurationUnit): string {
  return `${value}${unit}`;
}

export function validateSessionDurations(ttlRaw: unknown, idleRaw: unknown, isEn = false): string {
  const ttl = parseSessionDuration(ttlRaw);
  if (!ttl) {
    return isEn
      ? 'Session Max TTL must be a positive integer with unit (min / hours / days).'
      : '会话绝对有效期需为正整数加单位（分钟 / 小时 / 天）。';
  }
  if (ttl.minutes < SESSION_TTL_MIN_MINUTES || ttl.minutes > SESSION_TTL_MAX_MINUTES) {
    return isEn
      ? 'Session Max TTL must be between 1 hour and 400 days (9600 hours).'
      : '会话绝对有效期需在 1 小时～400 天（9600 小时）之间。';
  }
  const idle = parseSessionDuration(idleRaw);
  if (!idle) {
    return isEn
      ? 'Session Idle Timeout must be a positive integer with unit (min / hours / days).'
      : '会话空闲超时需为正整数加单位（分钟 / 小时 / 天）。';
  }
  if (idle.minutes < SESSION_IDLE_MIN_MINUTES || idle.minutes > SESSION_TTL_MAX_MINUTES) {
    return isEn
      ? 'Session Idle Timeout must be between 5 minutes and 400 days.'
      : '会话空闲超时需在 5 分钟～400 天之间。';
  }
  if (idle.minutes > ttl.minutes) {
    return isEn
      ? 'Session Idle Timeout cannot exceed Session Max TTL.'
      : '会话空闲超时不能大于会话绝对有效期。';
  }
  return '';
}
