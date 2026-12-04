export type ClusterPreferredAddressFamily = 'auto' | 'ipv4' | 'ipv6';
export type PreferredAddressFamily = '' | ClusterPreferredAddressFamily;

export function normalizeClusterPreferredFamily(raw?: string): ClusterPreferredAddressFamily {
  if (raw === 'auto' || raw === 'ipv4' || raw === 'ipv6') {
    return raw;
  }
  return 'ipv4';
}

export function normalizeNodePreferredFamily(raw?: string): PreferredAddressFamily {
  if (raw === 'auto' || raw === 'ipv4' || raw === 'ipv6') {
    return raw;
  }
  return '';
}

export function hasCustomHCLClientNetworkOverride(hcl?: string): boolean {
  if (!hcl) return false;
  for (const rawLine of hcl.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$|#.*$/, '').trim();
    if (!line) continue;
    if (/^(?:preferred_address_family|network_interface)\s*=/.test(line)) {
      return true;
    }
  }
  return false;
}

export function preferredAddressFamilyLabel(
  family: string,
  tr: (zh: string, en: string) => string,
): string {
  switch (family) {
    case 'ipv4':
      return tr('优先 IPv4 (ipv4)', 'Prefer IPv4 (ipv4)');
    case 'ipv6':
      return tr('优先 IPv6 (ipv6)', 'Prefer IPv6 (ipv6)');
    case 'auto':
      return tr('自动探测 (不指定)', 'Auto-detect (omit)');
    default:
      return tr('继承集群默认', 'Inherit cluster default');
  }
}
