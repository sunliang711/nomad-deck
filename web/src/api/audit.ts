// Audit log.
import { apiGet } from '../lib/api.ts';
import { API } from './path.ts';

export interface AuditLog {
  id: string;
  actor_id: string;
  actor_name: string;
  client_ip: string;
  action: string;
  resource_type: string;
  resource_id: string;
  resource_name: string;
  request_summary: Record<string, unknown>;
  operation_task_id: string;
  result: string;
  error_message: string;
  duration_ms: number;
  created_at: string | null;
}

/** Lists audit logs; query takes the page filters (action, result, q, from, to, before, limit). */
export function listAuditLogs(query: URLSearchParams) {
  return apiGet<{ audit_logs: AuditLog[]; next_before?: string }>(`${API}/audit-logs?${query.toString()}`);
}

/** URL of the audit log export for a download link. */
export function auditExportURL(format: 'csv' | 'json', query: string) {
  return `${API}/audit-logs/export?format=${format}&${query}`;
}
