// Control-plane disaster recovery: SafeKeep targets and scheduled backups.
import { apiGet, apiPost, apiPut } from '../lib/api.ts';
import type { BundleSelection } from '../lib/bundleSelection.ts';
import { API } from './path.ts';

/** A backup target without its secrets. */
export interface BackupTarget {
  id: string;
  name: string;
  type: 'safekeep';
  enabled: boolean;
  retention_count: number;
  snapshot_retention_count: number;
  safekeep_url?: string;
  safekeep_api_key_set: boolean;
  safekeep_targets?: string;
  safekeep_subpath?: string;
  safekeep_mode?: string;
  safekeep_insecure_tls?: boolean;
}

/** Target write payload; a null or omitted API key keeps the stored one. */
export interface BackupTargetInput {
  id?: string;
  name: string;
  type: 'safekeep';
  enabled: boolean;
  retention_count: number;
  snapshot_retention_count: number;
  safekeep_url: string;
  safekeep_api_key?: string | null;
  safekeep_targets: string;
  safekeep_subpath: string;
  safekeep_mode: string;
  safekeep_insecure_tls: boolean;
}

export interface BackupConfig {
  selection?: BundleSelection;
  enabled: boolean;
  passphrase_set: boolean;
  include_history: string[];
  targets: BackupTarget[];
  offsite_target_count: number;
  missing_offsite_target: boolean;
}

/** Config write payload; an omitted passphrase keeps the stored one. */
export interface BackupConfigInput {
  current_password: string;
  selection?: BundleSelection;
  enabled: boolean;
  passphrase?: string;
  include_history: string[];
  targets: BackupTargetInput[];
}

export interface BackupTargetTestResult {
  ok: boolean;
  type: string;
  target: string;
  host_key_fingerprint?: string;
  latency_ms: number;
  error?: string;
}

export function getBackupConfig() {
  return apiGet<{ backup: BackupConfig }>(`${API}/backup/config`);
}

export function putBackupConfig(input: BackupConfigInput) {
  return apiPut<{ backup: BackupConfig }>(`${API}/backup/config`, input);
}

export function testBackupTarget(input: BackupTargetInput) {
  return apiPost<{ result: BackupTargetTestResult }>(`${API}/backup/targets/test`, input);
}

/** Reveals the backup passphrase, or the API key of one target. */
export function revealBackupSecret(input: { kind: 'passphrase' } | { kind: 'target_secret'; target_id: string }) {
  return apiPost<{ secret: string }>(`${API}/backup/secrets/reveal`, input);
}
