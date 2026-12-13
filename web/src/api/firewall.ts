// Host firewall: allowlist policy, inspection, preview and apply.
import { apiGet, apiPost, apiPut } from '../lib/api.ts';
import { API, seg } from './path.ts';

export type FirewallChain = 'input' | 'forward';

export interface FirewallTimeSlot {
  id: string;
  start: string; // HH:MM (00:00..23:59)
  end: string; // HH:MM (00:01..24:00)
  label?: string;
}

export interface FirewallRule {
  id: string;
  chain: FirewallChain;
  /** Empty = permanent (24h always-on); non-empty = FirewallTimeSlot.id. */
  slot_id?: string;
  /** Domain, IPv4/IPv6 address or CIDR; empty for a public port. */
  src: string;
  proto?: string;
  dport?: string;
  family?: 'both' | 'v4only' | 'v6only';
  v6_prefix?: number;
  comment?: string;
  enabled: boolean;
}

/** Firewall policy of one host as stored; the two optional switches default to on. */
export interface FirewallConfig {
  input_enabled: boolean;
  forward_enabled: boolean;
  forward_allow_container_outbound?: boolean;
  forward_allow_same_bridge?: boolean;
  backend: 'auto' | 'nft' | 'iptables';
  ipv6_mode: 'on' | 'off';
  icmpv6_accept_ra: boolean;
  icmpv6_accept_mld: boolean;
  icmpv6_accept_echo: boolean;
  icmpv6_accept_redirect: boolean;
  timezone?: string;
  input_slots?: FirewallTimeSlot[];
  forward_slots?: FirewallTimeSlot[];
  rules: FirewallRule[];
}

export interface ResolvedDomainEntry {
  v4: string[];
  v6: string[];
  updated_at: string;
}

export interface DomainResolutionInfo {
  domain: string;
  v4: string[];
  v6: string[];
  used_cache: boolean;
  error?: string;
  updated_at?: string;
}

/** A full-port rule that shadows a port-scoped rule for the same source. */
export interface ShadowWarning {
  chain: string;
  src: string;
  message: string;
}

/** A firewall on the host that NomadDeck does not manage. */
export interface CustomFirewallConflict {
  kind: string;
  source: string;
  summary: string;
}

export interface ContainerBridge {
  interface: string;
  subnets_v4?: string[];
  subnets_v6?: string[];
}

/** Live inspection of the host's firewall tooling. */
export interface FirewallInspect {
  supported_backends: string[];
  recommended_backend: string;
  has_nft: boolean;
  has_iptables: boolean;
  has_ip6tables: boolean;
  has_ipset: boolean;
  docker_present: boolean;
  docker_only: boolean;
  custom_detected: boolean;
  conflicts: CustomFirewallConflict[];
  runtime_backend: string;
  runtime_input: boolean;
  runtime_forward: boolean;
  runtime_fingerprint: string;
  ssh_client_ip: string;
  ssh_server_port: number;
  container_bridges?: ContainerBridge[];
  egress_ifaces?: string[];
  inspected_at: string;
}

export interface ChainSnapshot {
  allow_v4: string[];
  allow_v6: string[];
  port_rules_v4: string[];
  port_rules_v6: string[];
  public_tcp: string[];
  public_udp: string[];
}

/** The last successfully applied state. */
export interface AppliedSnapshot {
  backend: string;
  fingerprint: string;
  input: ChainSnapshot;
  forward: ChainSnapshot;
  domains: Record<string, DomainResolutionInfo>;
}

export interface ChainScheduleState {
  has_slots: boolean;
  active_slot_id?: string;
  active_label?: string;
  default_block: boolean;
  next_switch_at?: string;
}

export interface FirewallView {
  node_id: string;
  is_control_plane_host: boolean;
  ssh_port: number;
  control_plane_port?: number;
  client_ip?: string;
  last_ssh_client_ip?: string;
  effective_timezone?: string;
  config: FirewallConfig;
  active_backend: string;
  status: string;
  last_error: string;
  conflicts: CustomFirewallConflict[];
  resolve_cache: Record<string, ResolvedDomainEntry>;
  applied_snapshot?: AppliedSnapshot;
  warnings: ShadowWarning[];
  schedule_warnings?: string[];
  input_schedule?: ChainScheduleState;
  forward_schedule?: ChainScheduleState;
  last_sync_at?: string;
  last_applied_at?: string;
  updated_at?: string;
  inspect?: FirewallInspect;
}

/** Dry-run result: the ruleset that would be applied. */
export interface FirewallPreview {
  backend: string;
  effective_timezone?: string;
  fingerprint: string;
  ruleset: string;
  domains: Record<string, DomainResolutionInfo>;
  degraded: boolean;
  warnings: ShadowWarning[];
  lockout_risk?: string;
  schedule_warnings?: string[];
}

export interface FirewallPreviewInput {
  config: FirewallConfig;
  ssh_client_ip: string;
  ssh_server_port: number;
  backend_hint: string;
  container_bridges: ContainerBridge[];
  egress_ifaces: string[];
}

export interface FirewallSyncResult {
  firewall: FirewallView | null;
  changed: boolean;
  recovered: boolean;
  degraded: boolean;
  summary: string;
  added_v4: string[] | null;
  removed_v4: string[] | null;
  added_v6: string[] | null;
  removed_v6: string[] | null;
}

function base(nodeId: string) {
  return `${API}/nodes/${seg(nodeId)}/firewall`;
}

export function getFirewall(nodeId: string) {
  return apiGet<{ firewall: FirewallView }>(base(nodeId));
}

/** Inspects the host over SSH and returns the view with the result attached. */
export function inspectFirewall(nodeId: string) {
  return apiPost<{ firewall: FirewallView }>(`${base(nodeId)}/inspect`, {});
}

export function previewFirewall(nodeId: string, input: FirewallPreviewInput) {
  return apiPost<{ preview: FirewallPreview }>(`${base(nodeId)}/preview`, input);
}

/** Saves the policy and applies it when a chain is enabled; confirm_empty allows an empty allowlist. */
export function saveFirewall(nodeId: string, input: { config: FirewallConfig; confirm_empty?: boolean }) {
  return apiPut<{ firewall: FirewallView }>(base(nodeId), input);
}

/** Re-resolves domains and re-applies the policy; force applies even when nothing changed. */
export function syncFirewall(nodeId: string, force: boolean) {
  return apiPost<FirewallSyncResult>(`${base(nodeId)}/sync`, { force });
}

/** Removes the managed rules from the host and keeps the policy as a draft. */
export function disableFirewall(nodeId: string) {
  return apiPost<{ firewall: FirewallView }>(`${base(nodeId)}/disable`, {});
}
