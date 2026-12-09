import type { FirewallConfig } from '../../../api/firewall.ts';

/** Edit state of the firewall form: the stored policy with its optional switches resolved. */
export type FirewallDraft = FirewallConfig & {
  forward_allow_container_outbound: boolean;
  forward_allow_same_bridge: boolean;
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
  rules: [],
};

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
    rules: Array.isArray(src.rules)
      ? src.rules.map((r) => ({
          id: r.id || makeClientRuleId(),
          chain: r.chain === 'forward' ? 'forward' : 'input',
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
