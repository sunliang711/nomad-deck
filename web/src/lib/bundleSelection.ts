export type BundleSelection = {
  items: string[];
  integration_id?: string;
  nomad_cluster_id?: string;
  vault_cluster_id?: string;
  namespace?: string;
  paths?: string[];
};

export type WorkloadScopeType = 'integration' | 'nomad' | 'vault' | '';
export type WorkloadScopeField = 'integration_id' | 'nomad_cluster_id' | 'vault_cluster_id' | '';

export const legacySelection = (history: string[] = []): BundleSelection => ({
  items: ['system_settings', 'infrastructure', 'job_templates', 'cron_jobs', 'admins', ...history],
});

export function workloadScopeType(items: string[]): WorkloadScopeType {
  const hasJobs = items.includes('nomad_jobs');
  const hasKV = items.includes('vault_kv');
  if (items.includes('vault_jwt_roles') || (hasJobs && hasKV)) return 'integration';
  if (hasJobs) return 'nomad';
  if (hasKV) return 'vault';
  return '';
}

export function workloadScopeField(scopeType: WorkloadScopeType): WorkloadScopeField {
  if (scopeType === 'nomad') return 'nomad_cluster_id';
  if (scopeType === 'vault') return 'vault_cluster_id';
  if (scopeType === 'integration') return 'integration_id';
  return '';
}

export function toggleBundleItem(value: BundleSelection, id: string, checked: boolean): BundleSelection {
  const prevScope = workloadScopeType(value.items);
  const items = checked
    ? value.items.includes(id)
      ? value.items
      : [...value.items, id]
    : value.items.filter((item) => item !== id);
  const nextScope = workloadScopeType(items);
  if (nextScope === prevScope) {
    return { ...value, items };
  }
  return {
    ...value,
    items,
    integration_id: '',
    nomad_cluster_id: '',
    vault_cluster_id: '',
  };
}

export function parseKVPaths(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((path) => path.trim())
    .filter(Boolean);
}

export function hasMissingWorkloadSource(value: BundleSelection): boolean {
  const scopeType = workloadScopeType(value.items);
  if (!scopeType) return false;
  const field = workloadScopeField(scopeType);
  return !field || !value[field];
}

export function applyScopeDraft(
  value: BundleSelection,
  draft: { sourceId: string; namespace: string; pathText: string },
): BundleSelection {
  const scopeType = workloadScopeType(value.items);
  const field = workloadScopeField(scopeType);
  const next: BundleSelection = {
    ...value,
    integration_id: '',
    nomad_cluster_id: '',
    vault_cluster_id: '',
  };
  if (field) {
    next[field] = draft.sourceId;
  }
  if (value.items.includes('nomad_jobs') || value.items.includes('vault_jwt_roles')) {
    next.namespace = draft.namespace;
  }
  if (value.items.includes('vault_kv')) {
    next.paths = parseKVPaths(draft.pathText);
  }
  return next;
}
