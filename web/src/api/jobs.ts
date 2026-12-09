// Nomad jobs.
import { apiGet } from '../lib/api.ts';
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
