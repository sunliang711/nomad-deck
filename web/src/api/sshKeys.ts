// SSH keys the control plane uses to reach managed hosts.
import { apiDelete, apiGet, apiPost, apiPut } from '../lib/api.ts';
import { API, seg } from './path.ts';

export interface SSHKey {
  id: string;
  name: string;
  algorithm: string;
  public_key: string;
  fingerprint: string;
  is_default: boolean;
  created_at: string | null;
  /** Shell command that adds the public key to ~/.ssh/authorized_keys. */
  setup_command: string;
}

export function listSSHKeys() {
  return apiGet<{ ssh_keys: SSHKey[] }>(`${API}/ssh-keys`);
}

export function generateSSHKey(name: string) {
  return apiPost<{ ssh_key: SSHKey }>(`${API}/ssh-keys/generate`, { name });
}

export function importSSHKey(input: { name: string; private_key: string }) {
  return apiPost<{ ssh_key: SSHKey }>(`${API}/ssh-keys`, input);
}

export function setDefaultSSHKey(id: string) {
  return apiPut<void>(`${API}/ssh-keys/${seg(id)}/default`);
}

export function deleteSSHKey(id: string) {
  return apiDelete<void>(`${API}/ssh-keys/${seg(id)}`);
}
