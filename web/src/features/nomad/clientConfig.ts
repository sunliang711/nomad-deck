import { normalizeNodePreferredFamily, type PreferredAddressFamily } from '../../lib/nomadClientNetwork';

export interface HostVolumeDraft {
  name: string;
  path: string;
  read_only: boolean;
  create: boolean;
  customPath?: boolean;
}

export interface HostNetworkDraft {
  name: string;
  cidr: string;
  interface: string;
  reserved_ports: string;
}

export interface DanglingContainersDraft {
  customized: boolean;
  enabled: boolean;
  dry_run: boolean;
  period: string;
  creation_grace: string;
}

export interface TelemetryDraft {
  collection_interval: string;
  disable_hostname: boolean;
  prometheus_metrics: boolean;
  publish_allocation_metrics: boolean;
  publish_node_metrics: boolean;
}

export interface MetaDraft {
  key: string;
  value: string;
}

export interface ClientPluginDraft {
  cni: boolean;
  raw_exec: boolean;
  node_pool: string;
  cpu_total_compute: string;
  connect_sidecar_image: string;
  connect_gateway_image: string;
  driver_denylist: string[];
  extra_denylist: string;
  host_volumes: HostVolumeDraft[];
  host_networks: HostNetworkDraft[];
  network_interface: string;
  preferred_address_family: PreferredAddressFamily;
  meta: MetaDraft[];
  docker: {
    allow_privileged: boolean;
    volumes: boolean;
    disable_image_gc: boolean;
    image_gc_delay: string;
    disable_container_gc: boolean;
    dangling_containers: DanglingContainersDraft;
    extra_labels: string;
    auth_config: string;
  };
}

export const COMMON_DRIVERS = ['docker', 'exec', 'raw_exec', 'java', 'qemu'];
export const COMMON_DOCKER_EXTRA_LABELS = 'job_name, task_group_name, task_name, namespace, node_name, short_alloc_id';

export function defaultTelemetryDraft(): TelemetryDraft {
  return {
    collection_interval: '10s',
    disable_hostname: true,
    prometheus_metrics: true,
    publish_allocation_metrics: true,
    publish_node_metrics: true,
  };
}

export function telemetryDraftFromSettings(settings: any): TelemetryDraft {
  const st = settings || {};
  const t = st.telemetry || {};
  const enabled = !st.disable_telemetry;
  return {
    collection_interval: t.collection_interval || '10s',
    disable_hostname: t.disable_hostname !== undefined ? Boolean(t.disable_hostname) : true,
    prometheus_metrics: t.prometheus_metrics !== undefined ? Boolean(t.prometheus_metrics) : enabled,
    publish_allocation_metrics: t.publish_allocation_metrics !== undefined ? Boolean(t.publish_allocation_metrics) : enabled,
    publish_node_metrics: t.publish_node_metrics !== undefined ? Boolean(t.publish_node_metrics) : enabled,
  };
}

export function buildTelemetryPayload(draft: TelemetryDraft) {
  const interval = draft.collection_interval.trim() || '10s';
  return {
    disable_telemetry: !(draft.prometheus_metrics || draft.publish_allocation_metrics || draft.publish_node_metrics),
    telemetry: {
      collection_interval: interval,
      disable_hostname: draft.disable_hostname,
      prometheus_metrics: draft.prometheus_metrics,
      publish_allocation_metrics: draft.publish_allocation_metrics,
      publish_node_metrics: draft.publish_node_metrics,
    },
  };
}

export function defaultClientPluginDraft(): ClientPluginDraft {
  return {
    cni: false,
    raw_exec: false,
    node_pool: '',
    cpu_total_compute: '',
    connect_sidecar_image: '',
    connect_gateway_image: '',
    driver_denylist: [],
    extra_denylist: '',
    host_volumes: [],
    host_networks: [],
    network_interface: '',
    preferred_address_family: '',
    meta: [],
    docker: {
      allow_privileged: false,
      volumes: true,
      disable_image_gc: false,
      image_gc_delay: '3m',
      disable_container_gc: false,
      dangling_containers: {
        customized: false,
        enabled: true,
        dry_run: false,
        period: '5m',
        creation_grace: '5m',
      },
      extra_labels: '',
      auth_config: '',
    },
  };
}

