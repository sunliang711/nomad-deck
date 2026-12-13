import type { FirewallConfig, FirewallTimeSlot } from '../../../api/firewall.ts';

/** Edit state of the firewall form: the stored policy with its optional switches resolved. */
export type FirewallDraft = FirewallConfig & {
  forward_allow_container_outbound: boolean;
  forward_allow_same_bridge: boolean;
  timezone: string;
  input_slots: FirewallTimeSlot[];
  forward_slots: FirewallTimeSlot[];
};

export const DEFAULT_CONFIG: FirewallDraft = {
  input_enabled: false,
  forward_enabled: false,
  forward_allow_container_outbound: true,
  forward_allow_same_bridge: true,
  backend: 'auto',
  ipv6_mode: 'on',
  icmpv6_accept_ra: true,
  icmpv6_accept_mld: true,
  icmpv6_accept_echo: false,
  icmpv6_accept_redirect: false,
  timezone: '',
  input_slots: [],
  forward_slots: [],
  rules: [],
};

export const PRIVATE_NETWORK_PRESETS = [
  {
    cidr: '10.0.0.0/8',
    labelZh: '10.0.0.0/8（A 类私网）',
    labelEn: '10.0.0.0/8 (Class A Private)',
    commentZh: '私有内网 10.0.0.0/8',
    commentEn: 'Private 10.0.0.0/8',
  },
  {
    cidr: '172.16.0.0/12',
    labelZh: '172.16.0.0/12（B 类私网 / Docker）',
    labelEn: '172.16.0.0/12 (Class B / Docker)',
    commentZh: '私有内网 172.16.0.0/12',
    commentEn: 'Private 172.16.0.0/12',
  },
  {
    cidr: '192.168.0.0/16',
    labelZh: '192.168.0.0/16（局域网常见网段）',
    labelEn: '192.168.0.0/16 (LAN Private)',
    commentZh: '局域网 192.168.0.0/16',
    commentEn: 'LAN 192.168.0.0/16',
  },
  {
    cidr: '100.64.0.0/10',
    labelZh: '100.64.0.0/10（CGNAT / Tailscale）',
    labelEn: '100.64.0.0/10 (CGNAT / Tailscale)',
    commentZh: '组网内网 100.64.0.0/10',
    commentEn: 'CGNAT / Tailscale 100.64.0.0/10',
  },
] as const;

export function isDomainLiteral(raw: string): boolean {
  const s = raw.trim().toLowerCase().replace(/\.$/, '');
  if (!s || s.includes('/') || s.includes(':')) return false;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(s)) return false;
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(s);
}

export function portSpecCovers(spec: string | undefined, targetPort: number): boolean {
  if (!spec || targetPort <= 0) return false;
  for (const part of spec.split(',')) {
    const token = part.trim();
    if (!token) continue;
    if (token.includes('-')) {
      const [a, b] = token.split('-', 2);
      const start = Number(a);
      const end = Number(b);
      if (Number.isInteger(start) && Number.isInteger(end) && targetPort >= start && targetPort <= end) {
        return true;
      }
    } else if (Number(token) === targetPort) {
      return true;
    }
  }
  return false;
}

export function isLoopbackAddr(ip: string): boolean {
  const s = ip.trim().toLowerCase();
  return s === '127.0.0.1' || s === '::1' || s.startsWith('127.');
}

