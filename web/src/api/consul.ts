import { apiDelete, apiGet, apiPost, apiPut } from '../lib/api.ts';
import { API, seg, withQuery } from './path.ts';
import type { TaskAccepted } from './tasks.ts';

export interface ConsulServiceSummary {
  name: string;
  tags: string[];
  instances: number;
  passing: number;
  warning: number;
  critical: number;
}

export interface ConsulServiceInstance {
  Node: {
    ID: string;
    Node: string;
    Address: string;
  };
  Service: {
    ID: string;
    Service: string;
    Address: string;
    Port: number;
    Tags: string[];
  };
  Checks: Array<{
    CheckID: string;
    Name: string;
    Status: string;
    Output: string;
  }>;
}

export interface ConsulKVEntry {
  Key: string;
  Value: string;
  Flags: number;
  CreateIndex: number;
  ModifyIndex: number;
}

export interface ConsulACLPolicy {
  ID?: string;
  Name: string;
  Description?: string;
  Rules?: string;
}

export interface ConsulACLRole {
  ID?: string;
  Name: string;
  Description?: string;
  Policies?: Array<{ ID?: string; Name?: string }>;
  ServiceIdentities?: Array<{ ServiceName: string }>;
}

export interface ConsulACLToken {
  AccessorID?: string;
  SecretID?: string;
  Description?: string;
  Policies?: Array<{ ID?: string; Name?: string }>;
  Roles?: Array<{ ID?: string; Name?: string }>;
  Local?: boolean;
  CreateTime?: string;
}

export interface ConsulIntention {
  ID?: string;
  SourceName: string;
  DestinationName: string;
  Action: 'allow' | 'deny';
  Description?: string;
}

export interface ConsulConnectCARoot {
  ID: string;
  Name: string;
  RootCert: string;
  Active: boolean;
  NotBefore: string;
  NotAfter: string;
}

export interface ConsulSettingsPatch {
  public_api_url?: string;
  enable_connect?: boolean;
  dns_forward_enabled?: boolean;
  disable_telemetry?: boolean;
  ui?: { disabled: boolean };
  use_proxy?: boolean;
  custom_hcl?: string;
  confirm_single_node?: boolean;
}

function consul(id: string) {
  return `${API}/consul/${seg(id)}`;
}

export interface ConsulSnapshot {
  id: string;
  product_version?: string;
  size_bytes?: number;
  created_at?: string;
}

export function getConsulStatus(id: string) {
  return apiGet<{ status: Record<string, unknown> }>(`${API}/clusters/${seg(id)}/status`);
}

export function listConsulSnapshots(id: string) {
  return apiGet<{ snapshots: ConsulSnapshot[] }>(`${API}/clusters/${seg(id)}/snapshots`);
}

export function updateConsulSettings(id: string, input: ConsulSettingsPatch) {
  return apiPut<TaskAccepted | undefined>(`${API}/clusters/${seg(id)}`, input);
}

export function updateConsulNodeConfig(
  clusterId: string,
  nodeId: string,
  input: { extra_sans?: string[]; custom_hcl?: string; confirm_single_node?: boolean },
) {
  return apiPut<TaskAccepted | undefined>(`${API}/clusters/${seg(clusterId)}/nodes/${seg(nodeId)}/config`, input);
}

export function rotateConsulGossip(id: string, current_password: string) {
  return apiPost<TaskAccepted>(`${API}/clusters/${seg(id)}/gossip/rotate`, { current_password });
}

export function revealConsulManagementToken(id: string, current_password: string) {
  return apiPost<{ secret_id: string }>(`${consul(id)}/management-token/reveal`, { current_password });
}

export function getConsulUILogin(id: string, current_password: string) {
  return apiPost<{ url: string; secret_id: string }>(`${consul(id)}/ui-login`, { current_password });
}

export function listConsulServices(id: string) {
  return apiGet<{ services: ConsulServiceSummary[] }>(`${consul(id)}/services`);
}

export function getConsulServiceHealth(id: string, name: string) {
  return apiGet<{ instances: ConsulServiceInstance[] }>(`${consul(id)}/services/${seg(name)}`);
}

export function listConsulKVKeys(id: string, prefix = '') {
  return apiGet<{ keys: string[] }>(withQuery(`${consul(id)}/kv`, { prefix: prefix || undefined }));
}

export function getConsulKV(id: string, key: string) {
  return apiGet<{ entry: ConsulKVEntry }>(withQuery(`${consul(id)}/kv/item`, { key }));
}

export function putConsulKV(id: string, key: string, value: string, flags = 0) {
  return apiPut<void>(`${consul(id)}/kv`, { key, value, flags });
}

export function deleteConsulKV(id: string, key: string, recurse = false) {
  return apiDelete<void>(withQuery(`${consul(id)}/kv`, { key, recurse: recurse ? 'true' : undefined }));
}

export function listConsulPolicies(id: string) {
  return apiGet<{ policies: ConsulACLPolicy[] }>(`${consul(id)}/acl/policies`);
}

export function getConsulPolicy(id: string, name: string) {
  return apiGet<{ policy: ConsulACLPolicy }>(`${consul(id)}/acl/policies/${seg(name)}`);
}

export function putConsulPolicy(id: string, name: string, input: { description?: string; rules: string }) {
  return apiPut<void>(`${consul(id)}/acl/policies/${seg(name)}`, { Name: name, Description: input.description, Rules: input.rules });
}

export function deleteConsulPolicy(id: string, name: string) {
  return apiDelete<void>(`${consul(id)}/acl/policies/${seg(name)}`);
}

export function listConsulRoles(id: string) {
  return apiGet<{ roles: ConsulACLRole[] }>(`${consul(id)}/acl/roles`);
}

export function putConsulRole(id: string, roleId: string | undefined, input: ConsulACLRole) {
  return roleId
    ? apiPut<{ role: ConsulACLRole }>(`${consul(id)}/acl/roles/${seg(roleId)}`, input)
    : apiPost<{ role: ConsulACLRole }>(`${consul(id)}/acl/roles`, input);
}

export function deleteConsulRole(id: string, roleId: string) {
  return apiDelete<void>(`${consul(id)}/acl/roles/${seg(roleId)}`);
}

export function listConsulTokens(id: string) {
  return apiGet<{ tokens: ConsulACLToken[] }>(`${consul(id)}/acl/tokens`);
}

export function createConsulToken(id: string, input: ConsulACLToken) {
  return apiPost<{ token: ConsulACLToken }>(`${consul(id)}/acl/tokens`, input);
}

export function deleteConsulToken(id: string, accessor: string) {
  return apiDelete<void>(`${consul(id)}/acl/tokens/${seg(accessor)}`);
}

export function listConsulIntentions(id: string) {
  return apiGet<{ intentions: ConsulIntention[] }>(`${consul(id)}/connect/intentions`);
}

export function putConsulIntention(id: string, input: ConsulIntention) {
  return apiPut<void>(`${consul(id)}/connect/intentions`, input);
}

export function deleteConsulIntention(id: string, source: string, destination: string) {
  return apiDelete<void>(withQuery(`${consul(id)}/connect/intentions`, { source, destination }));
}

export function getConsulConnectCARoots(id: string) {
  return apiGet<{ roots: { ActiveRootID: string; TrustDomain: string; Roots: ConsulConnectCARoot[] } }>(`${consul(id)}/connect/ca-roots`);
}
