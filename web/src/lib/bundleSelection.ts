export type BundleSelection = { items: string[] };

export type WorkloadScopeType = 'integration' | 'nomad' | 'vault' | 'consul' | '';

export const DEFAULT_BUNDLE_SELECTION_ITEMS = ['nomad_jobs', 'vault_kv', 'consul_kv', 'vault_jwt_roles', 'safekeep_config', 'smtp_config'] as const;

export const defaultBundleSelection = (): BundleSelection => ({
  items: [...DEFAULT_BUNDLE_SELECTION_ITEMS],
});

export const legacySelection = (history: string[] = []): BundleSelection => ({
  items: ['system_settings', 'infrastructure', 'job_templates', 'cron_jobs', 'admins', ...history],
});

export function workloadScopeType(items: string[]): WorkloadScopeType {
  const hasJobs = items.includes('nomad_jobs');
  const hasKV = items.includes('vault_kv');
  const hasConsulKV = items.includes('consul_kv');
  if (items.includes('vault_jwt_roles') || (hasJobs && hasKV)) return 'integration';
  if (hasJobs) return 'nomad';
  if (hasKV) return 'vault';
  if (hasConsulKV) return 'consul';
  return '';
}

// toggleBundleItem emits categories only, including when editing an older backup configuration.
export function toggleBundleItem(value: BundleSelection, id: string, checked: boolean): BundleSelection {
  if (!checked) return { items: value.items.filter((item) => item !== id) };
  return { items: value.items.includes(id) ? value.items : [...value.items, id] };
}
