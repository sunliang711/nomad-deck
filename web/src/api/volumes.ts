// Docker volume and Nomad host volume transfer. Exports and imports stream
// files, so they are driven by lib/volumeTransfer; this module supplies the
// endpoint paths and the JSON endpoints.
import { apiGet } from '../lib/api.ts';
import { API, seg } from './path.ts';

export function buildDockerVolumeExportTicketPath(nodeId: string, volumeName: string): string {
  return `${API}/nodes/${seg(nodeId)}/docker/volumes/${seg(volumeName)}/export-ticket`;
}

export function buildDockerVolumeExportDownloadPath(nodeId: string, volumeName: string): string {
  return `${API}/nodes/${seg(nodeId)}/docker/volumes/${seg(volumeName)}/export`;
}

export function buildDockerVolumeImportPath(nodeId: string): string {
  return `${API}/nodes/${seg(nodeId)}/docker/volumes/import`;
}

function hostVolumePath(clusterId: string, nodeId: string, volumeName: string): string {
  return `${API}/clusters/${seg(clusterId)}/nodes/${seg(nodeId)}/host-volumes/${seg(volumeName)}`;
}

export function buildHostVolumeExportTicketPath(clusterId: string, nodeId: string, volumeName: string): string {
  return `${hostVolumePath(clusterId, nodeId, volumeName)}/export-ticket`;
}

export function buildHostVolumeExportDownloadPath(clusterId: string, nodeId: string, volumeName: string): string {
  return `${hostVolumePath(clusterId, nodeId, volumeName)}/export`;
}

export function buildHostVolumeImportPath(clusterId: string, nodeId: string, volumeName: string): string {
  return `${hostVolumePath(clusterId, nodeId, volumeName)}/import`;
}

/** An allocation that mounts a host volume. */
export interface HostVolumeAllocRef {
  alloc_id: string;
  job_id: string;
  namespace: string;
  task_group: string;
  client_status: string;
}

export interface NodeHostVolumeView {
  name: string;
  path: string;
  read_only: boolean;
  create: boolean;
  /** Configured on the cluster rather than on the node. */
  inherited: boolean;
  dir_exists: boolean;
  is_symlink?: boolean;
  non_empty: boolean;
  size_bytes: number;
  size: string;
  in_use_allocs: HostVolumeAllocRef[];
}

export interface NodeHostVolumesReport {
  cluster_id: string;
  cluster_name: string;
  node_id: string;
  node_name: string;
  role: string;
  nomad_reachable: boolean;
  nomad_warning?: string;
  ssh_warning?: string;
  volumes: NodeHostVolumeView[];
}

/** Host volumes of a Nomad client with their directory state and the allocations using them. */
export function inspectNodeHostVolumes(clusterId: string, nodeId: string) {
  return apiGet<NodeHostVolumesReport>(`${API}/clusters/${seg(clusterId)}/nodes/${seg(nodeId)}/host-volumes`);
}
