// Nomad workload identity integrations with Vault.
import { api } from '../lib/api.ts';
import { API } from './path.ts';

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
  last_applied_at: string | null;
  /** Result of the last health check, as stored. */
  last_doctor: unknown;
  roles: IntegrationRole[];
}

export function listIntegrations(opts: { signal?: AbortSignal } = {}) {
  return api<{ integrations: Integration[] }>(`${API}/integrations`, { signal: opts.signal });
}
