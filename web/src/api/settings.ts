// System settings: stored settings, control-plane proxy, SMTP and master key.
import { apiGet, apiPost, apiPut } from '../lib/api.ts';
import type { NotifyRules, TLSMode } from '../lib/notify.ts';
import { API } from './path.ts';

/** All settings as stored key/value pairs. */
export function getSettings() {
  return apiGet<{ settings: Record<string, unknown>; startup_public_url?: string }>(`${API}/settings`);
}

/** Saves the given keys; restart_required is set when one of them needs a restart. */
export function putSettings(values: Record<string, unknown>) {
  return apiPut<{ settings: Record<string, unknown>; startup_public_url?: string; restart_required: boolean }>(`${API}/settings`, values);
}

// ---- Control-plane proxy ----

export interface ProxyView {
  configured: boolean;
  type?: string;
  host?: string;
  port?: number;
  username?: string;
  no_proxy: string[];
  password_set: boolean;
}

/** Proxy write payload; a null or omitted password keeps the stored one. */
export interface ProxyInput {
  enabled: boolean;
  type?: string;
  host?: string;
  port?: number;
  username?: string;
  password?: string | null;
  no_proxy?: string[];
}

export interface ProxyTestResult {
  name: string;
  url: string;
  ok: boolean;
  status_code?: number;
  latency_ms: number;
  error?: string;
}

export interface ProxyTestReport {
  scope: string;
  asset_download_verified: boolean;
  proxy: string;
  results: ProxyTestResult[];
  exit_ip?: string;
}

/** Clusters whose Nomad artifact proxy follows the control-plane proxy. */
export interface ArtifactProxySyncPreview {
  count: number;
  clusters: string[];
  requires_single_confirm: boolean;
}

/** Task IDs started by a proxy sync. */
export interface ProxySyncResult {
  task_ids: string[];
  count: number;
}

export function getProxy() {
  return apiGet<{ proxy: ProxyView }>(`${API}/settings/proxy`);
}

export function putProxy(input: ProxyInput) {
  return apiPut<{ proxy: ProxyView }>(`${API}/settings/proxy`, input);
}

export function testProxy(input: ProxyInput) {
  return apiPost<{ report: ProxyTestReport }>(`${API}/settings/proxy/test`, input);
}

export function revealProxyPassword() {
  return apiPost<{ password: string }>(`${API}/settings/proxy/reveal`, {});
}

/** Re-applies the control-plane proxy to Docker hosts that use it. */
export function syncDockerProxy() {
  return apiPost<ProxySyncResult>(`${API}/settings/proxy/sync-docker`, {});
}

export function previewArtifactProxySync() {
  return apiGet<ArtifactProxySyncPreview>(`${API}/settings/proxy/sync-nomad-artifact/preview`);
}

export function syncArtifactProxy(confirmSingleNode: boolean) {
  return apiPost<ProxySyncResult>(`${API}/settings/proxy/sync-nomad-artifact`, { confirm_single_node: confirmSingleNode });
}

// ---- SMTP ----

export interface SMTPView {
  enabled: boolean;
  host: string;
  port: number;
  tls_mode: TLSMode;
  username: string;
  password_set: boolean;
  from: string;
  to: string[];
  subject_prefix: string;
  skip_tls_verify: boolean;
  rules: NotifyRules;
}

export function getSMTP() {
  return apiGet<{ smtp: SMTPView }>(`${API}/settings/smtp`);
}

/** Saves SMTP settings; payload comes from buildSMTPPayload. */
export function putSMTP(payload: Record<string, unknown>) {
  return apiPut<{ smtp: SMTPView }>(`${API}/settings/smtp`, payload);
}

export function testSMTP(payload: Record<string, unknown>) {
  return apiPost<{ ok: boolean; to: string[]; message: string }>(`${API}/settings/smtp/test`, payload);
}

export function revealSMTPPassword() {
  return apiPost<{ password: string }>(`${API}/settings/smtp/reveal`, {});
}

// ---- Master key ----

export interface KeyRotationProgress {
  db_fields: Record<string, number>;
  last_db_pos?: string;
  snapshots_done: number;
  snapshots_total: number;
  last_snapshot?: string;
  backups_done: number;
  backups_total: number;
  last_backup?: string;
  verified_clean: boolean;
  reencrypted_rows: number;
}

export interface KeyRotationJournal {
  id: string;
  old_key_id: string;
  new_key_id: string;
  state: string;
  progress: KeyRotationProgress;
  started_by: string;
  started_at: string;
  finished_at?: string;
  error_message?: string;
}

export interface MasterKeyStatus {
  primary_key_id: string;
  primary_source: string;
  next_key_id?: string;
  next_source?: string;
  active_key_id: string;
  rotation_ready: boolean;
  running: boolean;
  journal?: KeyRotationJournal;
  next_steps?: string;
}

export function getMasterKeyStatus() {
  return apiGet<{ master_key: MasterKeyStatus }>(`${API}/settings/master-key`);
}

export function rotateMasterKey(currentPassword: string) {
  return apiPost<{ rotation: KeyRotationJournal }>(`${API}/settings/master-key/rotate`, { current_password: currentPassword });
}
