// Nomad cluster operations.
import { apiDelete, apiGet, apiPost, apiPut } from '../lib/api.ts';
import type { ProxyTestResult } from '../lib/proxyChain.ts';
import type { HostVolume } from './clusters.ts';
import { API, seg, withQuery } from './path.ts';
import type { TaskAccepted } from './tasks.ts';

/**
 * JSON that Nomad returns and the control plane passes through unchanged
 * (allocations, deployments, evaluations, resource stats and the like). Its
 * shape follows the Nomad HTTP API, so it is not typed here.
 */
export type NomadJSON = ReturnType<typeof JSON.parse>;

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

// ---- Clients and allocation terminals ----

/** A Nomad client node and its allocations, as the Nomad API returns them. */
export interface NomadClientDetail {
  node: Record<string, any>;
  allocations: Array<Record<string, any>>;
}

export function getClientDetail(clusterId: string, nodeId: string) {
  return apiGet<NomadClientDetail>(`${API}/nomad/${seg(clusterId)}/clients/${seg(nodeId)}`);
}

/** One-time ticket for a terminal into a task: either a command or a named task action. */
export function createAllocExecTicket(clusterId: string, allocId: string, input: { task: string; command?: string[]; action?: string }) {
  return apiPost<{ ticket: string; expires_at: string }>(`${API}/nomad/${seg(clusterId)}/allocs/${seg(allocId)}/exec-ticket`, input);
}

/** WebSocket path of a task terminal opened with a ticket. */
export function allocExecPath(clusterId: string, allocId: string, ticket: string) {
  return `${API}/nomad/${seg(clusterId)}/allocs/${seg(allocId)}/exec?ticket=${seg(ticket)}`;
}

// ---- Cluster and member configuration ----

/** Result of testing the cluster proxy from one member. */
export interface NomadClusterProxyTestRow {
  node_id: string;
  node_name: string;
  /** The host default outbound proxy is set, so the host does not use the cluster proxy. */
  host_override: boolean;
  result?: ProxyTestResult;
  error?: string;
}

/**
 * Saves cluster settings (public API URL, UI, telemetry, job GC, CNI, proxy,
 * client defaults, custom HCL; omitted fields keep their value). Settings
 * rendered into node configuration return a rollout task.
 */
export function updateNomadSettings(clusterId: string, payload: Record<string, unknown>) {
  return apiPut<TaskAccepted | undefined>(`${API}/clusters/${seg(clusterId)}`, payload);
}

/** Tests an unsaved cluster proxy from every member; an omitted password uses the stored one. */
export function testNomadClusterProxy(clusterId: string, input: Record<string, unknown>) {
  return apiPost<{ results: NomadClusterProxyTestRow[] }>(`${API}/clusters/${seg(clusterId)}/proxy/test`, input);
}

export function revealNomadClusterProxyPassword(clusterId: string) {
  return apiPost<{ password: string }>(`${API}/clusters/${seg(clusterId)}/proxy/reveal`, {});
}

/**
 * Saves a member's configuration; an installed member rolls it out as a new
 * config generation (task returned).
 */
export function updateNomadNodeConfig(clusterId: string, nodeId: string, payload: Record<string, unknown>) {
  return apiPut<TaskAccepted | undefined>(`${API}/clusters/${seg(clusterId)}/nodes/${seg(nodeId)}/config`, payload);
}

/** Tests an unsaved artifact proxy from the member. */
export function testNomadArtifactProxy(clusterId: string, nodeId: string, input: Record<string, unknown>) {
  return apiPost<{ result: ProxyTestResult }>(`${API}/clusters/${seg(clusterId)}/nodes/${seg(nodeId)}/artifact-proxy/test`, input);
}

/** Switches the member back to its previous config generation. */
export function rollbackNomadNodeConfig(clusterId: string, nodeId: string, input: { confirm_single_node?: boolean } = {}) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(clusterId)}/nodes/${seg(nodeId)}/config/rollback`, input);
}

/** Rotates the Serf gossip encryption key on every member. */
export function rotateNomadGossip(clusterId: string, currentPassword: string) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(clusterId)}/gossip/rotate`, { current_password: currentPassword });
}

