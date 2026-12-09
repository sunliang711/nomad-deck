// Nomad cluster operations.
import { apiGet, apiPost } from '../lib/api.ts';
import type { HostVolume } from './clusters.ts';
import { API, seg } from './path.ts';
import type { TaskAccepted } from './tasks.ts';

/**
 * Adds a host volume to the given client nodes. A task is returned when the
 * cluster is deployed (directories are created and the clients restart);
 * otherwise the volume is only saved to the node configuration.
 */
export function addHostVolume(
  clusterId: string,
  input: { volume: Required<HostVolume>; node_ids: string[]; confirm_single_node: boolean },
) {
  return apiPost<TaskAccepted | undefined>(`${API}/nomad/${seg(clusterId)}/host-volumes`, input);
}

export interface NomadNamespace {
  name: string;
  description: string;
  meta?: Record<string, string>;
}

export function listNamespaces(clusterId: string) {
  return apiGet<{ namespaces: NomadNamespace[] }>(`${API}/nomad/${seg(clusterId)}/namespaces`);
}
