// Control plane version and self-update.
import { api, apiDelete, apiGet, apiPost } from '../lib/api.ts';
import { API, withQuery } from './path.ts';
import type { TaskAccepted } from './tasks.ts';

export interface ReleaseSummary {
  version: string;
  tag: string;
  notes?: string;
  prerelease: boolean;
  published_at?: string;
  assets_complete: boolean;
  checked_at?: string;
}

export interface UpdateResult {
  state: string;
  from_version: string;
  to_version: string;
  task_id?: string;
  backup_file?: string;
  from_schema: number;
  prev_binary?: string;
  target_binary?: string;
  rollback_count: number;
  manual_rollback?: boolean;
  use_proxy?: boolean;
  error_message?: string;
  started_at: string;
  updated_at: string;
  finished_at?: string;
}

export interface RollbackInfo {
  available: boolean;
  target_version?: string;
  schema_matches: boolean;
  backup_file?: string;
  unavailable_note?: string;
}

export interface SystemVersion {
  current_version: string;
  commit?: string;
  build_date?: string;
  go_version?: string;
  platform?: string;
  dev_mode: boolean;
  channel: string;
  available: boolean;
  unavailable_reason?: string;
  latest?: ReleaseSummary;
  update_available: boolean;
  last_result?: UpdateResult;
  manual_rollback?: RollbackInfo;
}

export interface UpgradeSchedule {
  id?: string;
  target_version: string;
  resolved_version?: string;
  wait_seconds: number;
  interval_seconds: number;
  use_proxy: boolean;
  status: string;
  task_id?: string;
  message?: string;
  created_by?: string;
  created_at?: string;
  deadline_at?: string;
  last_checked_at?: string;
  next_check_at?: string;
  finished_at?: string;
}

export interface UpgradeScheduleInput {
  target_version: string;
  wait_seconds: number;
  interval_seconds: number;
  use_proxy?: boolean;
}

/** Version information; refresh forces a new release lookup. */
export function getSystemVersion(opts: { refresh?: boolean } = {}) {
  return apiGet<{ system: SystemVersion }>(withQuery(`${API}/system/version`, { refresh: opts.refresh ? 'true' : undefined }));
}

/**
 * Reads the running version while the control plane restarts: a bare
 * request that never opens the sign-in dialog.
 */
export async function probeSystemVersion(signal: AbortSignal): Promise<SystemVersion | undefined> {
  const resp = await fetch(`${API}/system/version`, { credentials: 'same-origin', signal });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const json = await resp.json();
  return json?.system;
}

export function startSelfUpdate(targetVersion: string, signal?: AbortSignal) {
  return api<TaskAccepted>(`${API}/system/self-update`, {
    method: 'POST',
    body: JSON.stringify({ target_version: targetVersion }),
    signal,
  });
}

export function rollbackSelfUpdate() {
  return apiPost<TaskAccepted>(`${API}/system/self-update/rollback`);
}

export function getUpgradeSchedule() {
  return apiGet<{ schedule: UpgradeSchedule | null }>(`${API}/system/self-update/schedule`);
}

export function createUpgradeSchedule(input: UpgradeScheduleInput) {
  return apiPost<{ schedule: UpgradeSchedule }>(`${API}/system/self-update/schedule`, input);
}

export function cancelUpgradeSchedule() {
  return apiDelete<{ schedule: UpgradeSchedule | null }>(`${API}/system/self-update/schedule`);
}
