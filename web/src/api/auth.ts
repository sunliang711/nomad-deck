// Sign-in, sessions and administrator accounts.
import { apiDelete, apiGet, apiPost, apiPut } from '../lib/api.ts';
import { API, seg } from './path.ts';

export type Role = 'admin' | 'viewer';

export interface AuthUser {
  id: string;
  username: string;
  role: Role;
}

export interface AuthStatus {
  needs_setup: boolean;
  authenticated: boolean;
  version?: string;
  user?: AuthUser;
  csrf_token?: string;
  session_expires_at?: string | null;
}

export interface LoginResult {
  user: AuthUser;
  csrf_token: string;
  session_expires_at: string | null;
}

export interface Session {
  id: string;
  admin_id: string;
  client_ip: string;
  user_agent: string;
  created_at: string | null;
  last_seen_at: string | null;
  expires_at: string | null;
  current: boolean;
}

export interface Admin {
  id: string;
  username: string;
  role: Role;
  disabled: boolean;
  locked_until: string | null;
  last_login_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

// Sign-in endpoints never open the re-authentication dialog themselves.
const noPrompt = { skipAuthPrompt: true };

export function getAuthStatus() {
  return apiGet<AuthStatus>(`${API}/auth/status`, noPrompt);
}

export function setup(input: { setup_token: string; username: string; password: string }) {
  return apiPost<{ user: AuthUser }>(`${API}/auth/setup`, input, noPrompt);
}

export function login(input: { username: string; password: string }) {
  return apiPost<LoginResult>(`${API}/auth/login`, input, noPrompt);
}

export function logout() {
  return apiPost(`${API}/auth/logout`, undefined, noPrompt);
}

export function changePassword(input: { current_password: string; new_password: string }) {
  return apiPut(`${API}/auth/password`, input);
}

export function listSessions() {
  return apiGet<{ sessions: Session[] }>(`${API}/auth/sessions`);
}

export function revokeSession(id: string) {
  return apiDelete(`${API}/auth/sessions/${seg(id)}`);
}

export function listAdmins() {
  return apiGet<{ admins: Admin[] }>(`${API}/admins`);
}

export function createAdmin(input: { username: string; password: string; role: Role; current_password: string }) {
  return apiPost<{ admin: Admin }>(`${API}/admins`, input);
}

export function changeAdminRole(id: string, input: { role: Role; current_password: string }) {
  return apiPut(`${API}/admins/${seg(id)}/role`, input);
}

export function setAdminDisabled(id: string, disabled: boolean, currentPassword: string) {
  return apiPost(`${API}/admins/${seg(id)}/${disabled ? 'disable' : 'enable'}`, { current_password: currentPassword });
}

export function resetAdminPassword(id: string, input: { new_password: string; current_password: string }) {
  return apiPost(`${API}/admins/${seg(id)}/reset-password`, input);
}
