import type { JobRelation } from '../api/jobs.ts';
import { isJobStopped, jobEffectiveStatus, type JobLike } from './jobSelection.ts';

export interface RelationJobLike extends JobLike {
  services?: string[];
  calls?: JobRelation[];
  called_by?: JobRelation[];
}

export type RelationPeerHealth = 'running' | 'pending' | 'stopped' | 'missing';

export interface DependentImpactItem {
  callerKey: string;
  callerNamespace: string;
  callerId: string;
  callerStatus: 'running' | 'pending';
  targets: Array<{ targetKey: string; targetId: string; targetNamespace: string; services: string[] }>;
}

export interface TopologyNode {
  key: string;
  id: string;
  namespace: string;
  health: RelationPeerHealth;
  services: string[];
  callsCount: number;
  calledByCount: number;
  external: boolean;
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TopologyEdge {
  id: string;
  sourceKey: string;
  targetKey: string;
  labels: string[];
  services: string[];
  notes: string[];
  sources: string[];
  manualOnly: boolean;
  alert: boolean;
  pathD: string;
  labelX: number;
  labelY: number;
}

export interface TopologyLayout {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  isolatedKeys: string[];
  width: number;
  height: number;
}

export function jobRefKey(namespace: string | undefined, id: string, defaultNamespace = 'default'): string {
  return `${namespace || defaultNamespace}\0${id}`;
}

export function formatJobDisplayName(namespace: string | undefined, id: string, showNamespace: boolean, defaultNamespace = 'default'): string {
  const ns = namespace || defaultNamespace;
  return showNamespace ? `${ns}/${id}` : id;
}

export function buildJobMap<T extends RelationJobLike>(jobs: readonly T[], defaultNamespace = 'default'): Map<string, T> {
  const map = new Map<string, T>();
  for (const job of jobs) {
    map.set(jobRefKey(job.namespace, job.id, defaultNamespace), job);
  }
  return map;
}

export function peerHealth(job: RelationJobLike | undefined): RelationPeerHealth {
  if (!job) return 'missing';
  return jobEffectiveStatus(job);
}

export function isManualOnlyRelation(rel: JobRelation): boolean {
  return rel.sources.length === 1 && rel.sources[0] === 'manual';
}

export function collectDependentImpact<T extends RelationJobLike>(
  targets: readonly T[],
  allJobs: readonly T[],
  defaultNamespace = 'default',
): DependentImpactItem[] {
  if (targets.length === 0) return [];
  const targetMap = buildJobMap(targets, defaultNamespace);
  const byCaller = new Map<string, DependentImpactItem>();

  for (const job of allJobs) {
    const callerKey = jobRefKey(job.namespace, job.id, defaultNamespace);
    if (targetMap.has(callerKey) || isJobStopped(job)) continue;
    const callerStatus = jobEffectiveStatus(job) === 'running' ? 'running' : 'pending';
    for (const rel of job.calls || []) {
      const targetKey = jobRefKey(rel.namespace, rel.job_id, defaultNamespace);
      if (!targetMap.has(targetKey)) continue;
      let item = byCaller.get(callerKey);
      if (!item) {
        item = {
          callerKey,
          callerNamespace: job.namespace || defaultNamespace,
          callerId: job.id,
          callerStatus,
          targets: [],
        };
        byCaller.set(callerKey, item);
      }
      let targetEntry = item.targets.find((t) => t.targetKey === targetKey);
      if (!targetEntry) {
        targetEntry = {
          targetKey,
          targetId: rel.job_id,
          targetNamespace: rel.namespace || defaultNamespace,
          services: [],
        };
        item.targets.push(targetEntry);
      }
      if (rel.service && !targetEntry.services.includes(rel.service)) {
        targetEntry.services.push(rel.service);
      }
    }
  }

  return Array.from(byCaller.values()).sort((a, b) => a.callerKey.localeCompare(b.callerKey));
}

export function collectConnectedChainKeys<T extends RelationJobLike>(
  rootKey: string,
  jobs: readonly T[],
  defaultNamespace = 'default',
): Set<string> {
  const adj = new Map<string, Set<string>>();
  const ensure = (k: string) => {
    let set = adj.get(k);
    if (!set) {
      set = new Set<string>();
      adj.set(k, set);
    }
    return set;
  };

  for (const job of jobs) {
    const k = jobRefKey(job.namespace, job.id, defaultNamespace);
    ensure(k);
    for (const rel of job.calls || []) {
      const tgt = jobRefKey(rel.namespace, rel.job_id, defaultNamespace);
      ensure(k).add(tgt);
      ensure(tgt).add(k);
    }
    for (const rel of job.called_by || []) {
      const src = jobRefKey(rel.namespace, rel.job_id, defaultNamespace);
      ensure(k).add(src);
      ensure(src).add(k);
    }
  }

  const visited = new Set<string>([rootKey]);
  const queue = [rootKey];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const next of adj.get(cur) || []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

export function buildJobTopologyLayout<T extends RelationJobLike>(
  jobs: readonly T[],
  defaultNamespace = 'default',
): TopologyLayout {
  const jobMap = buildJobMap(jobs, defaultNamespace);
  const pairEdges = new Map<string, {
    sourceKey: string;
    targetKey: string;
    targetId: string;
    labels: string[];
    services: string[];
    notes: string[];
    sources: Set<string>;
    manualOnly: boolean;
  }>();

  const addPairEdge = (srcNs: string | undefined, srcId: string, tgtNs: string | undefined, tgtId: string, rel: JobRelation) => {
    const sourceKey = jobRefKey(srcNs, srcId, defaultNamespace);
    const targetKey = jobRefKey(tgtNs, tgtId, defaultNamespace);
    const pairKey = `${sourceKey}=>${targetKey}`;
    let entry = pairEdges.get(pairKey);
    if (!entry) {
      entry = {
        sourceKey,
        targetKey,
        targetId: tgtId,
        labels: [],
        services: [],
        notes: [],
        sources: new Set<string>(),
        manualOnly: true,
      };
      pairEdges.set(pairKey, entry);
    }
    const svc = (rel.service || '').trim();
    const note = (rel.note || '').trim();
    if (svc && !entry.services.includes(svc)) {
      entry.services.push(svc);
    }
    if (note && !entry.notes.includes(note)) {
      entry.notes.push(note);
    }
    // Only display edge labels that add information beyond the target Job ID.
    if (svc && svc !== tgtId && !entry.labels.includes(svc)) {
      entry.labels.push(svc);
    }
    if (note && note !== tgtId && !entry.labels.includes(note)) {
      entry.labels.push(note);
    }
    for (const s of rel.sources || []) {
      entry.sources.add(s);
      if (s !== 'manual') entry.manualOnly = false;
    }
  };

  for (const job of jobs) {
    for (const rel of job.calls || []) {
      addPairEdge(job.namespace, job.id, rel.namespace, rel.job_id, rel);
    }
    for (const rel of job.called_by || []) {
      addPairEdge(rel.namespace, rel.job_id, job.namespace, job.id, rel);
    }
  }

  const connectedKeys = new Set<string>();
  const outgoing = new Map<string, string[]>();
  const incomingCount = new Map<string, number>();

  for (const edge of pairEdges.values()) {
    connectedKeys.add(edge.sourceKey);
    connectedKeys.add(edge.targetKey);
    const list = outgoing.get(edge.sourceKey) || [];
    if (!list.includes(edge.targetKey)) list.push(edge.targetKey);
    outgoing.set(edge.sourceKey, list);
    incomingCount.set(edge.targetKey, (incomingCount.get(edge.targetKey) || 0) + 1);
    if (!incomingCount.has(edge.sourceKey)) incomingCount.set(edge.sourceKey, incomingCount.get(edge.sourceKey) || 0);
  }

  const isolatedKeys: string[] = [];
  for (const job of jobs) {
    const k = jobRefKey(job.namespace, job.id, defaultNamespace);
    if (!connectedKeys.has(k)) {
      isolatedKeys.push(k);
    }
  }

  if (connectedKeys.size === 0) {
    return { nodes: [], edges: [], isolatedKeys, width: 0, height: 0 };
  }

  // Assign left-to-right layers (callers on the left, providers on the right),
  // bounding iterations so cycles never loop indefinitely.
  const layerMap = new Map<string, number>();
  for (const k of connectedKeys) layerMap.set(k, 0);
  const maxLayer = Math.max(1, connectedKeys.size - 1);
  for (let pass = 0; pass < connectedKeys.size; pass++) {
    let changed = false;
    for (const edge of pairEdges.values()) {
      if (edge.sourceKey === edge.targetKey) continue;
      const nextLayer = Math.min(maxLayer, (layerMap.get(edge.sourceKey) || 0) + 1);
      if (nextLayer > (layerMap.get(edge.targetKey) || 0)) {
        layerMap.set(edge.targetKey, nextLayer);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const layers = new Map<number, string[]>();
  for (const k of connectedKeys) {
    const l = layerMap.get(k) || 0;
    const bucket = layers.get(l) || [];
    bucket.push(k);
    layers.set(l, bucket);
  }
  const sortedLayerIndices = Array.from(layers.keys()).sort((a, b) => a - b);
  for (const l of sortedLayerIndices) {
    layers.get(l)!.sort((a, b) => a.localeCompare(b));
  }

  const nodeWidth = 204;
  const nodeHeight = 76;
  const colGap = 112;
  const rowGap = 28;
  const padX = 24;
  const padY = 24;

  const maxRows = Math.max(...sortedLayerIndices.map((l) => layers.get(l)!.length));
  const contentHeight = maxRows * nodeHeight + Math.max(0, maxRows - 1) * rowGap;
  const width = padX * 2 + sortedLayerIndices.length * nodeWidth + Math.max(0, sortedLayerIndices.length - 1) * colGap;
  const height = padY * 2 + contentHeight;

  const nodeLookup = new Map<string, TopologyNode>();
  const nodes: TopologyNode[] = [];

  for (let colIdx = 0; colIdx < sortedLayerIndices.length; colIdx++) {
    const l = sortedLayerIndices[colIdx];
    const colKeys = layers.get(l)!;
    const colHeight = colKeys.length * nodeHeight + Math.max(0, colKeys.length - 1) * rowGap;
    const startY = padY + Math.round((contentHeight - colHeight) / 2);
    const x = padX + colIdx * (nodeWidth + colGap);

    for (let rowIdx = 0; rowIdx < colKeys.length; rowIdx++) {
      const k = colKeys[rowIdx];
      const job = jobMap.get(k);
      const [ns, ...idParts] = k.split('\0');
      const id = job?.id || idParts.join('\0');
      const y = startY + rowIdx * (nodeHeight + rowGap);
      const node: TopologyNode = {
        key: k,
        id,
        namespace: job?.namespace || ns || defaultNamespace,
        health: peerHealth(job),
        services: job?.services || [],
        callsCount: (job?.calls || []).length,
        calledByCount: (job?.called_by || []).length,
        external: !job,
        layer: colIdx,
        x,
        y,
        width: nodeWidth,
        height: nodeHeight,
      };
      nodeLookup.set(k, node);
      nodes.push(node);
    }
  }

  const edges: TopologyEdge[] = Array.from(pairEdges.values())
    .sort((a, b) => `${a.sourceKey}=>${a.targetKey}`.localeCompare(`${b.sourceKey}=>${b.targetKey}`))
    .map((edge) => {
      const src = nodeLookup.get(edge.sourceKey)!;
      const tgt = nodeLookup.get(edge.targetKey)!;
      const forward = src.x < tgt.x;
      const startX = forward ? src.x + src.width : src.x;
      const startY = src.y + src.height / 2;
      const endX = forward ? tgt.x : tgt.x + tgt.width;
      const endY = tgt.y + tgt.height / 2;
      const dx = Math.max(48, Math.abs(endX - startX) * 0.45);
      const c1X = forward ? startX + dx : startX - dx;
      const c2X = forward ? endX - dx : endX + dx;
      const pathD = `M ${startX} ${startY} C ${c1X} ${startY}, ${c2X} ${endY}, ${endX} ${endY}`;
      // Place optional edge badges closer to the target node along the Bezier curve
      // so fan-out lines near the caller do not crowd or overlap each other.
      const t = 0.65;
      const mt = 1 - t;
      const labelX = mt * mt * mt * startX + 3 * mt * mt * t * c1X + 3 * mt * t * t * c2X + t * t * t * endX;
      const labelY = mt * mt * mt * startY + 3 * mt * mt * t * startY + 3 * mt * t * t * endY + t * t * t * endY;
      return {
        id: `${edge.sourceKey}=>${edge.targetKey}`,
        sourceKey: edge.sourceKey,
        targetKey: edge.targetKey,
        labels: edge.labels,
        services: edge.services,
        notes: edge.notes,
        sources: Array.from(edge.sources).sort(),
        manualOnly: edge.manualOnly,
        alert: tgt.health !== 'running',
        pathD,
        labelX,
        labelY,
      };
    });

  return { nodes, edges, isolatedKeys, width, height };
}
