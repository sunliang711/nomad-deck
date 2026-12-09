// Overview dashboard.
import { apiGet } from '../lib/api.ts';
import type { DashboardSummary } from '../lib/dashboard.ts';
import { API } from './path.ts';

export function getDashboardSummary() {
  return apiGet<DashboardSummary>(`${API}/dashboard/summary`);
}
