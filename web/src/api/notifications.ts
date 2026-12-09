// System notifications (alerts, recoveries and their e-mail delivery).
import { apiGet, apiPost } from '../lib/api.ts';
import { API, seg } from './path.ts';

export interface ServerNotification {
  id: string;
  event_key: string;
  severity: 'critical' | 'warning' | 'recovery' | 'info' | string;
  title: string;
  body: string;
  resource_type: string;
  resource_id: string;
  resource_name: string;
  delivery_status: 'sent' | 'failed' | 'disabled' | 'filtered' | string;
  delivery_error?: string;
  recipients?: string[];
  read_at?: string | null;
  created_at?: string | null;
}

export interface UnreadCounts {
  unread_count: number;
  unread_alert_count: number;
}

export interface NotificationPage extends UnreadCounts {
  notifications: ServerNotification[];
  next_before?: string;
}

/** Lists notifications; query takes limit, severity, q and before. */
export function listNotifications(query: URLSearchParams) {
  const q = query.toString();
  return apiGet<NotificationPage>(q ? `${API}/notifications?${q}` : `${API}/notifications`);
}

export function markAllNotificationsRead() {
  return apiPost<UnreadCounts & { updated: number }>(`${API}/notifications/read`, {});
}

export function markNotificationRead(id: string) {
  return apiPost<UnreadCounts>(`${API}/notifications/${seg(id)}/read`, {});
}
