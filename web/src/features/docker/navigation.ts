export type DockerHostTab = 'overview' | 'config' | 'proxy' | 'inspect';

/** 在列表与详情之间保留矩阵筛选，不携带其它主机或集群的选择。 */
export function dockerMatrixPath(current = new URLSearchParams()): string {
  const params = new URLSearchParams();
  for (const key of ['q', 'mode']) {
    const value = current.get(key);
    if (value) params.set(key, value);
  }
  const query = params.toString();
  return `/docker${query ? `?${query}` : ''}`;
}

export function dockerHostPath(
  nodeId: string,
  tab: DockerHostTab = 'overview',
  current = new URLSearchParams(),
): string {
  const params = new URLSearchParams(dockerMatrixPath(current).split('?')[1]);
  if (tab !== 'overview') params.set('tab', tab);
  const query = params.toString();
  return `/docker/hosts/${encodeURIComponent(nodeId)}${query ? `?${query}` : ''}`;
}

/** 旧版单机入口统一跳转到对应详情，集群入口保持原有作用域。 */
export function legacyDockerHostPath(params: URLSearchParams): string | null {
  const nodeId = params.get('node');
  const tab = params.get('tab');
  if (!nodeId || tab === 'clusters') return null;
  return dockerHostPath(nodeId, tab === 'config' || tab === 'proxy' || tab === 'inspect' ? tab : 'overview', params);
}
