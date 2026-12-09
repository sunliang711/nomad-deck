import type { DockerHostTab } from './navigation';

/** Page tabs: the host matrix and cluster policy lists, or a host detail tab. */
export type DockerTab = 'hosts' | 'clusters' | DockerHostTab;

/** Disk usage categories with an expandable detail list. */
export type DiskDetails = 'images' | 'containers' | 'local-volumes' | 'build-cache';

export interface CleanupPlan {
  nodeId: string;
  nodeName: string;
  images: string[];
  containers: string[];
  volumes: string[];
  buildCache: boolean;
  description: string;
}

/** One resource outcome recorded by a cleanup task. */
export interface CleanupResult {
  kind: string;
  status: string;
  target: string;
  reason: string;
}

export type Translate = (zh: string, en: string) => string;
