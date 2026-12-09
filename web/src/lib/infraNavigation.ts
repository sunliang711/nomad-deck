export type InfraTab = 'nodes' | 'keys';
export type InfraHostTab = 'overview' | 'preflight' | 'identity' | 'proxy' | 'firewall';

export function infraListPath(tab: InfraTab = 'nodes'): string {
  return tab === 'keys' ? '/infra?tab=keys' : '/infra';
}

export function infraHostPath(
  nodeId: string,
  tab: InfraHostTab = 'overview',
): string {
  const params = new URLSearchParams();
  if (tab !== 'overview') params.set('tab', tab);
  const query = params.toString();
  return `/infra/hosts/${encodeURIComponent(nodeId)}${query ? `?${query}` : ''}`;
}
