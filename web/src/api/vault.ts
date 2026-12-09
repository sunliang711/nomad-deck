// Vault clusters: live status, key custody, policies, auth methods and KV.
import { api, apiDelete, apiDownload, apiGet, apiPost, apiPut, apiUpload } from '../lib/api.ts';
import type { VaultCustody } from './clusters.ts';
import { API, seg, withQuery } from './path.ts';
import type { TaskAccepted } from './tasks.ts';

/** Live state of one Vault member. */
export interface VaultNodeStatus {
  node_id: string;
  name: string;
  api_addr: string;
  advertise_addr: string;
  cluster_host: string;
  reachable: boolean;
  initialized: boolean;
  sealed: boolean;
  raft_role: string;
  is_voter: boolean;
  version: string;
  enterprise: boolean;
  error?: string;
  autopilot_healthy: boolean;
  last_contact: string;
  last_index: number;
  installed_version: string;
  version_mismatch: boolean;
  config_generation: number;
  cert_expires_at: string | null;
  service_status: string;
  last_synced_at: string | null;
}

export interface VaultStatus {
  health_status: string;
  init_state: string;
  maintenance_mode: boolean;
  maintenance_reason: string;
  active_node: string;
  versions: string[];
  versions_consistent: boolean;
  voters: number;
  healthy_voters: number;
  failure_tolerance: number | null;
  raft_error?: string;
  nodes: VaultNodeStatus[];
}

export interface VaultSnapshot {
  id: string;
  product_version: string;
  seal_generation: number | null;
  credential_generation: string;
  size_bytes: number;
  sha256: string;
  trigger_type: string;
  triggered_by: string;
  created_at: string;
}

/** An unseal key generation (Shamir shares and threshold), without key material. */
export interface VaultKeyGeneration {
  generation: number;
  state: string;
  key_shares: number;
  key_threshold: number;
  created_at: string;
  activated_at: string | null;
  retired_at: string | null;
}

export interface VaultAuthMount {
  path: string;
  type: string;
  description: string;
  accessor: string;
}

export interface VaultKVMount {
  path: string;
  version: number;
  description: string;
}