// ---- Status and snapshots (cluster endpoints with Nomad payloads) ----

/** Live state of one Nomad member: Raft state for servers, client state for clients. */
export interface NomadNodeStatus {
  node_id: string;
  name: string;
  role: string;
  api_addr: string;
  advertise_addr: string;
  cluster_host: string;
  reachable: boolean;
  version: string;
  installed_version: string;
  version_mismatch: boolean;
  raft_role: string;
  is_voter: boolean;
  autopilot_healthy: boolean;
  last_contact?: string;
  last_index?: number;
  client_status?: string;
  client_status_updated_at?: string;
  client_event?: { Message: string; Timestamp: string };
  scheduling_eligibility?: string;
  draining: boolean;
  node_pool?: string;
  docker_healthy?: boolean;
  config_generation: number;
  cert_expires_at: string | null;
  service_status: string;
  error?: string;
}

export interface NomadStatus {
  health_status: string;
  init_state: string;
  maintenance_mode: boolean;
  maintenance_reason: string;
  leader: string;
  versions: string[];
  versions_consistent: boolean;
  voters: number;
  healthy_voters: number;
  failure_tolerance: number | null;
  ready_clients: number;
  clients: number;
  raft_error?: string;
  health_reasons?: string[];
  nodes: NomadNodeStatus[];
}

export interface NomadSnapshot {
  id: string;
  product_version: string;
  credential_generation: string;
  size_bytes: number;
  sha256: string;
  trigger_type: string;
  triggered_by: string;
  created_at: string;
}

export function getNomadStatus(clusterId: string) {
  return apiGet<{ status: NomadStatus }>(`${API}/clusters/${seg(clusterId)}/status`);
}

export function listNomadSnapshots(clusterId: string) {
  return apiGet<{ snapshots: NomadSnapshot[] }>(`${API}/clusters/${seg(clusterId)}/snapshots`);
}

// ---- Governance: namespaces, node pools, ACL ----

export interface NomadNodePool {
  name: string;
  description: string;
  meta?: Record<string, string>;
  builtin: boolean;
  nodes: number;
  running_jobs: number;
}

export interface NomadACLPolicy {
  name: string;
  description: string;
  /** Present when one policy is read. */
  rules?: string;
}

/** A starter ACL policy. */
export interface NomadACLPolicyTemplate {
  name: string;
  label: string;
  label_en: string;
  description: string;
  description_en: string;
  rules: string;
}

export interface NomadACLRole {
  id?: string;
  name: string;
  description: string;
  policies: string[];
}

export interface NomadACLToken {
  accessor_id: string;
  name: string;
  type: string;
  policies: string[];
  roles: string[];
  create_time: string;
  expiration_time?: string;
}

/** A token with its secret, returned on creation or a password-verified reveal. */
export interface NomadIssuedToken extends NomadACLToken {
  secret_id: string;
}

/** A single-use link that signs into the Nomad UI. */
export interface NomadUILoginLink {
  login_url: string;
  ott_ttl_seconds: number;
  token_ttl: string;
}

function gov(clusterId: string) {
  return `${API}/nomad/${seg(clusterId)}`;
}

/** Creates (no name) or updates a namespace or node pool. */
export function putNomadTenant(
  clusterId: string,
  kind: 'namespaces' | 'node-pools',
  name: string | undefined,
  input: { name: string; description: string; meta?: Record<string, string> },
) {
  return name ? apiPut<void>(`${gov(clusterId)}/${kind}/${seg(name)}`, input) : apiPost<void>(`${gov(clusterId)}/${kind}`, input);
}

export function deleteNomadTenant(clusterId: string, kind: 'namespaces' | 'node-pools', name: string) {
  return apiDelete<void>(`${gov(clusterId)}/${kind}/${seg(name)}`);
}

