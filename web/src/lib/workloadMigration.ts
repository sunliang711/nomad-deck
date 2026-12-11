import type { WorkloadApplyResult, WorkloadOrigin, WorkloadPreview } from '../api/migration.ts';
import type { WorkloadScopeType } from './bundleSelection';

export type { WorkloadApplyResult, WorkloadOrigin, WorkloadPreview };

export type OriginImportState = {
  target: string;
  preview: WorkloadPreview | null;
  overwrite: string[];
  stopJobs: boolean;
  result: WorkloadApplyResult | null;
  busy: boolean;
  error: string;
};

export type OriginStatus = {
  key: 'select_target' | 'ready_to_preview' | 'blocked' | 'ready_to_apply' | 'imported' | 'partial_failed';
  tone: 'neutral' | 'blue' | 'amber' | 'red' | 'green';
};

export const emptyOriginState = (): OriginImportState => ({
  target: '',
  preview: null,
  overwrite: [],
  stopJobs: true,
  result: null,
  busy: false,
  error: '',
});

// sortWorkloadOrigins places Vault and Consul clusters before Nomad clusters so secrets and roles can be restored first.
export function sortWorkloadOrigins(origins: WorkloadOrigin[]): WorkloadOrigin[] {
  const rank = (type: WorkloadOrigin['type']) => (type === 'vault' ? 0 : type === 'consul' ? 1 : 2);
  return [...origins].sort((a, b) => rank(a.type) - rank(b.type));
}

export function getOriginStatus(state: OriginImportState): OriginStatus {
  if (state.result) {
    return state.result.failed
      ? { key: 'partial_failed', tone: 'red' }
      : { key: 'imported', tone: 'green' };
  }
  if (state.preview) {
    return state.preview.blocked.length > 0 || !state.preview.preview_token
      ? { key: 'blocked', tone: 'red' }
      : { key: 'ready_to_apply', tone: 'blue' };
  }
  if (state.target) {
    return { key: 'ready_to_preview', tone: 'amber' };
  }
  return { key: 'select_target', tone: 'neutral' };
}

export function summarizeOriginProgress(origins: WorkloadOrigin[], states: Record<string, OriginImportState>) {
  let completed = 0;
  let ready = 0;
  let blocked = 0;
  for (const origin of origins) {
    const status = getOriginStatus(states[origin.id] || emptyOriginState());
    if (status.key === 'imported') completed += 1;
    else if (status.key === 'ready_to_apply') ready += 1;
    else if (status.key === 'blocked' || status.key === 'partial_failed') blocked += 1;
  }
  return { total: origins.length, completed, ready, blocked };
}

// selectableConflictKeys returns keys of preview items that can be toggled for overwrite.
export function selectableConflictKeys(preview: WorkloadPreview | null): string[] {
  if (!preview) return [];
  return preview.items.filter((item) => Boolean(item.conflict && !item.skip)).map((item) => item.key);
}

// hasRestorableJobs reports whether the preview contains any root Nomad job that will be imported.
export function hasRestorableJobs(preview: WorkloadPreview | null): boolean {
  if (!preview) return false;
  return preview.items.some((item) => item.kind === 'job' && !item.skip);
}

// hasOverwritingJobs reports whether any conflicting root Nomad job is selected for overwrite.
export function hasOverwritingJobs(preview: WorkloadPreview | null, overwrite: string[]): boolean {
  if (!preview || overwrite.length === 0) return false;
  const selected = new Set(overwrite);
  return preview.items.some((item) => item.kind === 'job' && Boolean(item.conflict && !item.skip) && selected.has(item.key));
}

export function workloadActionLabels(scope: WorkloadScopeType, tr: (zh: string, en: string) => string) {
  if (scope === 'vault') {
    return {
      title: tr('恢复 Vault 数据', 'Restore Vault Data'),
      targetLabel: tr('目标 Vault 集群', 'Target Vault Cluster'),
      previewButton: tr('预检目标 Vault', 'Preview Target Vault'),
      applyButton: tr('恢复该 Vault 数据', 'Restore This Vault'),
      confirmTitle: tr('验证密码并恢复 Vault 数据', 'Verify Password & Restore Vault Data'),
    };
  }
  if (scope === 'consul') {
    return {
      title: tr('恢复 Consul KV 数据', 'Restore Consul KV Data'),
      targetLabel: tr('目标 Consul 集群', 'Target Consul Cluster'),
      previewButton: tr('预检目标 Consul', 'Preview Target Consul'),
      applyButton: tr('恢复该 Consul KV', 'Restore Consul KV'),
      confirmTitle: tr('验证密码并恢复 Consul KV', 'Verify Password & Restore Consul KV'),
    };
  }
  if (scope === 'nomad') {
    return {
      title: tr('恢复 Nomad Job', 'Restore Nomad Jobs'),
      targetLabel: tr('目标 Nomad 集群', 'Target Nomad Cluster'),
      previewButton: tr('预检目标 Nomad', 'Preview Target Nomad'),
      applyButton: tr('恢复该 Nomad Job', 'Restore These Nomad Jobs'),
      confirmTitle: tr('验证密码并恢复 Nomad Job', 'Verify Password & Restore Nomad Jobs'),
    };
  }
  return {
    title: tr('恢复联动 Nomad 与 Vault 数据', 'Restore Linked Nomad & Vault Data'),
    targetLabel: tr('目标联动', 'Target Integration'),
    previewButton: tr('预检目标联动资源', 'Preview Target Integration'),
    applyButton: tr('恢复联动资源', 'Restore Linked Resources'),
    confirmTitle: tr('验证密码并恢复联动资源', 'Verify Password & Restore Linked Resources'),
  };
}
