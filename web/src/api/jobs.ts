// Nomad jobs.
import { api, apiDelete, apiDownload, apiGet, apiPost } from '../lib/api.ts';
import type { BuilderResult, BuilderSchema, HCLDocument } from '../lib/hclBuilder.ts';
import type { VaultIntegrationOption, VaultRoleOption } from '../lib/vaultHelpers.ts';
import type { NomadJSON } from './nomad.ts';
import { API, seg, withQuery } from './path.ts';

export interface JobRelation {
  namespace: string;
  job_id: string;
  service?: string;
  sources: string[];
  manual_id?: string;
  note?: string;
}

export interface ManualJobDependency {
  id: string;
  cluster_id: string;
  source_namespace: string;
  source_job_id: string;
  target_namespace: string;
  target_job_id: string;
  service_name?: string;
  note?: string;
  created_by?: string;
  created_at: string;
}

export interface ManualJobDependencyInput {
  source_namespace: string;
  source_job_id: string;
  target_namespace: string;
  target_job_id: string;
  service_name?: string;
  note?: string;
}

export interface VaultSecretRef {
  path: string;
  raw_path?: string;
  keys?: string[];
  dynamic?: boolean;
}

export interface JobVaultRefs {
  roles?: string[];
  policies?: string[];
  secrets?: VaultSecretRef[];
  has_token?: boolean;
}

export interface JobStub {
  id: string;
  name: string;
  namespace: string;
  type: string;
  status: string;
  stop: boolean;
  periodic: boolean;
  parameterized: boolean;
  parent_id?: string;
  node_pool: string;
  datacenters: string[];
  priority: number;
  /** Allocation counts by client status. */
  allocations: Record<string, number>;
  children?: Record<string, number>;
  job_modify_index: number;
  submit_time: number;
  groups: string[];
  drivers: string[];
  services?: string[];
  calls?: JobRelation[];
  called_by?: JobRelation[];
  vault?: JobVaultRefs;
}

export interface JobListFilter {
  /** "*" lists every namespace. */
  namespace?: string;
  type?: string;
  status?: string;
  node_pool?: string;
  prefix?: string;
}

export interface JobServiceSummary {
  name: string;
  checks?: string[];
}

export interface JobTaskSummary {
  name: string;
  driver: string;
  image?: string;
  cpu: number;
  memory_mb: number;
  memory_max_mb?: number;
  lifecycle?: string;
  sidecar?: boolean;
  mount_targets?: string[];
  services?: JobServiceSummary[];
}

export interface JobGroupSummary {
  name: string;
  count: number;
  network_mode?: string;
  ports?: string[];
  services?: JobServiceSummary[];
  volumes?: Array<{ name: string; type: string }>;
  scaling?: Record<string, unknown>;
  tasks: JobTaskSummary[];
}

/** The part of a job definition every signed-in user may read. */
export interface JobSummary {
  id: string;
  type: string;
  namespace: string;
  region: string;
  datacenters: string[];
  node_pool: string;
  priority: number;
  update?: Record<string, unknown>;
  periodic?: Record<string, unknown>;
  parameterized?: Record<string, unknown>;
  groups: JobGroupSummary[];
}

/** A stored job revision (definition kept by NomadDeck). */
export interface JobRevision {
  id: string;
  revision_no: number;
  source: string;
  edit_mode: string;
  has_hcl: boolean;
  has_variables: boolean;
  operation_id?: string;
  base_job_modify_index: number;
  result_job_modify_index: number;
  remote_job_version: number | null;
  eval_id?: string;
  submit_status: string;
  plan_summary?: string;
  count_overridden?: Record<string, number>;
  submitted_by: string;
  created_at: string;
}

export interface JobDetail {
  summary: JobSummary | null;
  /** The full Nomad job definition; administrators only. */
  job?: Record<string, unknown>;
  version: number;
  job_modify_index: number;
  status: string;
  stop: boolean;
  /** Set when Nomad no longer has the job but a stop archive exists (status "purged"). */
  archived?: JobRevision;
  count_overridden?: Record<string, number>;
}

