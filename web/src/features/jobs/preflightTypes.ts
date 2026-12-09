// Preflight checks reported by job validation and the quick fixes they offer.

export interface PreflightFixAction {
  type: 'vault_role' | 'vault_kv' | 'link';
  label?: string;
  label_en?: string;
  path?: string;
  // vault_role
  integration_id?: string;
  integration_name?: string;
  role_id?: string;
  role_name?: string;
  policy_name?: string;
  token_period?: string;
  namespace?: string;
  policy_mode?: string;
  secret_paths?: string[];
  custom_policy_hcl?: string;
  needs_apply_only?: boolean;
  // vault_kv
  vault_cluster_id?: string;
  vault_cluster?: string;
  mount?: string;
  secret_path?: string;
  required_keys?: string[];
  optional_keys?: string[];
  existing_keys?: string[];
  missing_keys?: string[];
}

export interface PreflightCheck {
  id: string;
  kind: string;
  status: 'ok' | 'error' | 'warning';
  title: string;
  title_en?: string;
  detail: string;
  detail_en?: string;
  fix_action?: PreflightFixAction;
}
