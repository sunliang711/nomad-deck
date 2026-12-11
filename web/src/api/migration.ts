// Environment migration: control-plane bundles (.ndbundle) and workload restore.
import { apiDownload, apiPost, apiUpload } from '../lib/api.ts';
import type { BundleSelection } from '../lib/bundleSelection.ts';
import { API } from './path.ts';

export type RestoreStrategy = 'replace' | 'merge';

export interface OffsiteSnapshot {
  cluster_id: string;
  cluster_name: string;
  snapshot_id: string;
  object: string;
  created_at: string;
}

export interface BundleManifest {
  format: number;
  kind: string;
  schema_version: number;
  app_version: string;
  created_at: string;
  created_by: string;
  selected_items?: string[];
  tables: string[];
  rows: Record<string, number>;
  log_files: number;
  offsite_snapshots?: OffsiteSnapshot[];
}

export interface TableImpact {
  table: string;
  in_bundle: number;
  replaced?: number;
  note?: string;
}

export interface RetainedImpact {
  table: string;
  rows: number;
  reason: string;
}

/** A Nomad, Vault or Consul cluster whose workloads are in the bundle. */
export interface WorkloadOrigin {
  id: string;
  name: string;
  type: 'nomad' | 'vault' | 'consul';
}

/** Dry-run report of a control-plane import. */
export interface ImportReport {
  preview_token: string;
  expires_at: string;
  strategy: RestoreStrategy;
  bundle_sha256: string;
  manifest: BundleManifest;
  tables: TableImpact[];
  retained_cleanup: RetainedImpact[];
  login_accounts: Array<{ username: string; role: string }>;
  reused?: string[];
  renamed?: string[];
  warnings: string[];
  workload_origins?: WorkloadOrigin[];
}

export interface ImportResult {
  strategy: RestoreStrategy;
  rows: Record<string, number>;
  log_files: number;
  clusters: number;
}

/** Exports a bundle and starts the browser download; a blank passphrase exports plaintext. */
export function exportBundle(input: { current_password: string; passphrase: string; selection: BundleSelection }) {
  return apiDownload(`${API}/migration/export`, input, 'nomad-deck.ndbundle');
}

export function previewImport(file: File, input: { passphrase: string; strategy: RestoreStrategy }) {
  return apiUpload<{ report: ImportReport }>(
    `${API}/migration/import/preview`,
    [
      ['passphrase', input.passphrase],
      ['strategy', input.strategy],
    ],
    file,
  );
}

/** Applies a previewed import; every session is signed out afterwards. */
export function applyImport(input: { preview_token: string; current_password: string }) {
  return apiPost<{ result: ImportResult; relogin_required: boolean }>(`${API}/migration/import/apply`, input);
}

/** Resumes scheduling and auto-unseal on this control plane. */
export function activateControlPlane(currentPassword: string) {
  return apiPost<{ activated: boolean; released_clusters: number }>(`${API}/migration/activate`, {
    current_password: currentPassword,
  });
}

// ---- Workload restore ----

export interface WorkloadItem {
  kind: string;
  name: string;
  key?: string;
  format?: string;
  status?: string;
  parent_id?: string;
  stopped?: boolean;
  conflict?: boolean;
  skip?: boolean;
}

export interface WorkloadPreview {
  preview_token?: string;
  /** Import preview items always carry a key ("<kind>:<name>"). */
  items: Array<WorkloadItem & { key: string }>;
  warnings: string[];
  blocked: string[];
  history?: Record<string, number>;
}

export interface WorkloadApplyResult {
  applied: string[];
  skipped: string[];
  failed?: string;
  history_id?: string;
}

/**
 * Target of a workload restore: integration_id is an integration ID, or
 * "nomad:<cluster id>" / "vault:<cluster id>"; source_cluster_id picks one
 * origin of a grouped bundle.
 */
export interface WorkloadTarget {
  integration_id: string;
  passphrase: string;
  source_cluster_id?: string;
}

function withSource(fields: Array<[string, string]>, target: WorkloadTarget) {
  if (target.source_cluster_id) fields.push(['source_cluster_id', target.source_cluster_id]);
  return fields;
}

export function previewWorkloadImport(file: File, target: WorkloadTarget) {
  const fields: Array<[string, string]> = [
    ['integration_id', target.integration_id],
    ['passphrase', target.passphrase],
  ];
  return apiUpload<WorkloadPreview>(`${API}/workload-migration/import/preview`, withSource(fields, target), file);
}

export function applyWorkloadImport(
  file: File,
  target: WorkloadTarget,
  input: { preview_token: string; overwrite: string[]; stop_jobs: boolean; current_password: string },
) {
  const fields: Array<[string, string]> = [
    ['integration_id', target.integration_id],
    ['passphrase', target.passphrase],
    ['preview_token', input.preview_token],
    ['overwrite', JSON.stringify(input.overwrite)],
    ['stop_jobs', input.stop_jobs ? 'true' : 'false'],
    ['current_password', input.current_password],
  ];
  return apiUpload<WorkloadApplyResult>(`${API}/workload-migration/import/apply`, withSource(fields, target), file);
}