export function listJobs(clusterId: string, filter: JobListFilter = {}, opts: { signal?: AbortSignal } = {}) {
  return api<{ jobs: JobStub[] }>(withQuery(`${API}/nomad/${seg(clusterId)}/jobs`, { ...filter }), { signal: opts.signal });
}

export function listJobDependencies(clusterId: string) {
  return api<{ dependencies: ManualJobDependency[] }>(`${API}/nomad/${seg(clusterId)}/job-dependencies`);
}

export function createJobDependency(clusterId: string, input: ManualJobDependencyInput) {
  return apiPost<{ dependency: ManualJobDependency }>(`${API}/nomad/${seg(clusterId)}/job-dependencies`, input);
}

export function deleteJobDependency(clusterId: string, depId: string) {
  return apiDelete(`${API}/nomad/${seg(clusterId)}/job-dependencies/${seg(depId)}`);
}

export function getJob(clusterId: string, namespace: string, jobId: string) {
  return apiGet<{ job: JobDetail }>(`${API}/nomad/${seg(clusterId)}/namespaces/${seg(namespace)}/jobs/${seg(jobId)}`);
}

function jobPath(clusterId: string, namespace: string, jobId: string) {
  return `${API}/nomad/${seg(clusterId)}/namespaces/${seg(namespace)}/jobs/${seg(jobId)}`;
}

/** Runtime views of a job that pass Nomad's own JSON through. */
export type JobRuntimeView = 'summary' | 'allocations' | 'deployments' | 'evaluations';

/** Reads one runtime view of a job (Nomad's job summary, allocations, deployments or evaluations). */
export function getJobView(clusterId: string, namespace: string, jobId: string, view: JobRuntimeView) {
  return apiGet<NomadJSON>(`${jobPath(clusterId, namespace, jobId)}/${view}`);
}

/** Lists the stored submissions of a job, newest first. */
export function listJobRevisions(clusterId: string, namespace: string, jobId: string) {
  return apiGet<{ revisions: JobRevision[] }>(`${jobPath(clusterId, namespace, jobId)}/revisions`);
}

/** Starts or stops a job, or purges it (purge must repeat the job ID). */
export function jobLifecycle(
  clusterId: string,
  namespace: string,
  jobId: string,
  action: 'start' | 'stop' | 'purge',
) {
  return apiPost(`${jobPath(clusterId, namespace, jobId)}/${action}`, action === 'purge' ? { confirm_job_id: jobId } : {});
}

/** Sets the count of a task group; expected_count guards against concurrent changes. */
export function scaleJobGroup(
  clusterId: string,
  namespace: string,
  jobId: string,
  input: { group: string; count: number; expected_count: number },
) {
  return apiPost(`${jobPath(clusterId, namespace, jobId)}/scale`, input);
}

/** Reverts a job to an earlier Nomad job version. */
export function revertJob(clusterId: string, namespace: string, jobId: string, version: number) {
  return apiPost(`${jobPath(clusterId, namespace, jobId)}/revert`, { version });
}

/** Runs a periodic job now. */
export function forcePeriodicJob(clusterId: string, namespace: string, jobId: string) {
  return apiPost(`${jobPath(clusterId, namespace, jobId)}/periodic/force`, {});
}

/** Dispatches a parameterized job. */
export function dispatchJob(clusterId: string, namespace: string, jobId: string, meta: Record<string, string> = {}) {
  return apiPost(`${jobPath(clusterId, namespace, jobId)}/dispatch`, { meta });
}

/** Cluster facts offered by the job builder. */
export interface BuilderOptions {
  namespaces: string[];
  node_pools: string[];
  datacenters: string[];
  drivers: string[];
  /** Host volume names mapped to the clients that offer them. */
  host_volumes: Record<string, string[]>;
  /** Host network names mapped to the clients that offer them. */
  host_networks: Record<string, string[]>;
  /** Client node names where Docker volume mounts are enabled. */
  docker_volumes_nodes?: string[];
}

/** Builder options plus the Vault roles and integrations bound to the cluster. */
export interface BuilderOptionsResponse {
  options: BuilderOptions;
  vault_roles?: VaultRoleOption[];
  vault_integrations?: VaultIntegrationOption[];
  vault_kv_mounts?: string[];
}

