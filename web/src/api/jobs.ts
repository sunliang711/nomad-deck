// Nomad jobs.
import { apiDelete, apiGet, apiPost } from '../lib/api.ts';
import type { HCLDocument } from '../lib/hclBuilder.ts';
import type { NomadJSON } from './nomad.ts';
import { API, seg, withQuery } from './path.ts';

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

export function listJobs(clusterId: string, filter: JobListFilter = {}) {
  return apiGet<{ jobs: JobStub[] }>(withQuery(`${API}/nomad/${seg(clusterId)}/jobs`, { ...filter }));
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

/** Options for the job builder (namespaces, host volumes and other cluster facts). */
export interface BuilderOptions {
  namespaces?: string[];
  host_volumes?: Record<string, string[]>;
  [key: string]: unknown;
}

export function getBuilderOptions(clusterId: string) {
  return apiGet<{ options?: BuilderOptions }>(`${API}/nomad/${seg(clusterId)}/builder-options`);
}

/** Validates a job; the result carries the parsed job and preflight checks. */
export function validateJob(clusterId: string, input: Record<string, unknown>) {
  return apiPost<NomadJSON>(`${API}/nomad/${seg(clusterId)}/job-ops/validate`, input);
}

/** Parses HCL into the document tree used by the visual builder. */
export function parseHCLTree(clusterId: string, hcl: string) {
  return apiPost<{ document: HCLDocument }>(`${API}/nomad/${seg(clusterId)}/job-ops/hcl-tree`, { hcl });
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

export function listJobTemplates() {
  return apiGet<{ templates: JobTemplate[] }>(`${API}/job-templates`);
}

export function deleteJobTemplate(id: string) {
  return apiDelete(`${API}/job-templates/${seg(id)}`);
}