export function listNodePools(clusterId: string) {
  return apiGet<{ node_pools: NomadNodePool[] }>(`${gov(clusterId)}/node-pools`);
}

export function listACLPolicies(clusterId: string) {
  return apiGet<{ policies: NomadACLPolicy[]; templates: NomadACLPolicyTemplate[] }>(`${gov(clusterId)}/acl/policies`);
}

export function getACLPolicy(clusterId: string, name: string) {
  return apiGet<{ policy: NomadACLPolicy }>(`${gov(clusterId)}/acl/policies/${seg(name)}`);
}

export function putACLPolicy(clusterId: string, name: string, input: { description: string; rules: string }) {
  return apiPut<void>(`${gov(clusterId)}/acl/policies/${seg(name)}`, input);
}

export function deleteACLPolicy(clusterId: string, name: string) {
  return apiDelete<void>(`${gov(clusterId)}/acl/policies/${seg(name)}`);
}

export function listACLRoles(clusterId: string) {
  return apiGet<{ roles: NomadACLRole[] }>(`${gov(clusterId)}/acl/roles`);
}

/** Creates (no id) or updates an ACL role. */
export function putACLRole(clusterId: string, id: string | undefined, input: { name: string; description: string; policies: string[] }) {
  return id
    ? apiPut<{ role: NomadACLRole }>(`${gov(clusterId)}/acl/roles/${seg(id)}`, input)
    : apiPost<{ role: NomadACLRole }>(`${gov(clusterId)}/acl/roles`, input);
}

export function deleteACLRole(clusterId: string, id: string) {
  return apiDelete<void>(`${gov(clusterId)}/acl/roles/${seg(id)}`);
}

export function listACLTokens(clusterId: string) {
  return apiGet<{ tokens: NomadACLToken[] }>(`${gov(clusterId)}/acl/tokens`);
}

/** Issues a client token; ttl empty means no expiry. */
export function createACLToken(clusterId: string, input: { name: string; policies: string[]; roles: string[]; ttl?: string }) {
  return apiPost<{ token: NomadIssuedToken }>(`${gov(clusterId)}/acl/tokens`, input);
}

export function revealACLToken(clusterId: string, accessorId: string, currentPassword: string) {
  return apiPost<{ token: NomadIssuedToken }>(`${gov(clusterId)}/acl/tokens/${seg(accessorId)}/reveal`, { current_password: currentPassword });
}

export function revokeACLToken(clusterId: string, accessorId: string) {
  return apiDelete<void>(`${gov(clusterId)}/acl/tokens/${seg(accessorId)}`);
}

export function revealManagementToken(clusterId: string, currentPassword: string) {
  return apiPost<{ management_token: string }>(`${gov(clusterId)}/management-token/reveal`, { current_password: currentPassword });
}

export function createNomadUILogin(clusterId: string, input: { current_password: string; target_url: string }) {
  return apiPost<NomadUILoginLink>(`${gov(clusterId)}/ui-login`, input);
}

function nomadPath(clusterId: string) {
  return `${API}/nomad/${seg(clusterId)}`;
}

/**
 * Path of the server-sent event stream that reports changes on the given
 * topics (for example "jobs", "allocs/<ns>/<job>").
 */
export function nomadWatchPath(clusterId: string, topics: string[]) {
  return withQuery(`${nomadPath(clusterId)}/watch`, { topics: topics.join(',') });
}

export function getAllocation(clusterId: string, allocId: string) {
  return apiGet<NomadJSON>(`${nomadPath(clusterId)}/allocs/${seg(allocId)}`);
}

export function getAllocationStats(clusterId: string, allocId: string) {
  return apiGet<NomadJSON>(`${nomadPath(clusterId)}/allocs/${seg(allocId)}/stats`);
}

/** Lists a directory of an allocation's file system. */
export function listAllocationFiles(clusterId: string, allocId: string, path: string) {
  return apiGet<NomadJSON>(`${nomadPath(clusterId)}/allocs/${seg(allocId)}/fs/ls?path=${encodeURIComponent(path)}`);
}

