// Nomad and Vault clusters.
import { api } from '../lib/api.ts';
import { API, withQuery } from './path.ts';

export type ClusterType = 'nomad' | 'vault';

export interface Cluster {
  id: string;
  name: string;
  type: ClusterType;
  mode: string;
  tls_enabled: boolean;
  public_api_url: string;
  init_state: string;
  maintenance_mode: boolean;
  maintenance_reason: string;
  health_status: string;
  ca_expires_at: string | null;
  ca_cert_pem?: string;
  /** Cluster settings with stored secrets replaced by *_set flags. */
  settings: Record<string, unknown> | null;
  created_at: string | null;
}

/** Lists clusters, optionally of one type. */
export function listClusters(opts: { type?: ClusterType; signal?: AbortSignal } = {}) {
  return api<{ clusters: Cluster[] }>(withQuery(`${API}/clusters`, { type: opts.type }), { signal: opts.signal });
}
