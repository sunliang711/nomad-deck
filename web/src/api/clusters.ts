// Nomad and Vault clusters.
import { api, apiPost, apiPut } from '../lib/api.ts';
import { API, seg, withQuery } from './path.ts';
import type { TaskAccepted } from './tasks.ts';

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

export interface HostVolume {
  name: string;
  path: string;
  read_only?: boolean;
  create?: boolean;
}

/**
 * Member configuration as stored (secrets replaced by *_set flags). Only the
 * fields the UI reads are listed; the rest depends on the product.
 */
export interface MemberConfig {
  host_volumes?: HostVolume[];
  [key: string]: unknown;
}

export interface ClusterMember {
  node_id: string;
  name: string;
  host: string;
  role: string;
  advertise_addr: string;
  api_addr: string;
  cluster_addr: string;
  /** Intra-cluster host (Nomad RPC/Serf, Vault cluster_addr). */
  cluster_host: string;
  install_state: string;
  installed_version: string;
  service_status: string;
  raft_role: string;
  is_voter: boolean;
  is_sealed: boolean | null;
  config: MemberConfig | null;
  /** Nomad clients: cluster defaults plus the member's own settings. */
  effective_client?: MemberConfig;
  cert_expires_at: string | null;
  last_synced_at: string | null;
}

/** Vault unseal key custody. */
export interface VaultCustody {
  initialized: boolean;
  key_shares: number;
  key_threshold: number;
  seal_generation: number;
  admin_token_configured: boolean;
  admin_token_expires_at: string | null;
  root_token_present: boolean;
  auto_unseal_by_deck: boolean;
  unseal_suppressed_reason: string;
  initialized_at: string | null;
  last_unsealed_at: string | null;
}

export interface ClusterDetail {
  cluster: Cluster;
  nodes: ClusterMember[];
  /** Vault clusters only. */
  custody?: VaultCustody;
}

/** Result of checking a move of the intra-cluster address. */
export interface ClusterAddrCheck {
  /** False when the cluster cannot be migrated at all; reason says why and checks are not run. */
  eligible: boolean;
  reason?: string;
  node?: string;
  node_id?: string;
  advertise_addr?: string;
  current: string;
  target: string;
  candidates: string[];
  checks: Array<{ name: string; ok: boolean; detail: string }>;
  /** Every check passed and the target differs from the current address. */
  ok: boolean;
}

/** Lists clusters, optionally of one type. */
export function listClusters(opts: { type?: ClusterType; signal?: AbortSignal } = {}) {
  return api<{ clusters: Cluster[] }>(withQuery(`${API}/clusters`, { type: opts.type }), { signal: opts.signal });
}

export function getCluster(id: string) {
  return api<ClusterDetail>(`${API}/clusters/${seg(id)}`);
}

/**
 * Registers a cluster. The body is the product's create input (name, mode,
 * ports, members and product settings) plus type; unknown fields are rejected.
 */
export function createCluster(input: { type: ClusterType } & Record<string, unknown>) {
  return apiPost<{ cluster: Cluster }>(`${API}/clusters`, input);
}

export function renameCluster(id: string, name: string) {
  return apiPut<{ cluster: Cluster }>(`${API}/clusters/${seg(id)}/name`, { name });
}

/** Checks a target intra-cluster address; an empty target picks a candidate. */
export function checkClusterAddr(id: string, target: string) {
  return apiPost<{ check: ClusterAddrCheck }>(`${API}/clusters/${seg(id)}/cluster-addr/check`, { target });
}

export function migrateClusterAddr(id: string, target: string) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(id)}/cluster-addr/migrate`, { target });
}

/** Starts a task that packs the members' emergency credentials, encrypted with passphrase. */
export function exportNodeCredentials(id: string, input: { current_password: string; passphrase: string }) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(id)}/credentials/export`, input);
}

export function uninstallCluster(id: string, input: { confirm_name: string; current_password: string; force: boolean }) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(id)}/uninstall`, input);
}

/** Server-sent event stream of a member's service journal. */
export function nodeLogStreamURL(clusterId: string, nodeId: string, opts: { lines: number; follow: boolean }) {
  return withQuery(`${API}/clusters/${seg(clusterId)}/nodes/${seg(nodeId)}/logs/stream`, {
    lines: opts.lines,
    follow: opts.follow ? 'true' : 'false',
  });
}
