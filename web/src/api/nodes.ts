// Managed hosts: registration, connectivity, metrics, host proxies and file browsing.
import { apiDelete, apiGet, apiPost, apiPut } from '../lib/api.ts';
import type { ControlPlaneProxy, EffectiveProxy, ProxyTestResult } from '../lib/proxyChain.ts';
import { API, seg, withQuery } from './path.ts';

export interface DiskMount {
  device: string;
  fs_type?: string;
  mount_point: string;
  total_bytes: number;
  used_bytes: number;
  avail_bytes: number;
  percent: number;
}

/** A proxy setting without its password. */
export interface ScopedProxyView {
  mode: string;
  url?: string;
  username?: string;
  no_proxy?: string[];
  password_set?: boolean;
}

/** A managed host. The disk_* summary is the mount that holds disk_default_path. */
export interface Node {
  id: string;
  name: string;
  host: string;
  ssh_port: number;
  ssh_user: string;
  ssh_key_id: string;
  use_sudo: boolean;
  sudo_ready: boolean;
  selinux_mode: string;
  swap_enabled: boolean;
  os_family: string;
  os_codename: string;
  package_manager: string;
  docker_mode: string;
  docker_status: string;
  docker_version: string;
  machine_id: string;
  address_aliases: string[];
  time_sync: string;
  clock_skew_ms: number;
  host_key_fingerprint: string;
  os_info: string;
  arch: string;
  cpu_cores: number;
  cpu_percent: number;
  mem_total_bytes: number;
  mem_used_bytes: number;
  mem_percent: number;
  disk_mount: string;
  disk_default_path: string;
  disk_total_bytes: number;
  disk_used_bytes: number;
  disk_avail_bytes: number;
  disk_percent: number;
  disk_mounts: DiskMount[];
  is_control_plane_host: boolean;
  control_plane_in_docker: boolean;
  status: string;
  last_error?: string;
  last_checked_at: string | null;
  labels: Record<string, string> | null;
  notes: string;
  outbound_proxy?: ScopedProxyView;
  created_at: string | null;
  updated_at: string | null;
}

/** What a connectivity test learned about a host. */
export interface NodeProbe {
  raw: Record<string, string>;
  arch: string;
  kernel: string;
  os_info: string;
  os_family: string;
  os_codename: string;
  package_manager: string;
  is_root: boolean;
  sudo_ready: boolean;
  selinux: string;
  swap_enabled: boolean;
  swap_encrypted: boolean;
  machine_id: string;
  product_uuid?: string;
  mac_addrs?: string[];
  time_sync: string;
  clock_skew_ms: number;
  docker_mode: string;
  docker_status: string;
  docker_version: string;
  opt_writable: boolean;
  cpu_cores: number;
  cpu_percent: number;
  mem_total_bytes: number;
  mem_used_bytes: number;
  mem_percent: number;
  disk_mount: string;
  disk_total_bytes: number;
  disk_used_bytes: number;
  disk_avail_bytes: number;
  disk_percent: number;
  disk_mounts?: DiskMount[];
  tools: Record<string, boolean>;
  missing_tools: string[];
}

/** A host with its probe result; clone_peers lists hosts that share its machine identity. */
export interface NodeProbeResult {
  node: Node;
  probe: NodeProbe;
  warnings: string[];
  clone_peers?: string[];
}

export interface NodeInput {
  name: string;
  host: string;
  ssh_port: number;
  ssh_user: string;
  ssh_key_id: string;
  use_sudo: boolean;
  notes: string;
  labels?: Record<string, string>;
}

export function listNodes() {
  return apiGet<{ nodes: Node[] }>(`${API}/nodes`);
}

/** A host with its last probe; probe is {} before the first connectivity test. */
export function getNode(id: string) {
  return apiGet<{ node: Node; probe: Partial<NodeProbe>; warnings: string[]; clone_peers: string[] | null }>(
    `${API}/nodes/${seg(id)}`,
  );
}

export function createNode(input: NodeInput) {
  return apiPost<{ node: Node }>(`${API}/nodes`, input);
}

export function updateNode(id: string, input: NodeInput) {
  return apiPut<{ node: Node }>(`${API}/nodes/${seg(id)}`, input);
}

export function deleteNode(id: string) {
  return apiDelete<void>(`${API}/nodes/${seg(id)}`);
}

/** Installs the host's SSH key with a one-time password; the password is not stored. */
export function pushNodeKey(id: string, password: string) {
  return apiPost<void>(`${API}/nodes/${seg(id)}/push-key`, { password });
}

/** Connects over SSH and probes the host. */
export function testNode(id: string) {
  return apiPost<NodeProbeResult>(`${API}/nodes/${seg(id)}/test`);
}

/** Regenerates /etc/machine-id on a cloned host and probes it again. */
export function resetNodeMachineID(id: string) {
  return apiPost<NodeProbeResult>(`${API}/nodes/${seg(id)}/reset-machine-id`, {});
}

