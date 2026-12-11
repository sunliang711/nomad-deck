// Nomad, Vault and Consul clusters.
import { api, apiDelete, apiDownload, apiGet, apiPost, apiPut, apiUpload } from '../lib/api.ts';
import { API, seg, withQuery } from './path.ts';
import type { TaskAccepted } from './tasks.ts';

export type ClusterType = 'nomad' | 'vault' | 'consul';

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

// ---- Lifecycle shared by Nomad and Vault ----

/** Whether a node may be stopped without losing Raft quorum. */
export interface ClusterGate {
  allowed: boolean;
  reason: string;
  target: string;
  target_healthy: boolean;
  target_voter: boolean;
  voters: number;
  healthy_voters: number;
  failure_tolerance: number;
  single_node: boolean;
}

export interface DoctorCheck {
  node?: string;
  name: string;
  status: 'OK' | 'WARN' | 'FAIL';
  message: string;
  hint?: string;
}

export interface DoctorReport {
  cluster: string;
  ran_at: string;
  summary: string;
  checks: DoctorCheck[];
}

export interface ReconcileStep {
  task_id: string;
  action: string;
  node: string;
  unit: string;
  status: string;
  error?: string;
}

export interface ReconcileReport {
  steps: ReconcileStep[];
  resolved: boolean;
  message: string;
}

/** What an uninstall removes. */
export interface ClusterUninstallPlan {
  nodes: string[];
  unreachable_nodes?: string[];
  snapshots: number;
  warnings: string[];
}

/** Removes an undeployed cluster record; hosts are not touched. */
export function deleteCluster(id: string) {
  return apiDelete<void>(`${API}/clusters/${seg(id)}`);
}

export function deployCluster(id: string, input: { version: string; confirm_swap?: boolean; use_proxy?: boolean }) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(id)}/deploy`, input);
}

/** Rolling upgrade; drain_clients drains each Nomad client first and client_batch sets how many clients upgrade at a time. */
export function upgradeCluster(
  id: string,
  input: { version: string; confirm?: boolean; confirm_single_node?: boolean; use_proxy?: boolean; drain_clients?: boolean; client_batch?: number },
) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(id)}/upgrade`, input);
}

export function renewClusterCerts(id: string, input: { confirm_single_node?: boolean } = {}) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(id)}/certs/renew`, input);
}

export function rotateClusterCA(id: string, input: { current_password: string; confirm_single_node?: boolean }) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(id)}/ca/rotate`, input);
}

export function doctorCluster(id: string) {
  return apiPost<{ report: DoctorReport }>(`${API}/clusters/${seg(id)}/doctor`, {});
}

/** Compares the stored cluster state with the live cluster and repairs it. */
export function reconcileCluster(id: string) {
  return apiPost<{ report: ReconcileReport }>(`${API}/clusters/${seg(id)}/reconcile`, {});
}

export function getClusterGate(id: string, nodeId: string) {
  return apiGet<{ gate: ClusterGate }>(withQuery(`${API}/clusters/${seg(id)}/gate`, { node_id: nodeId }));
}

export function planClusterUninstall(id: string) {
  return apiPost<{ plan: ClusterUninstallPlan | null }>(`${API}/clusters/${seg(id)}/uninstall/plan`, {});
}

/** Starts, stops or restarts the product service on one member. */
export function clusterNodeService(id: string, nodeId: string, action: 'start' | 'stop' | 'restart', input: { confirm_single_node?: boolean } = {}) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(id)}/nodes/${seg(nodeId)}/service/${action}`, input);
}

/** Removes a member; force skips the graceful leave for an unreachable node. */
export function removeClusterNode(id: string, nodeId: string, force: boolean) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(id)}/nodes/${seg(nodeId)}/remove`, { force });
}

export function joinClusterNode(
  id: string,
  nodeId: string,
  input: { advertise_addr?: string; cluster_addr?: string; role?: string; confirm_swap?: boolean; use_proxy?: boolean },
) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(id)}/nodes/${seg(nodeId)}/join`, input);
}

// ---- Raft snapshots ----

export function createClusterSnapshot(id: string) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(id)}/snapshots`, {});
}

/** Registers a snapshot archive file; passphrase decrypts an encrypted archive. */
export function uploadClusterSnapshot(id: string, file: File, passphrase: string) {
  return apiUpload<{ snapshot_id: string }>(`${API}/clusters/${seg(id)}/snapshots/upload`, [['passphrase', passphrase]], file);
}

/** Downloads a snapshot archive; a blank passphrase downloads it unencrypted. */
export function downloadClusterSnapshot(id: string, snapshotId: string, input: { current_password: string; passphrase: string }, filename: string) {
  return apiDownload(`${API}/clusters/${seg(id)}/snapshots/${seg(snapshotId)}/download`, input, filename);
}

export function restoreClusterSnapshot(id: string, snapshotId: string, input: { current_password: string; force?: boolean; resume_task_id?: string }) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(id)}/snapshots/${seg(snapshotId)}/restore`, input);
}

export function deleteClusterSnapshot(id: string, snapshotId: string) {
  return apiDelete<void>(`${API}/clusters/${seg(id)}/snapshots/${seg(snapshotId)}`);
}