export function clientPluginDraftFromConfig(cfg: any): ClientPluginDraft {
  const c = cfg || {};
  const d = c.docker || {};
  const dc = d.dangling_containers || null;
  const deny = Array.isArray(c.driver_denylist) ? (c.driver_denylist as string[]) : [];
  const knownDeny = deny.filter((x) => COMMON_DRIVERS.includes(x));
  const extraDeny = deny.filter((x) => !COMMON_DRIVERS.includes(x)).join(', ');
  const vols: HostVolumeDraft[] = Array.isArray(c.host_volumes)
    ? c.host_volumes.map((v: any) => ({
        name: v.name || '',
        path: v.path || '',
        read_only: Boolean(v.read_only),
        create: v.create !== undefined ? Boolean(v.create) : true,
        customPath: true,
      }))
    : [];
  const nets: HostNetworkDraft[] = Array.isArray(c.host_networks)
    ? c.host_networks.map((hn: any) => ({
        name: hn.name || '',
        cidr: hn.cidr || '',
        interface: hn.interface || '',
        reserved_ports: hn.reserved_ports || '',
      }))
    : [];
  const metaObj = c.meta && typeof c.meta === 'object' ? (c.meta as Record<string, string>) : {};
  const metaRows: MetaDraft[] = Object.entries(metaObj)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({ key, value: String(value ?? '') }));
  const extraLabels = Array.isArray(d.extra_labels) ? (d.extra_labels as string[]).join(', ') : '';

  return {
    cni: Boolean(c.cni),
    raw_exec: Boolean(c.raw_exec),
    node_pool: c.node_pool || '',
    cpu_total_compute: c.cpu_total_compute ? String(c.cpu_total_compute) : '',
    connect_sidecar_image: c.connect_sidecar_image || '',
    connect_gateway_image: c.connect_gateway_image || '',
    driver_denylist: knownDeny,
    extra_denylist: extraDeny,
    host_volumes: vols,
    host_networks: nets,
    network_interface: c.network_interface || '',
    preferred_address_family: normalizeNodePreferredFamily(c.preferred_address_family),
    meta: metaRows,
    docker: {
      allow_privileged: Boolean(d.allow_privileged),
      volumes: d.volumes !== undefined ? Boolean(d.volumes) : true,
      disable_image_gc: Boolean(d.disable_image_gc),
      image_gc_delay: d.image_gc_delay || '3m',
      disable_container_gc: Boolean(d.disable_container_gc),
      dangling_containers: {
        customized: Boolean(dc),
        enabled: dc?.enabled !== undefined ? Boolean(dc.enabled) : true,
        dry_run: Boolean(dc?.dry_run),
        period: dc?.period || '5m',
        creation_grace: dc?.creation_grace || '5m',
      },
      extra_labels: extraLabels,
      auth_config: d.auth_config || '',
    },
  };
}

export function buildClientSettingsPayload(draft: ClientPluginDraft) {
  const extra = draft.extra_denylist
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const denylist = Array.from(new Set([...draft.driver_denylist, ...extra]));
  const meta: Record<string, string> = {};
  for (const row of draft.meta) {
    const k = row.key.trim();
    if (k) meta[k] = row.value;
  }
  const hostVolumes = draft.host_volumes
    .filter((v) => v.name.trim() || v.path.trim())
    .map((v) => ({
      name: v.name.trim(),
      path: v.path.trim(),
      read_only: v.read_only,
      create: v.create,
    }));
  const hostNetworks = draft.host_networks
    .filter((n) => n.name.trim() || n.cidr.trim() || n.interface.trim() || n.reserved_ports.trim())
    .map((n) => ({
      name: n.name.trim(),
      cidr: n.cidr.trim() || undefined,
      interface: n.interface.trim() || undefined,
      reserved_ports: n.reserved_ports.trim() || undefined,
    }));
  const extraLabels = Array.from(
    new Set(
      draft.docker.extra_labels
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
  const dc = draft.docker.dangling_containers;

  return {
    cni: draft.cni,
    raw_exec: draft.raw_exec,
    node_pool: draft.node_pool.trim() || undefined,
    cpu_total_compute: Number(draft.cpu_total_compute) || 0,
    connect_sidecar_image: draft.connect_sidecar_image.trim() || undefined,
    connect_gateway_image: draft.connect_gateway_image.trim() || undefined,
    driver_denylist: denylist.length > 0 ? denylist : undefined,
    host_volumes: hostVolumes.length > 0 ? hostVolumes : undefined,
    host_networks: hostNetworks.length > 0 ? hostNetworks : undefined,
    network_interface: draft.network_interface.trim() || undefined,
    preferred_address_family: draft.preferred_address_family || undefined,
    meta: Object.keys(meta).length > 0 ? meta : undefined,
    docker: {
      allow_privileged: draft.docker.allow_privileged,
      volumes: draft.docker.volumes,
      disable_image_gc: draft.docker.disable_image_gc,
      image_gc_delay: draft.docker.image_gc_delay.trim() || undefined,
      disable_container_gc: draft.docker.disable_container_gc || undefined,
      dangling_containers: dc.customized
        ? {
            enabled: dc.enabled,
            dry_run: dc.dry_run,
            period: dc.period.trim() || undefined,
            creation_grace: dc.creation_grace.trim() || undefined,
          }
        : undefined,
      extra_labels: extraLabels.length > 0 ? extraLabels : undefined,
      auth_config: draft.docker.auth_config.trim() || undefined,
    },
  };
}
