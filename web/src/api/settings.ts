// System settings.
import { apiGet } from '../lib/api.ts';
import { API } from './path.ts';

/** All settings as stored key/value pairs. */
export function getSettings() {
  return apiGet<{ settings: Record<string, unknown> }>(`${API}/settings`);
}
