// Scheduled jobs (built-in and administrator-defined) and their runs.
import { apiDelete, apiGet, apiPost, apiPut } from '../lib/api.ts';
import { API, seg, withQuery } from './path.ts';

/** A scheduled job as stored; zero times are "0001-01-01T00:00:00Z". */
export interface CronJob {
  id: string;
  job_key: string;
  name: string;
  schedule_type: string;
  cron_expr: string;
  /** Empty when the job follows the global cron timezone. */
  timezone: string;
  timeout_seconds: number;
  overlap_policy: string;
  misfire_policy: string;
  enabled: boolean;
  is_builtin: boolean;
  last_run_at: string;
  last_status: string;
  last_summary: string;
  next_run_at: string;
  updated_at: string;
}

/** A job in the list, with its job-specific parameters. */
export interface CronJobView extends CronJob {
  effective_timezone: string;
  description: string;
  payload: Record<string, unknown>;
  config: Record<string, unknown>;
  running: boolean;
  abnormal: boolean;
}

export interface CronRun {
  id: string;
  cron_job_id: string;
  run_key: string;
  scheduled_for: string;
  operation_task_id: string;
  trigger_type: string;
  status: string;
  summary: string;
  detail_log?: string;
  duration_ms: number;
  started_at: string;
  finished_at: string;
}

/** Fields to create or change; omitted fields keep their value on update. */
export interface CronJobInput {
  name?: string;
  schedule_type?: string;
  cron_expr?: string;
  timezone?: string;
  timeout_seconds?: number;
  overlap_policy?: string;
  misfire_policy?: string;
  enabled?: boolean;
  payload?: Record<string, unknown>;
  config?: Record<string, unknown>;
}

export interface CronRunsPage {
  runs: CronRun[];
  items: CronRun[];
  total: number;
  page: number;
  page_size: number;
}

export function listCronJobs() {
  return apiGet<{ cron_jobs: CronJobView[] }>(`${API}/cron-jobs`);
}

export function createCronJob(input: CronJobInput) {
  return apiPost<{ cron_job: CronJob }>(`${API}/cron-jobs`, input);
}

export function updateCronJob(id: string, input: CronJobInput) {
  return apiPut<{ cron_job: CronJob }>(`${API}/cron-jobs/${seg(id)}`, input);
}

export function deleteCronJob(id: string) {
  return apiDelete<void>(`${API}/cron-jobs/${seg(id)}`);
}

/** Starts a run now; run is absent when the run was queued behind a running one. */
export function runCronJob(id: string) {
  return apiPost<{ run?: CronRun; queued?: boolean }>(`${API}/cron-jobs/${seg(id)}/run`);
}

export function listCronRuns(id: string, query: { page: number; page_size: number; failed_only?: boolean }) {
  return apiGet<CronRunsPage>(
    withQuery(`${API}/cron-jobs/${seg(id)}/runs`, {
      page: query.page,
      page_size: query.page_size,
      failed_only: query.failed_only ? 'true' : undefined,
    }),
  );
}

/** Next five run times (UTC) of a schedule and the timezone they were computed in. */
export function previewCronSchedule(input: { schedule_type: string; cron_expression: string; timezone?: string }) {
  return apiPost<{ next_runs: string[]; timezone: string }>(`${API}/cron-jobs/preview`, input);
}
