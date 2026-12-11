// Nomad workload identity integrations with Vault.
import { api, apiDelete, apiGet, apiPost, apiPut } from '../lib/api.ts';
import type { DoctorReport } from './clusters.ts';
import { API, seg } from './path.ts';
import type { TaskAccepted } from './tasks.ts';

export interface IntegrationStaticKey {
  kid: string;
  pem: string;
  last_seen: string;
}

export interface IntegrationConfig {
  aud: string[];
  jwks_mode: 'url' | 'static';
  jwks_url?: string;
  vault_address?: string;
  consul_address?: string;
  service_auth_method?: string;
  task_auth_method?: string;
  connect_mode?: 'prefer_colocated' | 'remote_only';
  default_role?: string;
  identity_ttl: string;
  applied_jwks_url?: string;
  applied_jwks_ca_sha256?: string;
  static_keys?: IntegrationStaticKey[];
}

export interface IntegrationRole {
  id: string;
  role_name: string;
  policy_name: string;
  policy_mode: string;
  secret_paths: string[];
  custom_policy_hcl: string;
  bound_claims: Record<string, string>;
  token_period: string;
  status: string;
  last_applied_at: string | null;
}

export interface Integration {
  id: string;
  name: string;
  integration_type: string;
  source_cluster_id: string;
  source_cluster: string;
  target_cluster_id: string;
  target_cluster: string;
  auth_path: string;
  config: IntegrationConfig;
  status: string;
  nomad_side_enabled: boolean;
  nomad_config_sha256: string;
  config_drifted: boolean;
  drift_reasons?: string[];
  consul_tokens_ready?: boolean;
  last_applied_at: string | null;
  /** Result of the last health check, as stored. */
  last_doctor: unknown;
  roles: IntegrationRole[];
}

export function listIntegrations(opts: { signal?: AbortSignal } = {}) {
  return api<{ integrations: Integration[] }>(`${API}/integrations`, { signal: opts.signal });
}

/** Integration settings; on update, omitted (null) fields keep their value. */
export interface IntegrationInput {
  integration_type?: string;
  name?: string;
  source_cluster_id?: string;
  target_cluster_id?: string;
  auth_path?: string;
  aud?: string[];
  /** url or static. */
  jwks_mode?: string;
  jwks_url?: string;
  vault_address?: string;
  consul_address?: string;
  service_auth_method?: string;
  task_auth_method?: string;
  connect_mode?: 'prefer_colocated' | 'remote_only';
  default_role?: string;
  identity_ttl?: string;
}

export interface IntegrationRoleInput {
  role_name: string;
  policy_name?: string;
  policy_mode: string;
  secret_paths: string[];
  custom_policy_hcl: string;
  bound_claims: Record<string, string>;
  token_period: string;
}

/** What applying the integration would write to Vault and Nomad. */
export interface IntegrationPlan {
  /** vault_only | vault_and_nomad | consul_only | consul_and_nomad. */
  scope: string;
  errors: string[];
  warnings: string[];
  auth_path: string;
  jwks_url: string;
  vault_address: string;
  consul_address?: string;
  service_auth_method?: string;
  task_auth_method?: string;
  colocated_nomad_nodes?: number;
  remote_nomad_nodes?: number;
  auth_config: Record<string, unknown>;
  policies: Record<string, string>;
  roles: Record<string, Record<string, unknown>>;
  nomad_server_hcl: string;
  nomad_client_hcl: string;
  nomad_config_sha256: string;
  mount_accessor?: string;
}

/**
 * Health check options: login_role runs the end-to-end JWT login probe job
 * with that role, secret_path also reads a KV path in it.
 */
export interface IntegrationDoctorInput {
  login_role?: string;
  secret_path?: string;
  denied_namespace?: string;
  driver?: string;
}

function integration(id: string) {
  return `${API}/integrations/${seg(id)}`;
}

export function getIntegration(id: string) {
  return apiGet<{ integration: Integration }>(integration(id));
}

export function createIntegration(input: IntegrationInput) {
  return apiPost<{ integration: Integration }>(`${API}/integrations`, input);
}

export function updateIntegration(id: string, input: IntegrationInput) {
  return apiPut<{ integration: Integration }>(integration(id), input);
}

/**
 * Removes the integration. A task is returned when its Vault and Nomad
 * configuration has to be cleaned up; an unapplied draft is removed at once.
 */
export function deleteIntegration(id: string, input?: { confirm_single_node?: boolean }) {
  return apiDelete<TaskAccepted | undefined>(integration(id), input);
}

/** Creates a role (no roleId) or replaces one; the change applies on the next apply. */
export function putIntegrationRole(id: string, roleId: string | undefined, input: IntegrationRoleInput) {
  return roleId
    ? apiPut<{ integration: Integration }>(`${integration(id)}/roles/${seg(roleId)}`, input)
    : apiPost<{ integration: Integration }>(`${integration(id)}/roles`, input);
}

export function deleteIntegrationRole(id: string, roleId: string) {
  return apiDelete<void>(`${integration(id)}/roles/${seg(roleId)}`);
}

export function planIntegration(id: string) {
  return apiPost<{ plan: IntegrationPlan }>(`${integration(id)}/plan`, {});
}

/** Applies the integration; confirm_single_node accepts restarting a single-node Nomad cluster. */
export function applyIntegration(id: string, input: { confirm_single_node?: boolean } = {}) {
  return apiPost<TaskAccepted>(`${integration(id)}/apply`, input);
}

export function doctorIntegration(id: string, input: IntegrationDoctorInput) {
  return apiPost<{ report: DoctorReport }>(`${integration(id)}/doctor`, input);
}

/** HCL of an example job that reads secret_path through the role. */
export function getIntegrationJobExample(id: string, input: { role: string; secret_path: string; template_kind: string; secret_keys?: string[] }) {
  return apiPost<{ hcl: string }>(`${integration(id)}/job-example`, input);
}