/** Forgets the stored SSH host key so the next connection trusts the new one. */
export function resetNodeFingerprint(id: string, currentPassword: string) {
  return apiPost<void>(`${API}/nodes/${seg(id)}/reset-fingerprint`, { current_password: currentPassword });
}

export function refreshNodeMetrics(id: string) {
  return apiPost<{ node: Node }>(`${API}/nodes/${seg(id)}/metrics`, {});
}

/** Collects metrics from every host; ok and failed count the hosts. */
export function refreshAllNodeMetrics() {
  return apiPost<{ nodes: Node[]; ok: number; failed: number }>(`${API}/nodes/metrics/refresh`, {});
}

// ---- Host proxies ----

export type HostProxyScope = 'outbound' | 'pkg_manager';

export interface HostProxyEffective {
  cluster: EffectiveProxy;
  host_default: EffectiveProxy;
  pkg_manager: EffectiveProxy;
  docker_pull: EffectiveProxy;
  /** Present only when the host runs a Nomad client. */
  artifact?: EffectiveProxy;
}

/** Every proxy layer of a host with the values each consumer actually uses. */
export interface HostProxyView {
  node_id: string;
  control_plane: ControlPlaneProxy;
  cluster?: { id: string; name: string; proxy?: ScopedProxyView };
  outbound_proxy?: ScopedProxyView;
  pkg_proxy?: ScopedProxyView;
  docker_pull_proxy?: ScopedProxyView;
  artifact_proxy?: ScopedProxyView;
  docker_mode: string;
  nomad_client: boolean;
  effective: HostProxyEffective;
}

/**
 * Host proxy changes: an omitted field keeps the setting, null clears it;
 * an omitted password keeps the stored one.
 */
export interface HostProxyInput {
  outbound_proxy?: Record<string, unknown> | null;
  outbound_proxy_password?: string;
  pkg_proxy?: Record<string, unknown> | null;
  pkg_proxy_password?: string;
}

export interface HostProxyTestInput {
  scope: HostProxyScope;
  /** Proxy to test; null tests what the scope inherits. */
  proxy: Record<string, unknown> | null;
  password?: string;
  target_url?: string;
}

/** What re-applying the host default outbound proxy would restart. */
export interface HostProxySyncPreview {
  docker: boolean;
  nomad_cluster?: string;
  requires_single_confirm: boolean;
}

export function getHostProxy(id: string) {
  return apiGet<{ proxy: HostProxyView }>(`${API}/nodes/${seg(id)}/proxy`);
}

export function putHostProxy(id: string, input: HostProxyInput) {
  return apiPut<{ proxy: HostProxyView; outbound_changed: boolean; pkg_changed: boolean }>(`${API}/nodes/${seg(id)}/proxy`, input);
}

export function testHostProxy(id: string, input: HostProxyTestInput) {
  return apiPost<{ result: ProxyTestResult }>(`${API}/nodes/${seg(id)}/proxy/test`, input);
}

/** Reveals the password of a host proxy layer; docker_pull and artifact are the consumer-level settings. */
export function revealHostProxyPassword(id: string, scope: HostProxyScope | 'docker_pull' | 'artifact') {
  return apiPost<{ password: string }>(`${API}/nodes/${seg(id)}/proxy/reveal`, { scope });
}

export function previewHostProxySync(id: string) {
  return apiGet<HostProxySyncPreview>(`${API}/nodes/${seg(id)}/outbound-proxy/sync/preview`);
}

/** Re-applies the host default outbound proxy to Docker and the Nomad client. */
export function syncHostProxy(id: string, confirmSingleNode: boolean) {
  return apiPost<{ task_ids: string[]; count: number }>(`${API}/nodes/${seg(id)}/outbound-proxy/sync`, {
    confirm_single_node: confirmSingleNode,
  });
}

// ---- File browsing ----

export interface NodeFSEntry {
  name: string;
  path: string;
  is_dir: boolean;
  is_symlink: boolean;
  size: number;
  mod_time?: string;
  is_archive: boolean;
}

/** A read-only directory listing on a host. */
export interface NodeFSBrowseResult {
  node_id: string;
  node_name: string;
  path: string;
  parent: string;
  shortcuts: string[];
  truncated: boolean;
  entries: NodeFSEntry[];
}

/** Lists a directory on the host; an empty path starts at the default location. */
export function browseNodeFS(id: string, path?: string) {
  return apiGet<NodeFSBrowseResult>(withQuery(`${API}/nodes/${seg(id)}/fs/browse`, { path }));
}

// ---- Host terminal ----

/** One-time ticket for an SSH terminal on the host; the password is required when the session asks for it again. */
export function createHostTerminalTicket(id: string, input: { current_password?: string } = {}) {
  return apiPost<{ ticket: string; expires_at: string }>(`${API}/nodes/${seg(id)}/terminal-ticket`, input);
}

/** WebSocket path of a host terminal opened with a ticket. */
export function hostTerminalPath(id: string, ticket: string) {
  return `${API}/nodes/${seg(id)}/terminal?ticket=${seg(ticket)}`;
}