export interface VaultKVSecret {
  data: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export interface VaultKVImportResult {
  imported: number;
  skipped: number;
  failed: string[];
}

/** A single-use response-wrapped link that signs into the Vault UI. */
export interface VaultUILoginLink {
  login_url: string;
  wrap_ttl_seconds: number;
  token_ttl: string;
}

function vault(clusterId: string) {
  return `${API}/vault/${seg(clusterId)}`;
}

// ---- Status and snapshots (cluster endpoints with Vault payloads) ----

/** Probes every member and returns the live status. */
export function getVaultStatus(clusterId: string) {
  return apiGet<{ status: VaultStatus }>(`${API}/clusters/${seg(clusterId)}/status`);
}

export function listVaultSnapshots(clusterId: string) {
  return apiGet<{ snapshots: VaultSnapshot[] }>(`${API}/clusters/${seg(clusterId)}/snapshots`);
}

// ---- Key custody ----

export function listKeyGenerations(clusterId: string) {
  return apiGet<{ generations: VaultKeyGeneration[] }>(`${vault(clusterId)}/key-generations`);
}

/** Initializes Vault and stores the unseal shares in custody. */
export function initVault(clusterId: string, input: { key_shares: number; key_threshold: number }) {
  return apiPost<TaskAccepted>(`${vault(clusterId)}/init`, input);
}

/** Unseals the given members, or every member when node_ids is empty. */
export function unsealVault(clusterId: string, input: { node_ids?: string[] } = {}) {
  return apiPost<TaskAccepted>(`${vault(clusterId)}/unseal`, input);
}

/** Seals the cluster; auto-unseal is suppressed until cleared. */
export function sealVault(clusterId: string, input: { node_ids?: string[]; reason?: 'manual_seal' | 'incident_lock' } = {}) {
  return apiPost<TaskAccepted>(`${vault(clusterId)}/seal`, input);
}

/** Toggles auto-unseal, or clears the auto-unseal suppression (password required). */
export function updateVaultCustody(clusterId: string, input: { auto_unseal_by_deck?: boolean; clear_suppression?: boolean; current_password?: string }) {
  return apiPut<{ custody: VaultCustody | null }>(`${vault(clusterId)}/custody`, input);
}

export function rekeyVault(clusterId: string, input: { current_password: string; key_shares?: number; key_threshold?: number }) {
  return apiPost<TaskAccepted>(`${vault(clusterId)}/rekey`, input);
}

/** Issues a new operational admin token from the custodied unseal shares. */
export function recoverVaultAdminToken(clusterId: string, currentPassword: string) {
  return apiPost<TaskAccepted>(`${vault(clusterId)}/custody/recover-token`, { current_password: currentPassword });
}

/** Downloads the offline recovery backup (.ndvkb); a blank passphrase exports it unencrypted. */
export function downloadVaultCustodyBackup(clusterId: string, input: { current_password: string; passphrase: string }, filename: string) {
  return apiDownload(`${vault(clusterId)}/custody/backup`, input, filename);
}

/** Reconstructs a temporary root token; it is not stored by the control plane. */
export function generateVaultRootToken(clusterId: string, currentPassword: string) {
  return apiPost<{ root_token: string }>(`${vault(clusterId)}/root-token`, { current_password: currentPassword });
}

export function revokeVaultToken(clusterId: string, token: string) {
  return apiPost<void>(`${vault(clusterId)}/root-token/revoke`, { token });
}

export function createVaultUILogin(clusterId: string, input: { current_password: string; target_url: string }) {
  return apiPost<VaultUILoginLink>(`${vault(clusterId)}/ui-login`, input);
}

// ---- Auth methods and policies ----

export function listVaultAuth(clusterId: string) {
  return apiGet<{ auth: VaultAuthMount[] }>(`${vault(clusterId)}/auth`);
}

export function enableVaultAuth(clusterId: string, input: { path: string; type: string; description: string }) {
  return apiPost<void>(`${vault(clusterId)}/auth`, input);
}

export function disableVaultAuth(clusterId: string, path: string) {
  return apiDelete<void>(withQuery(`${vault(clusterId)}/auth`, { path }));
}

export function listVaultPolicies(clusterId: string) {
  return apiGet<{ policies: string[] }>(`${vault(clusterId)}/policies`);
}

/** The HCL rules of a policy. */
export function getVaultPolicy(clusterId: string, name: string) {
  return apiGet<{ name: string; policy: string }>(`${vault(clusterId)}/policies/${seg(name)}`);
}

export function putVaultPolicy(clusterId: string, name: string, rules: string) {
  return apiPut<void>(`${vault(clusterId)}/policies/${seg(name)}`, { policy: rules });
}

export function deleteVaultPolicy(clusterId: string, name: string) {
  return apiDelete<void>(`${vault(clusterId)}/policies/${seg(name)}`);
}

// ---- KV ----

export function listKVMounts(clusterId: string) {
  return apiGet<{ mounts: VaultKVMount[] }>(`${vault(clusterId)}/kv/mounts`);
}

export function enableKVMount(clusterId: string, input: { path: string; description: string }) {
  return apiPost<void>(`${vault(clusterId)}/kv/mounts`, input);
}

/** Keys directly under a directory; subdirectories end with "/". */
export function listKV(clusterId: string, mount: string, path: string) {
  return apiGet<{ keys: string[] }>(withQuery(`${vault(clusterId)}/kv/list`, { mount, path }));
}

/** KV v2 metadata of a secret (versions, current_version, deletion state), as Vault returns it. */
export function getKVMetadata(clusterId: string, mount: string, path: string, opts: { signal?: AbortSignal; skipAuthPrompt?: boolean } = {}) {
  return api<{ metadata: Record<string, unknown> | null }>(
    withQuery(`${vault(clusterId)}/kv/metadata`, { mount, path }),
    { signal: opts.signal },
    { skipAuthPrompt: opts.skipAuthPrompt },
  );
}

export function readKV(clusterId: string, mount: string, path: string) {
  return apiGet<{ secret: VaultKVSecret | null }>(withQuery(`${vault(clusterId)}/kv/item`, { mount, path }));
}

/** Writes a secret; cas 0 creates it and fails if it exists, otherwise it must match the current version. */
export function writeKV(clusterId: string, mount: string, path: string, input: { data: Record<string, unknown>; cas?: number }) {
  return apiPut<{ result: Record<string, unknown> }>(withQuery(`${vault(clusterId)}/kv/item`, { mount, path }), input);
}

/** Deletes a secret version (soft-delete or destroy), or with delete-metadata every version and its metadata. */
export function deleteKV(clusterId: string, mount: string, path: string, mode: 'soft-delete' | 'destroy' | 'delete-metadata') {
  return apiDelete<void>(withQuery(`${vault(clusterId)}/kv/item`, { mount, path, mode }));
}

/** Downloads the secrets under a directory; a passphrase encrypts the archive (.ndkv). */
export function exportKV(clusterId: string, mount: string, path: string, passphrase: string) {
  return apiDownload(withQuery(`${vault(clusterId)}/kv/export`, { mount, path }), { passphrase });
}

export function importKV(clusterId: string, mount: string, path: string, file: File, passphrase: string) {
  return apiUpload<VaultKVImportResult>(withQuery(`${vault(clusterId)}/kv/import`, { mount, path }), [['passphrase', passphrase]], file);
}