export function getBuilderOptions(clusterId: string) {
  return apiGet<BuilderOptionsResponse>(`${API}/nomad/${seg(clusterId)}/builder-options`);
}

/**
 * Result of a job operation (validate, plan) that carries Nomad's parsed job,
 * preflight checks and scheduling details. Callers read it defensively, so
 * it is not typed field by field.
 */
export type JobOpResult = ReturnType<typeof JSON.parse>;

function jobOpPath(clusterId: string, op: string) {
  return `${API}/nomad/${seg(clusterId)}/job-ops/${op}`;
}

/** Validates a job; the result carries the parsed job, warnings and preflight checks. */
export function validateJob(clusterId: string, input: Record<string, unknown>) {
  return apiPost<JobOpResult>(jobOpPath(clusterId, 'validate'), input);
}

/** Plans a job submission; the plan is kept on the server until applied or expired. */
export function planJob(clusterId: string, input: Record<string, unknown>) {
  return apiPost<{ plan: JobOpResult }>(jobOpPath(clusterId, 'plan'), input);
}

/** Applies a stored plan. */
export function applyJobPlan(clusterId: string, input: { plan_id: string; ignore_preflight: boolean }) {
  return apiPost<{ result: JobOpResult }>(jobOpPath(clusterId, 'apply'), input);
}

/** Parses HCL into the document tree used by the visual builder, with the builder schema. */
export function parseHCLTree(clusterId: string, hcl: string) {
  return apiPost<{ document: HCLDocument; schema: BuilderSchema }>(jobOpPath(clusterId, 'hcl-tree'), { hcl });
}

/** Renders a builder document back to HCL and reports its diagnostics. */
export function renderHCLTree(clusterId: string, document: HCLDocument) {
  return apiPost<BuilderResult>(jobOpPath(clusterId, 'hcl-tree-render'), document);
}

/** Result of converting job JSON or Compose into HCL. */
export interface JobConversionResult {
  hcl?: string;
  /** False when some fields could not be carried over. */
  lossless?: boolean;
  blocking?: boolean;
  issues?: unknown[];
}

/** Converts Nomad job JSON into HCL. */
export function jobJSONToHCL(clusterId: string, job: unknown) {
  return apiPost<JobConversionResult>(jobOpPath(clusterId, 'json-to-visual'), { job_json: job });
}

/** Converts a Docker Compose file into a Nomad job. */
export function convertCompose(clusterId: string, compose: string) {
  return apiPost<JobConversionResult>(jobOpPath(clusterId, 'compose-convert'), { compose });
}

/** Downloads a zip of job definitions. */
export function downloadJobsExport(clusterId: string, input: Record<string, unknown>) {
  return apiDownload(jobOpPath(clusterId, 'export'), input, 'nomad-jobs.zip');
}

/** Authoritative editable source of a live job. */
export interface JobEditSource {
  /** True when the job changed outside the control plane since the last local revision. */
  drifted: boolean;
  reason?: string;
  version: number;
  job_modify_index: number;
  edit_mode: string;
  hcl?: string;
  variables?: Record<string, string>;
  count_overridden?: Record<string, number>;
  job?: unknown;
  revision_id?: string;
}

export function getJobEditSource(clusterId: string, namespace: string, jobId: string) {
  return apiGet<{ source: JobEditSource }>(`${jobPath(clusterId, namespace, jobId)}/edit-source`);
}

/** A saved job template. */
export interface JobTemplate {
  id: string;
  /** Empty for templates usable on every cluster. */
  cluster_id?: string;
  name: string;
  job_id: string;
  namespace: string;
  edit_mode: string;
  renderer_version: string;
  form_spec?: unknown;
  hcl: string;
  hcl_sha256: string;
  source_type: string;
  description: string;
  created_at: string;
  updated_at: string;
}

export function createJobTemplate(input: { name: string; description: string; edit_mode: string; hcl: string }) {
  return apiPost<{ template: JobTemplate }>(`${API}/job-templates`, input);
}

export function listJobTemplates() {
  return apiGet<{ templates: JobTemplate[] }>(`${API}/job-templates`);
}

export function deleteJobTemplate(id: string) {
  return apiDelete(`${API}/job-templates/${seg(id)}`);
}