/** Reads the first bytes of a file in an allocation. */
export function readAllocationFile(clusterId: string, allocId: string, path: string, limit = 32768) {
  return apiGet<NomadJSON>(
    `${nomadPath(clusterId)}/allocs/${seg(allocId)}/fs/content/readat?path=${encodeURIComponent(path)}&offset=0&limit=${limit}`,
  );
}

/** Path that downloads a file of an allocation. */
export function allocationFileDownloadPath(clusterId: string, allocId: string, path: string) {
  return `${nomadPath(clusterId)}/allocs/${seg(allocId)}/fs/content/download?path=${encodeURIComponent(path)}`;
}

/** Path of the server-sent event stream that follows a task's stdout or stderr. */
export function allocationLogStreamPath(clusterId: string, allocId: string, task: string, stream: string) {
  return `${nomadPath(clusterId)}/allocs/${seg(allocId)}/logs/stream?task=${encodeURIComponent(task)}&type=${stream}&follow=true`;
}

/** Restarts a task of an allocation, or the whole allocation when task is empty. */
export function restartAllocation(clusterId: string, allocId: string, task: string) {
  return apiPost(`${nomadPath(clusterId)}/allocs/${seg(allocId)}/restart`, { task });
}

export function stopAllocation(clusterId: string, allocId: string) {
  return apiPost(`${nomadPath(clusterId)}/allocs/${seg(allocId)}/stop`, {});
}

/** Promotes, pauses, resumes or fails a deployment. */
export function deploymentAction(clusterId: string, deploymentId: string, action: 'promote' | 'pause' | 'resume' | 'fail') {
  return apiPost(`${nomadPath(clusterId)}/deployments/${seg(deploymentId)}/${action}`, {});
}

/** Reads one workbench view of the cluster. */
export function getNomadView(
  clusterId: string,
  view: 'clients' | 'servers' | 'topology' | 'volumes' | 'plugins' | 'variables' | 'evaluations',
) {
  return apiGet<NomadJSON>(`${nomadPath(clusterId)}/${view}`);
}

/** Searches jobs, allocations, nodes and other objects by prefix. */
export function searchNomad(clusterId: string, query: string) {
  return apiGet<NomadJSON>(`${nomadPath(clusterId)}/search?q=${encodeURIComponent(query)}`);
}

export function setClientEligibility(clusterId: string, nodeId: string, eligible: boolean) {
  return apiPost(`${nomadPath(clusterId)}/clients/${seg(nodeId)}/eligibility`, { eligible });
}

/** Starts draining a client, or cancels a running drain. */
export function setClientDrain(clusterId: string, nodeId: string, cancel: boolean) {
  return apiPost(`${nomadPath(clusterId)}/clients/${seg(nodeId)}/drain`, { cancel });
}

export function deleteNomadVolume(clusterId: string, volumeId: string, namespace: string) {
  return apiDelete(`${nomadPath(clusterId)}/volumes/${encodeURIComponent(volumeId)}?namespace=${encodeURIComponent(namespace)}`);
}

function variableQuery(path: string, namespace: string) {
  return `path=${encodeURIComponent(path)}&namespace=${encodeURIComponent(namespace)}`;
}

/** Reads a variable including its values. */
export function revealNomadVariable(clusterId: string, path: string, namespace: string) {
  return apiPost<NomadJSON>(`${nomadPath(clusterId)}/variables/item/reveal?${variableQuery(path, namespace)}`, {});
}

/** Creates or replaces a variable; cas guards against concurrent changes. */
export function putNomadVariable(
  clusterId: string,
  path: string,
  namespace: string,
  input: { items: Record<string, string>; cas?: number },
) {
  return apiPut(`${nomadPath(clusterId)}/variables/item?${variableQuery(path, namespace)}`, input);
}

export function deleteNomadVariable(clusterId: string, path: string, namespace: string, cas: number) {
  return apiDelete(`${nomadPath(clusterId)}/variables/item?${variableQuery(path, namespace)}&cas=${cas}`);
}
