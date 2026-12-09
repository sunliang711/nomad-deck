export interface InspectDFRow {
  type: string;
  total_count: string;
  active: string;
  size: string;
  reclaimable: string;
}

export interface InspectImage {
  id: string;
  repository: string;
  tag: string;
  size: string;
  size_bytes: number;
  created: string;
  in_use?: boolean;
  running_containers?: string[];
  stopped_containers?: string[];
}

export interface InspectVolume {
  name: string;
  driver: string;
  mountpoint?: string;
  scope?: string;
  links: number;
  links_known?: boolean;
  linked_containers?: string[];
  size: string;
  size_bytes: number;
}

export interface InspectPortMapping {
  host_ip: string;
  host_port: string;
  container_port: string;
}

export interface InspectContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  nomad_alloc_id?: string;
  nomad_job_id?: string;
  is_nomad_managed: boolean;
  port_mappings?: InspectPortMapping[];
}

export interface InspectResult {
  node_id: string;
  mode: string;
  status: string;
  version: string;
  disk_usage: InspectDFRow[];
  images: InspectImage[];
  total_images_size?: string;
  total_images_bytes?: number;
  volumes?: InspectVolume[];
  total_volumes_size?: string;
  total_volumes_bytes?: number;
  containers: InspectContainer[];
  actual_config: string;
  expected_config: string;
  config_path: string;
  inspect_error?: string;
}

export function formatDockerPortMapping(mapping: InspectPortMapping): string {
  const ip = mapping.host_ip || '*';
  const host = ip.includes(':') ? `[${ip}]` : ip;
  return `${host}:${mapping.host_port} → ${mapping.container_port}`;
}

export type ImageUsageKind = 'running' | 'stopped' | 'dangling' | 'unused';

/** Formats byte counts using Docker's 1000-based SI units (B, kB, MB, GB, TB, PB). */
export function formatDockerBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1000 && idx < units.length - 1) {
    val /= 1000;
    idx += 1;
  }
  if (idx === 0) return `${Math.round(val)} B`;
  const formatted = val.toFixed(2).replace(/\.?0+$/, '');
  return `${formatted} ${units[idx]}`;
}

/** Returns the safest CLI reference for `docker image rm` (repo:tag or image ID). */
export function imageTargetRef(img: Pick<InspectImage, 'id' | 'repository' | 'tag'>): string {
  const repo = (img.repository || '').trim();
  const tag = (img.tag || '').trim();
  if (repo && repo !== '<none>' && tag && tag !== '<none>') {
    return `${repo}:${tag}`;
  }
  return (img.id || '').trim();
}

export function isDanglingImage(img: Pick<InspectImage, 'repository' | 'tag'>): boolean {
  return img.repository === '<none>' && img.tag === '<none>';
}

export function imageUsageStatus(img: InspectImage): ImageUsageKind {
  if ((img.running_containers?.length || 0) > 0) return 'running';
  if ((img.stopped_containers?.length || 0) > 0 || img.in_use) return 'stopped';
  if (isDanglingImage(img)) return 'dangling';
  return 'unused';
}

export function isImageSelectable(img: InspectImage, pruneStoppedContainers: boolean): boolean {
  const kind = imageUsageStatus(img);
  if (kind === 'running') return false;
  if (kind === 'stopped') return pruneStoppedContainers;
  return true;
}

export function isContainerSelectable(container: InspectContainer): boolean {
  return ['exited', 'created', 'dead'].includes(container.state.toLowerCase());
}

/** 镜像的所有停止容器引用都必须明确选中，才能联动清理。 */
export function isImageCleanupSelectable(img: InspectImage, selectedContainers: InspectContainer[]): boolean {
  const kind = imageUsageStatus(img);
  if (kind === 'running') return false;
  if (kind !== 'stopped') return true;
  if (!img.stopped_containers?.length) return false;
  const names = new Set(selectedContainers.filter(isContainerSelectable).map((c) => c.name || c.id));
  return img.stopped_containers.every((name) => names.has(name));
}

export function isVolumeSelectable(volume: InspectVolume): boolean {
  return volume.driver === 'local' && volume.links_known === true && volume.links === 0;
}

export interface ImageSizeSummary {
  count: number;
  rawBytes: number;
  uniqueBytes: number;
  hasSharedIDs: boolean;
}

export function summarizeImages(images: InspectImage[]): ImageSizeSummary {
  const seenIDs = new Set<string>();
  let rawBytes = 0;
  let uniqueBytes = 0;
  let hasSharedIDs = false;

  images.forEach((img, idx) => {
    const size = Math.max(0, Number(img.size_bytes || 0));
    rawBytes += size;
    const normID = (img.id || '').trim().replace(/^sha256:/, '') || `idx:${idx}`;
    if (seenIDs.has(normID)) {
      hasSharedIDs = true;
      return;
    }
    seenIDs.add(normID);
    uniqueBytes += size;
  });

  return {
    count: images.length,
    rawBytes,
    uniqueBytes,
    hasSharedIDs,
  };
}

export function summarizeSelectedImages(
  images: InspectImage[],
  selectedTargets: Set<string>,
): ImageSizeSummary & { targets: string[] } {
  const selectedRows: InspectImage[] = [];
  const targets: string[] = [];
  const seenTargets = new Set<string>();

  for (const img of images) {
    const ref = imageTargetRef(img);
    if (!ref || !selectedTargets.has(ref)) continue;
    selectedRows.push(img);
    if (!seenTargets.has(ref)) {
      seenTargets.add(ref);
      targets.push(ref);
    }
  }

  return {
    ...summarizeImages(selectedRows),
    targets,
  };
}

/** 关联名单与 Links 数量不一致时保留已采集名称，并提示重新巡检。 */
export function volumeLinksHint(volume: InspectVolume, locale: 'zh' | 'en'): string {
  const names = volume.linked_containers || [];
  const incomplete = locale === 'en' ? 'Container details are incomplete. Re-inspect to refresh.' : '关联容器信息不完整，请重新巡检。';
  if (names.length) {
    const lines = [locale === 'en' ? 'Linked containers (including stopped):' : '关联容器（含停止容器）：', ...names];
    if (!volume.links_known || names.length !== volume.links) lines.push(incomplete);
    return lines.join('\n');
  }
  return volume.links_known && volume.links === 0
    ? locale === 'en' ? 'No containers reference this volume.' : '当前没有容器关联此卷。'
    : incomplete;
}

export function summarizeVolumes(volumes: InspectVolume[]): {
  count: number;
  unlinkedCount: number;
  totalBytes: number;
} {
  let unlinkedCount = 0;
  let totalBytes = 0;
  for (const v of volumes) {
    if (v.links_known === true && v.links === 0) unlinkedCount += 1;
    totalBytes += Math.max(0, Number(v.size_bytes || 0));
  }
  return {
    count: volumes.length,
    unlinkedCount,
    totalBytes,
  };
}