export function makeClientRuleId(): string {
  return `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function makeClientSlotId(): string {
  return `slot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function parseTimeMinutes(raw: string, allow24 = false): number | null {
  const s = raw.trim();
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh === 24 && mm === 0) {
    return allow24 ? 1440 : null;
  }
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function formatMinutesOfDay(min: number): string {
  if (min >= 1440) return '24:00';
  const hh = Math.floor(min / 60);
  const mm = min % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** Splits a daily slot [sMin, eMin) into non-wrapping intervals; past midnight yields two. */
export function splitDailyMinutes(sMin: number, eMin: number): Array<[number, number]> {
  return sMin < eMin ? [[sMin, eMin]] : [[sMin, 1440], [0, eMin]];
}

/** Snap step and minimum slot length, in minutes, when resizing a slot on the timeline. */
export const SLOT_DRAG_STEP_MIN = 15;

/**
 * New start/end of slot `slotId` after moving one edge to `targetMin` (0–1440 on the
 * timeline). The target snaps to `step` minutes, then is clamped so the slot keeps at
 * least `step` minutes, does not overlap another slot on the same chain, and does not
 * cross 00:00/24:00 (an overnight slot keeps both of its pieces). A bound that the
 * current value already violates is relaxed to the current value, so the edge never
 * jumps. Returns null when the slot or its times cannot be read.
 */
export function resizeSlotEdge(
  slots: FirewallTimeSlot[],
  slotId: string,
  edge: 'start' | 'end',
  targetMin: number,
  step = SLOT_DRAG_STEP_MIN,
): { start: string; end: string } | null {
  const slot = slots.find((x) => x.id === slotId);
  if (!slot) return null;
  const s = parseTimeMinutes(slot.start, false);
  const e = parseTimeMinutes(slot.end, true);
  if (s === null || e === null || s === e) return null;
  const wraps = s > e;

  const others: Array<[number, number]> = [];
  for (const o of slots) {
    if (o.id === slotId) continue;
    const os = parseTimeMinutes(o.start, false);
    const oe = parseTimeMinutes(o.end, true);
    if (os === null || oe === null || os === oe) continue;
    others.push(...splitDailyMinutes(os, oe));
  }
  // Nearest other piece ending at or before `at`, and starting at or after `at`.
  const prevEnd = (at: number) => others.reduce((m, [, oe]) => (oe <= at && oe > m ? oe : m), -1);
  const nextStart = (at: number) => others.reduce((m, [os]) => (os >= at && os < m ? os : m), 1441);

  const current = edge === 'start' ? s : e;
  let lo: number;
  let hi: number;
  if (edge === 'start') {
    const p = prevEnd(s);
    lo = wraps ? Math.max(p, e + step) : Math.max(p, 0);
    hi = wraps ? 1440 - step : e - step;
  } else {
    const n = nextStart(e);
    lo = wraps ? step : s + step;
    hi = wraps ? Math.min(n, s - step) : Math.min(n, 1440);
  }
  lo = Math.min(lo, current);
  hi = Math.max(hi, current);

  const snapped = Math.round(targetMin / step) * step;
  const next = Math.min(hi, Math.max(lo, snapped));
  const start = edge === 'start' ? next : s;
  const end = edge === 'end' ? next : e;
  return { start: formatMinutesOfDay(start), end: formatMinutesOfDay(end) };
}

/** Characters of a slot label shown inline before it is cut with an ellipsis. */
export const SLOT_LABEL_DISPLAY_CHARS = 12;

/**
 * Display name of a time slot: `text` keeps the time range whole and shortens a long
 * label; `title` carries the full label for hover tooltips.
 */
export function slotDisplayName(slot: { start: string; end: string; label?: string }): { text: string; title: string } {
  const range = `${slot.start}-${slot.end}`;
  const label = (slot.label || '').trim();
  if (!label) return { text: range, title: range };
  const chars = Array.from(label);
  const short = chars.length > SLOT_LABEL_DISPLAY_CHARS ? `${chars.slice(0, SLOT_LABEL_DISPLAY_CHARS).join('')}…` : label;
  return { text: `${short} · ${range}`, title: `${label} · ${range}` };
}

/** Rules of one chain that share a scope: permanent (slot null) or one time slot. */
export interface RuleGroup<R> {
  key: string;
  slot: FirewallTimeSlot | null;
  rules: R[];
}

/** DOM id of a rule group section, used to scroll to it from the timeline. */
export function ruleGroupDomId(chain: string, key: string): string {
  return `fw-group-${chain}-${key}`;
}

/**
 * Groups one chain's rules by scope: the permanent group first, then one group per
 * slot in slot order. A rule whose slot no longer exists is listed as permanent so it
 * stays visible.
 */
export function groupRulesBySlot<R extends { slot_id?: string }>(rules: R[], slots: FirewallTimeSlot[]): RuleGroup<R>[] {
  const known = new Set(slots.map((s) => s.id));
  const permanent: RuleGroup<R> = {
    key: 'permanent',
    slot: null,
    rules: rules.filter((r) => !r.slot_id || !known.has(r.slot_id)),
  };
  return [permanent, ...slots.map((sl) => ({ key: sl.id, slot: sl, rules: rules.filter((r) => r.slot_id === sl.id) }))];
}

export type TimelineSegment =
  | { kind: 'slot'; startMin: number; endMin: number; start: string; end: string; slot: FirewallTimeSlot }
  | { kind: 'gap'; startMin: number; endMin: number; start: string; end: string };

/**
 * Computes non-overlapping 24h timeline segments (explicit slots + auto-computed default-block gaps)
 * and returns a localized overlap/format error if any slot is invalid.
 */
export function computeScheduleTimeline(
  slots: FirewallTimeSlot[],
  tr: (zh: string, en: string) => string,
): { segments: TimelineSegment[]; gaps: Array<{ start: string; end: string }>; error: string } {
  if (!slots || slots.length === 0) {
    return { segments: [], gaps: [], error: '' };
  }
  type Piece = { startMin: number; endMin: number; slot: FirewallTimeSlot };
  const pieces: Piece[] = [];
  for (let i = 0; i < slots.length; i++) {
    const sl = slots[i];
    const sMin = parseTimeMinutes(sl.start, false);
    const eMin = parseTimeMinutes(sl.end, true);
    if (sMin === null) {
      return {
        segments: [],
        gaps: [],
        error: tr(`第 ${i + 1} 个时间段的开始时间格式无效（应为 00:00–23:59）`, `Slot #${i + 1} start time is invalid (HH:MM, 00:00–23:59)`),
      };
    }
    if (eMin === null) {
      return {
        segments: [],
        gaps: [],
        error: tr(`第 ${i + 1} 个时间段的结束时间格式无效（应为 00:01–24:00）`, `Slot #${i + 1} end time is invalid (HH:MM, 00:01–24:00)`),
      };
    }
    if (sMin === eMin) {
      return {
        segments: [],
        gaps: [],
        error: tr(`时间段 ${sl.start}-${sl.end} 开始与结束时间不能相同`, `Slot ${sl.start}-${sl.end} start and end cannot be equal`),
      };
    }
    if (sMin > eMin && eMin === 0) {
      return {
        segments: [],
        gaps: [],
        error: tr(`时间段 ${sl.start}-00:00 请写为 ${sl.start}-24:00`, `Write ${sl.start}-00:00 as ${sl.start}-24:00`),
      };
    }
    for (const [startMin, endMin] of splitDailyMinutes(sMin, eMin)) {
      pieces.push({ startMin, endMin, slot: sl });
    }
  }

  pieces.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  for (let i = 1; i < pieces.length; i++) {
    const prev = pieces[i - 1];
    const cur = pieces[i];
    if (cur.startMin < prev.endMin) {
      return {
        segments: [],
        gaps: [],
        error: tr(
          `时间段存在重叠：${prev.slot.start}-${prev.slot.end} 与 ${cur.slot.start}-${cur.slot.end}`,
          `Overlapping time slots: ${prev.slot.start}-${prev.slot.end} and ${cur.slot.start}-${cur.slot.end}`,
        ),
      };
    }
  }

  const segments: TimelineSegment[] = [];
  const gaps: Array<{ start: string; end: string }> = [];
  let cursor = 0;
  for (const p of pieces) {
    if (p.startMin > cursor) {
      const start = formatMinutesOfDay(cursor);
      const end = formatMinutesOfDay(p.startMin);
      segments.push({ kind: 'gap', startMin: cursor, endMin: p.startMin, start, end });
      gaps.push({ start, end });
    }
    segments.push({
      kind: 'slot',
      startMin: p.startMin,
      endMin: p.endMin,
      start: formatMinutesOfDay(p.startMin),
      end: formatMinutesOfDay(p.endMin),
      slot: p.slot,
    });
    cursor = p.endMin;
  }
  if (cursor < 1440) {
    const start = formatMinutesOfDay(cursor);
    const end = '24:00';
    segments.push({ kind: 'gap', startMin: cursor, endMin: 1440, start, end });
    gaps.push({ start, end });
  }
  return { segments, gaps, error: '' };
}

function cloneSlots(slots?: FirewallTimeSlot[]): FirewallTimeSlot[] {
  if (!Array.isArray(slots)) return [];
  return slots.map((s) => ({
    id: s.id || makeClientSlotId(),
    start: s.start || '08:00',
    end: s.end || '21:00',
    label: s.label || '',
  }));
}

export function cloneConfig(cfg?: FirewallConfig | null): FirewallDraft {
  const src = cfg || DEFAULT_CONFIG;
  return {
    input_enabled: Boolean(src.input_enabled),
    forward_enabled: Boolean(src.forward_enabled),
    forward_allow_container_outbound:
      typeof src.forward_allow_container_outbound === 'boolean'
        ? src.forward_allow_container_outbound
        : DEFAULT_CONFIG.forward_allow_container_outbound,
    forward_allow_same_bridge:
      typeof src.forward_allow_same_bridge === 'boolean'
        ? src.forward_allow_same_bridge
        : DEFAULT_CONFIG.forward_allow_same_bridge,
    backend: src.backend || 'auto',
    ipv6_mode: src.ipv6_mode || 'on',
    icmpv6_accept_ra: src.icmpv6_accept_ra !== false,
    icmpv6_accept_mld: src.icmpv6_accept_mld !== false,
    icmpv6_accept_echo: Boolean(src.icmpv6_accept_echo),
    icmpv6_accept_redirect: Boolean(src.icmpv6_accept_redirect),
    timezone: src.timezone || '',
    input_slots: cloneSlots(src.input_slots),
    forward_slots: cloneSlots(src.forward_slots),
    rules: Array.isArray(src.rules)
      ? src.rules.map((r) => ({
          id: r.id || makeClientRuleId(),
          chain: r.chain === 'forward' ? 'forward' : 'input',
          slot_id: r.slot_id || '',
          src: r.src || '',
          proto: r.proto || '',
          dport: r.dport || '',
          family: r.family || 'both',
          v6_prefix: r.v6_prefix || 0,
          comment: r.comment || '',
          enabled: r.enabled !== false,
        }))
      : [],
  };
}

export function backendLabel(backend: string | undefined, tr: (zh: string, en: string) => string): string {
  switch (backend) {
    case 'nft':
      return 'nftables';
    case 'iptables':
      return 'iptables + ipset';
    case 'auto':
      return tr('自动（优先 nftables）', 'Auto (prefer nftables)');
    default:
      return '-';
  }
}
