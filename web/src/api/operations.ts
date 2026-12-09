// Operation tasks: asynchronous, step-logged jobs started by other endpoints.
import { apiGet, apiPost, openSSE } from '../lib/api.ts';
import { API, seg, withQuery } from './path.ts';

export interface Operation {
  id: string;
  action: string;
  target_type: string;
  target_id: string;
  target_name?: string;
  lock_mode: string;
  status: string;
  params: unknown;
  intent: unknown;
  triggered_by: string;
  created_at?: string | null;
  scheduled_at?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  error_message?: string;
}

export interface OperationStep {
  id: string;
  order: number;
  node_id: string;
  name: string;
  status: string;
  remote_unit: string;
  exit_code: number | null;
  started_at: string | null;
  finished_at: string | null;
  error_message: string;
}

export interface OperationProgress {
  stage: string;
  done?: number;
  total?: number;
}

export interface OperationBlocker {
  task_id: string;
  action: string;
  lock: string;
}

export interface OperationRuntime {
  cancelable: boolean;
  blocked_by?: OperationBlocker[];
}

export interface OperationDetail {
  operation: Operation;
  steps: OperationStep[];
  progress: OperationProgress | null;
  runtime: OperationRuntime | null;
}

export interface OperationFilter {
  status?: string;
  action?: string;
  target_type?: string;
  target_id?: string;
  before?: string;
  limit?: number;
}

export function listOperations(filter: OperationFilter = {}) {
  return apiGet<{ operations: Operation[] }>(withQuery(`${API}/operations`, { ...filter }));
}

export function getOperation(id: string) {
  return apiGet<OperationDetail>(`${API}/operations/${seg(id)}`);
}

export function cancelOperation(id: string) {
  return apiPost(`${API}/operations/${seg(id)}/cancel`, {});
}

/** Streams step, log, progress and done events of a task; returns the closer. */
export function streamOperation(id: string, handlers: Parameters<typeof openSSE>[1]) {
  return openSSE(`${API}/operations/${seg(id)}/stream`, handlers);
}
