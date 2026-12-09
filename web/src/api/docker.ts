// Docker Engine on managed hosts and Nomad cluster Docker policy.
import { apiGet, apiPost, apiPut } from '../lib/api.ts';
import type { InspectResult } from '../features/docker/inspect.ts';
import type { ControlPlaneProxy, EffectiveProxy, ProxyTestResult } from '../lib/proxyChain.ts';
import type { ScopedProxyView } from './nodes.ts';
import { API, seg } from './path.ts';
import type { TaskAccepted } from './tasks.ts';

/** A pull proxy setting as stored, without its password. */
export interface DockerPullProxy {
  mode: string;
  url?: string;
  username?: string;
  no_proxy?: string[];
}

/** Docker Engine configuration: cluster defaults or a host's overrides; empty fields inherit. */
export interface DockerConfigView {
  version?: string;
  auto_install?: boolean;
  registry_mirrors?: string[];
  /** Host only: drop the cluster registry mirrors. */
  clear_registry_mirrors?: boolean;
  data_root?: string;
  log_max_size?: string;
  log_max_file?: number;
  pull_proxy?: DockerPullProxy;
  extra_daemon_json?: Record<string, unknown>;
  pull_proxy_password_set: boolean;
}

/** Docker Engine state and configuration layers of one host. */
export interface DockerView {
  node_id: string;
  mode: string;
  status: string;
  version: string;
  cluster_id?: string;
  repository?: string;
  unsupported_reason?: string;
  host_config: DockerConfigView;
  effective: DockerConfigView;
  cluster_defaults?: DockerConfigView;
  host_outbound_proxy?: ScopedProxyView;
  pull_proxy_effective: EffectiveProxy;
  pull_proxy_inherited: EffectiveProxy;
  control_plane_proxy: ControlPlaneProxy;
  /** synced, pending or unknown; empty without Docker. */
  config_state?: string;
}

/** Install, adopt or upgrade options; confirm accepts a major version change. */
export interface DockerInstallInput {
  version: string;
  use_proxy?: boolean;
  confirm?: boolean;
  drain?: boolean;
  allow_interruption?: boolean;
}

export interface DockerUpgradePlanItem {
  node_id: string;
  node: string;
  mode: string;
  current_version: string;
  action: 'upgrade' | 'skip';
  kind?: 'in_place' | 'drain';
  reason: string;
}

export interface DockerUpgradePlan {
  target_version: string;
  items: DockerUpgradePlanItem[];
}

/** Docker state of a cluster's client, as compared with the cluster template. */
export interface ClusterDockerHost {
  node_id: string;
  node: string;
  mode: string;
  version: string;
  config_state: string;
}

export interface DockerBatchInstallResult {
  node_id: string;
  task_id?: string;
  error?: string;
}

/** Resources to remove; deleting volumes requires the current account password. */
export interface DockerPruneInput {
  images: string[];
  containers: string[];
  volumes: string[];
  build_cache: boolean;
  current_password?: string;
}

function nodeDocker(nodeId: string) {
  return `${API}/nodes/${seg(nodeId)}/docker`;
}

function clusterDocker(clusterId: string) {
  return `${API}/clusters/${seg(clusterId)}/docker`;
}

// ---- Hosts ----

export function getDocker(nodeId: string) {
  return apiGet<{ docker: DockerView }>(nodeDocker(nodeId));
}

/** install: managed install; adopt: take over an existing engine; upgrade: managed upgrade. */
export function runDockerAction(nodeId: string, action: 'install' | 'adopt' | 'upgrade', input: DockerInstallInput) {
  return apiPost<TaskAccepted>(`${nodeDocker(nodeId)}/${action}`, input);
}

/**
 * Saves the host's Docker overrides (payload from buildDockerConfigPayload).
 * A task is returned when Docker is installed and the change is applied;
 * otherwise the configuration is only stored.
 */
export function putDockerConfig(nodeId: string, payload: Record<string, unknown>) {
  return apiPut<TaskAccepted | undefined>(`${nodeDocker(nodeId)}/config`, payload);
}

export function testDockerPullProxy(nodeId: string, payload: Record<string, unknown>) {
  return apiPost<{ result: ProxyTestResult }>(`${nodeDocker(nodeId)}/proxy-test`, payload);
}

/** Live read-only inspection over SSH: disk usage, images, containers, volumes and config drift. */
export function inspectDocker(nodeId: string) {
  return apiGet<{ inspect: InspectResult | null }>(`${nodeDocker(nodeId)}/inspect`);
}

export function pruneDocker(nodeId: string, input: DockerPruneInput) {
  return apiPost<TaskAccepted>(`${nodeDocker(nodeId)}/prune`, input);
}

/** Starts one install task per host; version empty uses each host's cluster default. */
export function installDockerBatch(input: { node_ids: string[]; version?: string }) {
  return apiPost<{ results: DockerBatchInstallResult[] }>(`${API}/docker/install-batch`, input);
}

// ---- Clusters ----

export function getClusterDockerStatus(clusterId: string) {
  return apiGet<{ hosts: ClusterDockerHost[] }>(`${clusterDocker(clusterId)}/status`);
}

/** Saves the cluster's Docker template; hosts are not changed until the template is applied. */
export function putClusterDockerDefaults(clusterId: string, payload: Record<string, unknown>) {
  return apiPut<void>(`${clusterDocker(clusterId)}/defaults`, payload);
}

/** Re-applies the template to pending hosts one at a time; drain moves workloads away first. */
export function applyClusterDocker(clusterId: string, input: { drain: boolean; all?: boolean }) {
  return apiPost<TaskAccepted>(`${clusterDocker(clusterId)}/apply`, input);
}

export function planClusterDockerUpgrade(clusterId: string, version: string) {
  return apiPost<{ plan: DockerUpgradePlan | null }>(`${clusterDocker(clusterId)}/upgrade/plan`, { version });
}

export function upgradeClusterDocker(clusterId: string, input: DockerInstallInput) {
  return apiPost<TaskAccepted>(`${clusterDocker(clusterId)}/upgrade`, input);
}
