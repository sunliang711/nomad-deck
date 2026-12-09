import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronRight, Code2, Container, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { apiGet, apiPost, apiPut } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useConfirm } from './ConfirmDialog';
import { useToast } from './Toast';
import { useOpsDrawer } from '../lib/opsDrawer';
import {
  buildProxyPayload,
  effectiveProxyText,
  emptyProxyDraft,
  isProxyDraftEqual,
  proxyDraftFrom,
  proxyPayloadPassword,
  proxyPayloadValue,
  type ProxyDraft,
  type ProxyTestResult,
} from '../lib/proxyChain';
import {
  hasCustomHCLClientNetworkOverride,
  normalizeClusterPreferredFamily,
  normalizeNodePreferredFamily,
  preferredAddressFamilyLabel,
  type ClusterPreferredAddressFamily,
  type PreferredAddressFamily,
} from '../lib/nomadClientNetwork';
import {
  composeDraft,
  countOverrides,
  formManagedKeysInHCL,
  normalizeOverrides,
  toggleOverride,
  type OverrideGroup,
} from '../lib/clientInheritance';
import { dockerHostPath } from '../features/docker/navigation';
import { infraHostPath } from '../lib/infraNavigation';
import { ScopedProxyFields, type ClusterProxyTestRow } from './ScopedProxyFields';
import { CodeEditor } from './CodeEditor';
import { dockerModeLabelOf, dockerStatusLabelOf } from '../features/docker/labels';
import { Badge, Button, Card, ErrorAlert, Input, Modal, SectionTabs, Select, StatusBadge, TermLabel } from './UI';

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

const COMMON_DRIVERS = ['docker', 'exec', 'raw_exec', 'java', 'qemu'];
const COMMON_DOCKER_EXTRA_LABELS = 'job_name, task_group_name, task_name, namespace, node_name, short_alloc_id';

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

export function TelemetryFields({
  value,
  onChange,
}: {
  value: TelemetryDraft;
  onChange: (next: TelemetryDraft) => void;
}) {
  const { tr } = useI18n();
  return (
    <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 text-xs">
      <div className="font-semibold text-slate-800 dark:text-slate-100">
        {tr('运行指标采集 (40-telemetry.hcl)', 'Telemetry (40-telemetry.hcl)')}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={value.prometheus_metrics}
            onChange={(e) => onChange({ ...value, prometheus_metrics: e.target.checked })}
          />
          <span>{tr('暴露 Prometheus 指标 (prometheus_metrics)', 'Expose Prometheus Metrics')}</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={value.publish_allocation_metrics}
            onChange={(e) => onChange({ ...value, publish_allocation_metrics: e.target.checked })}
          />
          <span>{tr('上报 Allocation 指标 (publish_allocation_metrics)', 'Publish Allocation Metrics')}</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={value.publish_node_metrics}
            onChange={(e) => onChange({ ...value, publish_node_metrics: e.target.checked })}
          />
          <span>{tr('上报 Node 指标 (publish_node_metrics)', 'Publish Node Metrics')}</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={value.disable_hostname}
            onChange={(e) => onChange({ ...value, disable_hostname: e.target.checked })}
          />
          <span>{tr('指标名省略主机名前缀 (disable_hostname)', 'Omit Hostname Prefix (disable_hostname)')}</span>
        </label>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Input
          label={tr('指标采集周期 (collection_interval)', 'Collection Interval')}
          placeholder={tr('默认：10s', 'Default: 10s')}
          hint={tr('Go 时长格式，例如 1s、10s、1m', 'Go duration, e.g. 1s, 10s, 1m')}
          value={value.collection_interval}
          onChange={(e) => onChange({ ...value, collection_interval: e.target.value })}
        />
      </div>
    </div>
  );
}

export function ClientNetworkFields({
  scope,
  networkInterface,
  onChangeNetworkInterface,
  preferredAddressFamily,
  onChangePreferredAddressFamily,
  clusterNetworkInterface,
  clusterPreferredAddressFamily = 'ipv4',
  customHCL,
}: {
  scope: 'cluster' | 'node';
  networkInterface: string;
  onChangeNetworkInterface: (v: string) => void;
  preferredAddressFamily: string;
  onChangePreferredAddressFamily: (v: string) => void;
  clusterNetworkInterface?: string;
  clusterPreferredAddressFamily?: ClusterPreferredAddressFamily;
  customHCL?: string;
}) {
  const { tr } = useI18n();
  const hasHCLConflict = hasCustomHCLClientNetworkOverride(customHCL);
  const clusterFamilyText = preferredAddressFamilyLabel(clusterPreferredAddressFamily, tr);

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3 text-xs">
      <div className="font-semibold text-slate-800 dark:text-slate-100">
        <TermLabel
          term={
            scope === 'cluster'
              ? tr('Client 默认网络（地址族与网卡）', 'Client Default Network (Address Family & Interface)')
              : tr('Client 默认网络覆盖（地址族与网卡）', 'Client Default Network Override (Address Family & Interface)')
          }
          tip={tr(
            '写入 10-base.hcl 的 client { network_interface / preferred_address_family }。双栈网卡（同时有 IPv4 和 IPv6）未指定优先地址族时，Nomad 可能会把 Job 端口绑定到 IPv6 地址上。',
            'Written to client { network_interface / preferred_address_family } in 10-base.hcl. On dual-stack interfaces (both IPv4 and IPv6), leaving preferred_address_family unset may cause Nomad to bind Job ports onto IPv6.',
          )}
        />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Select
          label={tr('优先地址族 (preferred_address_family)', 'Preferred Address Family')}
          value={preferredAddressFamily}
          onChange={(e) => onChangePreferredAddressFamily(e.target.value)}
        >
          {scope === 'node' && (
            <option value="">{tr(`继承集群默认（${clusterFamilyText}）`, `Inherit cluster default (${clusterFamilyText})`)}</option>
          )}
          <option value="ipv4">{scope === 'cluster' ? tr('优先 IPv4 (ipv4) · 推荐', 'Prefer IPv4 (ipv4) · Recommended') : tr('优先 IPv4 (ipv4)', 'Prefer IPv4 (ipv4)')}</option>
          <option value="ipv6">{tr('优先 IPv6 (ipv6)', 'Prefer IPv6 (ipv6)')}</option>
          <option value="auto">{tr('自动探测 (不指定)', 'Auto-detect (omit)')}</option>
        </Select>
        <Input
          label={tr('默认指纹网卡 (network_interface，可选)', 'Default Interface (network_interface, optional)')}
          placeholder={
            scope === 'node' && clusterNetworkInterface
              ? tr(`继承：${clusterNetworkInterface}`, `Inherited: ${clusterNetworkInterface}`)
              : tr('自动探测（例：eth0）', 'Auto (e.g. eth0)')
          }
          pattern="[A-Za-z0-9._:-]{1,64}"
          value={networkInterface}
          onChange={(e) => onChangeNetworkInterface(e.target.value)}
        />
      </div>
      <p className="text-[11px] leading-4 text-slate-500 dark:text-slate-400">
        {scope === 'cluster'
          ? tr(
              '对集群内所有 Client / Server+Client 节点生效（可在单个节点的配置中覆盖）。双栈主机建议保持「优先 IPv4」；修改后需重跑存量 Job 才会按新地址重新分配端口。',
              'Applies to all Client / Server+Client nodes unless overridden per node. Prefer IPv4 is recommended on dual-stack hosts; existing Jobs must be re-run to rebind ports.',
            )
          : tr(
              '留空表示沿用集群默认；修改后仅对之后新调度的 Allocation 生效，已运行 Job 需重新部署或重启任务才会换绑宿主机端口。',
              'Leave blank to inherit cluster defaults. Changes apply to newly scheduled allocations; running Jobs must be re-run to rebind host ports.',
            )}
      </p>
      {hasHCLConflict && (
        <p className="rounded-lg bg-amber-50 px-2.5 py-2 text-[11px] text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
          {tr(
            '检测到下方「自定义 HCL」中也设置了 preferred_address_family 或 network_interface，生效时自定义 HCL 会覆盖此处表单设置，建议统一移至此处管理。',
            'Custom HCL below also defines preferred_address_family or network_interface and will override this form; consider removing it from Custom HCL.',
          )}
        </p>
      )}
    </div>
  );
}

export type NodeConfigTab = 'plugins' | 'storage' | 'node' | 'proxy' | 'advanced';

export function ClientPluginFields({
  value,
  onChange,
  cniVersions,
  cniVersion,
  onChangeCNIVersion,
  cniVersionEditable = true,
  nodePools = [],
  showReinstallCNI = false,
  reinstallCNI = false,
  onChangeReinstallCNI,
  section,
  hideClientNetwork = false,
  clusterNetworkInterface,
  clusterPreferredAddressFamily,
  customHCL,
  inherit,
  overrideCounts,
}: {
  value: ClientPluginDraft;
  onChange: (next: ClientPluginDraft) => void;
  cniVersions: string[];
  cniVersion: string;
  onChangeCNIVersion?: (v: string) => void;
  cniVersionEditable?: boolean;
  nodePools?: string[];
  showReinstallCNI?: boolean;
  reinstallCNI?: boolean;
  onChangeReinstallCNI?: (v: boolean) => void;
  section?: NodeConfigTab;
  hideClientNetwork?: boolean;
  clusterNetworkInterface?: string;
  clusterPreferredAddressFamily?: ClusterPreferredAddressFamily;
  customHCL?: string;
  // inherit 用于节点表单：未覆盖的组只读显示集群默认值。
  inherit?: { defaults: ClientPluginDraft; overrides: OverrideGroup[]; onToggle: (group: OverrideGroup, on: boolean) => void };
  // overrideCounts 用于集群默认配置表单：显示每组有多少节点已覆盖。
  overrideCounts?: Record<string, number>;
}) {
  const { locale, tr } = useI18n();
  const locked = (g: OverrideGroup) => Boolean(inherit && !inherit.overrides.includes(g));
  const inheritBar = (g: OverrideGroup) => {
    if (inherit) {
      const ov = inherit.overrides.includes(g);
      return (
        <span className="inline-flex items-center gap-1.5">
          {ov ? <Badge tone="amber">{tr('本节点已覆盖', 'Overridden on this node')}</Badge> : <Badge tone="blue">{tr('继承集群默认', 'Inherited from cluster')}</Badge>}
          <button
            type="button"
            className="text-[11px] text-indigo-600 hover:underline dark:text-indigo-400"
            onClick={() => inherit.onToggle(g, !ov)}
          >
            {ov ? tr('恢复继承', 'Revert to cluster default') : tr('在此节点覆盖', 'Override on this node')}
          </button>
        </span>
      );
    }
    const n = overrideCounts?.[g] || 0;
    return n > 0 ? <Badge tone="amber">{tr(`${n} 个节点已覆盖此项`, `${n} node(s) override this`)}</Badge> : null;
  };
  const inheritedVolumes = inherit?.defaults.host_volumes || [];
  const inheritedNetworks = inherit?.defaults.host_networks || [];
  const inheritedMeta = inherit?.defaults.meta || [];
  const inheritedRow = (key: string, text: string, shadowed: boolean) => (
    <div key={key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-sky-200 bg-sky-50/50 px-2.5 py-1.5 text-slate-600 dark:border-sky-500/30 dark:bg-sky-500/5 dark:text-slate-300">
      <span className={`font-mono ${shadowed ? 'line-through opacity-60' : ''}`}>{text}</span>
      <Badge tone={shadowed ? 'amber' : 'blue'}>{shadowed ? tr('被本节点同名条目覆盖', 'Shadowed by this node') : tr('继承集群', 'Inherited')}</Badge>
    </div>
  );
  const toggleDeny = (drv: string, checked: boolean) => {
    const next = checked
      ? Array.from(new Set([...value.driver_denylist, drv]))
      : value.driver_denylist.filter((d) => d !== drv);
    onChange({ ...value, driver_denylist: next });
  };

  return (
    <div className="space-y-4 text-xs">
      {/* CNI 网络插件 */}
      <div hidden={Boolean(section && section !== 'plugins')} data-node-config-section="plugins" className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-slate-800 dark:text-slate-100">
            <TermLabel
              term={tr('CNI 网络插件', 'CNI Network Plugins')}
              tip={tr('安装 containernetworking/plugins 到 /opt/cni/bin 并启用 bridge 内核参数与 83-cni.hcl，支持 Nomad bridge 网络模式及端口映射。', 'Installs containernetworking/plugins to /opt/cni/bin and enables bridge sysctls + 83-cni.hcl for Nomad bridge networking and port mapping.')}
            />
          </div>
          {inheritBar('cni')}
          <fieldset disabled={locked('cni')} className="contents">
          <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={value.cni}
              onChange={(e) => {
                const on = e.target.checked;
                onChange({ ...value, cni: on });
                if (on && !cniVersion && cniVersions.length > 0 && onChangeCNIVersion) {
                  onChangeCNIVersion(cniVersions[0]);
                }
              }}
            />
            <span>{tr('启用 CNI', 'Enable CNI')}</span>
          </label>
          </fieldset>
        </div>
        {(value.cni || cniVersion) && (
          <div className="space-y-2.5">
            {cniVersionEditable && onChangeCNIVersion ? (
              <Select
                label={tr('集群 CNI 插件版本', 'Cluster CNI Plugin Version')}
                value={cniVersion}
                onChange={(e) => onChangeCNIVersion(e.target.value)}
              >
                <option value="">{tr('请选择 CNI 版本…', 'Select CNI version...')}</option>
                {cniVersions.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </Select>
            ) : (
              <div className="text-slate-500">
                {tr('集群 CNI 版本：', 'Cluster CNI version: ')}<span className="font-mono font-medium text-slate-800 dark:text-slate-200">{cniVersion || tr('未设置', 'Unset')}</span>
              </div>
            )}
            {showReinstallCNI && value.cni && onChangeReinstallCNI && (
              <label className="flex items-center gap-2 cursor-pointer text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={reinstallCNI}
                  onChange={(e) => onChangeReinstallCNI(e.target.checked)}
                />
                <span>{tr('重新下载并修复安装 CNI 插件二进制（对应 Doctor 缺少 CNI 插件告警）', 'Re-download and reinstall CNI plugin binaries')}</span>
              </label>
            )}
          </div>
        )}
      </div>

      {/* Client Default Network */}
      {!hideClientNetwork && (
        <div hidden={Boolean(section && section !== 'storage')} data-node-config-section="storage">
          <ClientNetworkFields
            scope="node"
            networkInterface={value.network_interface}
            onChangeNetworkInterface={(next) => onChange({ ...value, network_interface: next })}
            preferredAddressFamily={value.preferred_address_family}
            onChangePreferredAddressFamily={(next) =>
              onChange({ ...value, preferred_address_family: normalizeNodePreferredFamily(next) })
            }
            clusterNetworkInterface={clusterNetworkInterface}
            clusterPreferredAddressFamily={clusterPreferredAddressFamily}
            customHCL={customHCL}
          />
        </div>
      )}

      {/* Host Volumes */}
      <div hidden={Boolean(section && section !== 'storage')} data-node-config-section="storage" className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-slate-800 dark:text-slate-100">
            <TermLabel
              term={tr('Host Volumes（宿主机挂载卷）', 'Host Volumes')}
              tip={tr('在 Client 节点生成 70-host-volume-<name>.hcl，Job 可通过 volume 块按名称挂载宿主机目录。禁止使用 /etc、/usr 等系统目录。', 'Generates 70-host-volume-<name>.hcl on Client nodes so Jobs can mount host paths by volume name. System dirs like /etc and /usr are disallowed.')}
            />
          </div>
          <Button
            size="sm"
            onClick={() =>
              onChange({
                ...value,
                host_volumes: [
                  ...value.host_volumes,
                  { name: '', path: '/opt/nomad-deck/nomad/volumes/', read_only: false, create: true, customPath: false },
                ],
              })
            }
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{tr('添加卷', 'Add Volume')}</span>
          </Button>
        </div>
        {inheritedVolumes.map((hv) =>
          inheritedRow(`iv-${hv.name}`, `${hv.name} → ${hv.path}${hv.read_only ? tr(' · 只读', ' · read-only') : ''}`, value.host_volumes.some((v) => v.name === hv.name)),
        )}
        {value.host_volumes.length === 0 ? (
          <p className="text-slate-500">{inherit ? tr('本节点没有额外的 Host Volume。', 'No node-specific Host Volumes.') : tr('未配置 Host Volume。', 'No Host Volumes configured.')}</p>
        ) : (
          <div className="space-y-2.5">
            {value.host_volumes.map((hv, idx) => (
              <div key={idx} className="rounded-lg border border-slate-200/80 dark:border-slate-800 p-2.5 space-y-2 bg-slate-50/50 dark:bg-slate-950/30">
                <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr_auto] gap-2 items-end">
                  <Input
                    label={tr('卷名称', 'Volume Name')}
                    required
                    placeholder={tr('例：data', 'e.g. data')}
                    pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,62}"
                    value={hv.name}
                    onChange={(e) => {
                      const nextName = e.target.value;
                      onChange({
                        ...value,
                        host_volumes: value.host_volumes.map((item, i) => {
                          if (i !== idx) return item;
                          const autoPath = nextName.trim() ? `/opt/nomad-deck/nomad/volumes/${nextName.trim()}` : '/opt/nomad-deck/nomad/volumes/';
                          return {
                            ...item,
                            name: nextName,
                            path: item.customPath ? item.path : autoPath,
                          };
                        }),
                      });
                    }}
                  />
                  <Input
                    label={tr('宿主机路径', 'Host Path')}
                    required
                    placeholder={tr('例：/opt/nomad-deck/nomad/volumes/data', 'e.g. /opt/nomad-deck/nomad/volumes/data')}
                    value={hv.path}
                    onChange={(e) => {
                      const nextPath = e.target.value;
                      onChange({
                        ...value,
                        host_volumes: value.host_volumes.map((item, i) =>
                          i === idx ? { ...item, path: nextPath, customPath: true } : item,
                        ),
                      });
                    }}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    title={tr('移除该 Host Volume', 'Remove Host Volume')}
                    onClick={() =>
                      onChange({
                        ...value,
                        host_volumes: value.host_volumes.filter((_, i) => i !== idx),
                      })
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                  </Button>
                </div>
                <div className="flex flex-wrap gap-4 text-slate-600 dark:text-slate-300">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hv.read_only}
                      onChange={(e) =>
                        onChange({
                          ...value,
                          host_volumes: value.host_volumes.map((item, i) =>
                            i === idx ? { ...item, read_only: e.target.checked } : item,
                          ),
                        })
                      }
                    />
                    <span>{tr('只读（read_only）', 'Read-only (read_only)')}</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hv.create}
                      onChange={(e) =>
                        onChange({
                          ...value,
                          host_volumes: value.host_volumes.map((item, i) =>
                            i === idx ? { ...item, create: e.target.checked } : item,
                          ),
                        })
                      }
                    />
                    <span>{tr('目录不存在时自动创建', 'Create directory if missing')}</span>
                  </label>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Host Networks */}
      <div hidden={Boolean(section && section !== 'storage')} data-node-config-section="storage" className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-slate-800 dark:text-slate-100">
            <TermLabel
              term={tr('Host Networks（宿主机网络）', 'Host Networks')}
              tip={tr('在 Client 节点生成 71-host-network-<name>.hcl（client { host_network }），需至少填写 CIDR 或网卡名，Job 端口可通过 host_network 绑定指定网络。', 'Generates 71-host-network-<name>.hcl (client { host_network }) on Client nodes. Specify cidr and/or interface so Job ports can bind via host_network.')}
            />
          </div>
          <Button
            size="sm"
            onClick={() =>
              onChange({
                ...value,
                host_networks: [
                  ...value.host_networks,
                  { name: '', cidr: '', interface: '', reserved_ports: '' },
                ],
              })
            }
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{tr('添加网络', 'Add Network')}</span>
          </Button>
        </div>
        {inheritedNetworks.map((hn) =>
          inheritedRow(`in-${hn.name}`, `${hn.name} · ${[hn.cidr, hn.interface, hn.reserved_ports].filter(Boolean).join(' / ')}`, value.host_networks.some((n) => n.name === hn.name)),
        )}
        {value.host_networks.length === 0 ? (
          <p className="text-slate-500">{inherit ? tr('本节点没有额外的 Host Network。', 'No node-specific Host Networks.') : tr('未配置 Host Network（默认使用宿主机主网卡）。', 'No Host Networks configured.')}</p>
        ) : (
          <div className="space-y-2.5">
            {value.host_networks.map((hn, idx) => (
              <div key={idx} className="rounded-lg border border-slate-200/80 dark:border-slate-800 p-2.5 space-y-2 bg-slate-50/50 dark:bg-slate-950/30">
                <div className="grid grid-cols-1 sm:grid-cols-[130px_1fr_1fr_1fr_auto] gap-2 items-end">
                  <Input
                    label={tr('网络名称', 'Name')}
                    required
                    placeholder={tr('例：loopback', 'e.g. loopback')}
                    pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,62}"
                    value={hn.name}
                    onChange={(e) =>
                      onChange({
                        ...value,
                        host_networks: value.host_networks.map((item, i) =>
                          i === idx ? { ...item, name: e.target.value } : item,
                        ),
                      })
                    }
                  />
                  <Input
                    label="CIDR"
                    placeholder={tr('例：127.0.0.1/32', 'e.g. 127.0.0.1/32')}
                    value={hn.cidr}
                    onChange={(e) =>
                      onChange({
                        ...value,
                        host_networks: value.host_networks.map((item, i) =>
                          i === idx ? { ...item, cidr: e.target.value } : item,
                        ),
                      })
                    }
                  />
                  <Input
                    label={tr('网卡接口 (interface)', 'Interface')}
                    placeholder={tr('例：lo / eth0', 'e.g. lo / eth0')}
                    value={hn.interface}
                    onChange={(e) =>
                      onChange({
                        ...value,
                        host_networks: value.host_networks.map((item, i) =>
                          i === idx ? { ...item, interface: e.target.value } : item,
                        ),
                      })
                    }
                  />
                  <Input
                    label={tr('保留端口 (reserved_ports)', 'Reserved Ports')}
                    placeholder={tr('例：22,80-85', 'e.g. 22,80-85')}
                    value={hn.reserved_ports}
                    onChange={(e) =>
                      onChange({
                        ...value,
                        host_networks: value.host_networks.map((item, i) =>
                          i === idx ? { ...item, reserved_ports: e.target.value } : item,
                        ),
                      })
                    }
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    title={tr('移除该 Host Network', 'Remove Host Network')}
                    onClick={() =>
                      onChange({
                        ...value,
                        host_networks: value.host_networks.filter((_, i) => i !== idx),
                      })
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Task Drivers: Docker / raw_exec / Denylist */}
      <div hidden={Boolean(section && section !== 'plugins')} data-node-config-section="plugins" className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-slate-800 dark:text-slate-100">{tr('任务驱动插件（Docker / raw_exec / 驱动黑白名单）', 'Task Drivers (Docker / raw_exec / Denylist)')}</div>
          {inheritBar('docker')}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <fieldset disabled={locked('docker')} className="contents">
          <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={value.docker.volumes}
              onChange={(e) => onChange({ ...value, docker: { ...value.docker, volumes: e.target.checked } })}
            />
            <span>{tr('Docker 允许卷挂载（volumes）', 'Docker Allow Volumes')}</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={value.docker.allow_privileged}
              onChange={(e) => onChange({ ...value, docker: { ...value.docker, allow_privileged: e.target.checked } })}
            />
            <span>{tr('Docker 允许特权容器（privileged）', 'Docker Allow Privileged')}</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={value.docker.disable_image_gc}
              onChange={(e) => onChange({ ...value, docker: { ...value.docker, disable_image_gc: e.target.checked } })}
            />
            <span>{tr('关闭 Docker 镜像自动 GC', 'Disable Docker Image Auto-GC')}</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={value.docker.disable_container_gc}
              onChange={(e) => onChange({ ...value, docker: { ...value.docker, disable_container_gc: e.target.checked } })}
            />
            <span>{tr('关闭 Docker 容器自动 GC (gc.container=false)', 'Disable Docker Container GC (gc.container=false)')}</span>
          </label>
          </fieldset>
          <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
            <fieldset disabled={locked('raw_exec')} className="contents">
            <label className="flex items-center gap-2 cursor-pointer text-amber-700 dark:text-amber-300">
              <input
                type="checkbox"
                checked={value.raw_exec}
                onChange={(e) => onChange({ ...value, raw_exec: e.target.checked })}
              />
              <span>{tr('启用 raw_exec（宿主机直接执行，无隔离）', 'Enable raw_exec (unisolated host execution)')}</span>
            </label>
            </fieldset>
            {inheritBar('raw_exec')}
          </div>
        </div>
        <details open={section ? undefined : true} className={section ? 'border-t border-slate-100 pt-3 dark:border-slate-800' : undefined}>
          <summary hidden={!section} className="cursor-pointer text-slate-500 dark:text-slate-400">{tr('回收策略、私有仓库与驱动禁用', 'Garbage Collection, Registry & Driver Denylist')}</summary>
          <div className="space-y-3 pt-3">
        <fieldset disabled={locked('docker')} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label={tr('Docker 镜像 GC 延迟 (gc.image_delay)', 'Docker Image GC Delay')}
            placeholder={tr('默认：3m', 'Default: 3m')}
            value={value.docker.image_gc_delay}
            onChange={(e) => onChange({ ...value, docker: { ...value.docker, image_gc_delay: e.target.value } })}
          />
          <Input
            label={tr('Docker 私有仓库 Auth 文件路径（可选）', 'Docker Registry Auth File (optional)')}
            placeholder={tr('例：/root/.docker/config.json', 'e.g. /root/.docker/config.json')}
            value={value.docker.auth_config}
            onChange={(e) => onChange({ ...value, docker: { ...value.docker, auth_config: e.target.value } })}
          />
        </div>
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-slate-700 dark:text-slate-300">
              {tr('Docker 附加容器标签 (extra_labels，逗号分隔)', 'Docker Extra Labels (extra_labels, comma-separated)')}
            </span>
            <button
              type="button"
              onClick={() => onChange({ ...value, docker: { ...value.docker, extra_labels: COMMON_DOCKER_EXTRA_LABELS } })}
              className="text-indigo-600 hover:underline dark:text-indigo-400"
            >
              {tr('填入常用 Nomad 标签', 'Fill common Nomad labels')}
            </button>
          </div>
          <Input
            placeholder={tr('例：job_name, task_group_name, task_name', 'e.g. job_name, task_group_name, task_name')}
            value={value.docker.extra_labels}
            onChange={(e) => onChange({ ...value, docker: { ...value.docker, extra_labels: e.target.value } })}
          />
        </div>
        <div className="rounded-lg border border-slate-200/80 dark:border-slate-800 p-2.5 space-y-2.5 bg-slate-50/50 dark:bg-slate-950/30">
          <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={value.docker.dangling_containers.customized}
              onChange={(e) =>
                onChange({
                  ...value,
                  docker: {
                    ...value.docker,
                    dangling_containers: { ...value.docker.dangling_containers, customized: e.target.checked },
                  },
                })
              }
            />
            <span>{tr('自定义 Docker 悬空容器回收策略 (gc.dangling_containers)', 'Customize Dangling Containers GC (gc.dangling_containers)')}</span>
          </label>
          {value.docker.dangling_containers.customized && (
            <div className="space-y-2.5 pt-1">
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={value.docker.dangling_containers.enabled}
                    onChange={(e) =>
                      onChange({
                        ...value,
                        docker: {
                          ...value.docker,
                          dangling_containers: { ...value.docker.dangling_containers, enabled: e.target.checked },
                        },
                      })
                    }
                  />
                  <span>{tr('启用悬空容器清理 (enabled)', 'Enabled')}</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={value.docker.dangling_containers.dry_run}
                    onChange={(e) =>
                      onChange({
                        ...value,
                        docker: {
                          ...value.docker,
                          dangling_containers: { ...value.docker.dangling_containers, dry_run: e.target.checked },
                        },
                      })
                    }
                  />
                  <span>{tr('仅演练不删除 (dry_run)', 'Dry Run')}</span>
                </label>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label={tr('巡检周期 (period)', 'Period')}
                  placeholder={tr('例：10m', 'e.g. 10m')}
                  value={value.docker.dangling_containers.period}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      docker: {
                        ...value.docker,
                        dangling_containers: { ...value.docker.dangling_containers, period: e.target.value },
                      },
                    })
                  }
                />
                <Input
                  label={tr('创建宽限期 (creation_grace)', 'Creation Grace')}
                  placeholder={tr('例：10m', 'e.g. 10m')}
                  value={value.docker.dangling_containers.creation_grace}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      docker: {
                        ...value.docker,
                        dangling_containers: { ...value.docker.dangling_containers, creation_grace: e.target.value },
                      },
                    })
                  }
                />
              </div>
            </div>
          )}
        </div>
        </fieldset>
        <div className="space-y-2 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-slate-700 dark:text-slate-300 font-medium">{tr('驱动禁用列表（driver.denylist）', 'Driver Denylist (driver.denylist)')}</div>
            {inheritBar('driver_denylist')}
          </div>
          <fieldset disabled={locked('driver_denylist')} className="space-y-2">
          <div className="flex flex-wrap gap-3">
            {COMMON_DRIVERS.map((drv) => (
              <label key={drv} className="flex items-center gap-1.5 cursor-pointer text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={value.driver_denylist.includes(drv)}
                  onChange={(e) => toggleDeny(drv, e.target.checked)}
                />
                <span className="font-mono">{drv}</span>
              </label>
            ))}
          </div>
          <Input
            label={tr('其他禁用驱动（逗号分隔，可选）', 'Additional Denied Drivers (comma-separated)')}
            placeholder={tr('例：rkt, singularity', 'e.g. rkt, singularity')}
            value={value.extra_denylist}
            onChange={(e) => onChange({ ...value, extra_denylist: e.target.value })}
          />
          </fieldset>
        </div>
          </div>
        </details>
      </div>

      {/* Node Pool / CPU / Meta */}
      <div hidden={Boolean(section && section !== 'node')} data-node-config-section="node" className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3">
        <div className="font-semibold text-slate-800 dark:text-slate-100">{tr('节点资源池、算力与 Client Meta 标签', 'Node Pool, CPU Compute & Client Meta')}</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <fieldset disabled={locked('node_pool')} className="space-y-1">
            <div className="flex justify-end">{inheritBar('node_pool')}</div>
            <Input
              label={tr('Node Pool（留空为 default）', 'Node Pool (blank = default)')}
              list="nomad-node-pool-list"
              placeholder={tr('默认：default', 'Default: default')}
              value={value.node_pool}
              onChange={(e) => onChange({ ...value, node_pool: e.target.value })}
            />
            {nodePools.length > 0 && (
              <datalist id="nomad-node-pool-list">
                {nodePools.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            )}
          </fieldset>
          <fieldset disabled={locked('cpu_total_compute')} className="space-y-1">
            <div className="flex justify-end">{inheritBar('cpu_total_compute')}</div>
            <Input
              label={tr('CPU 总算力覆盖（MHz，0=自动探测）', 'CPU Total Compute Override (MHz, 0=auto)')}
              type="number"
              min={0}
              placeholder={tr('默认：0（自动探测）', 'Default: 0 (auto)')}
              value={value.cpu_total_compute}
              onChange={(e) => onChange({ ...value, cpu_total_compute: e.target.value })}
            />
          </fieldset>
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-medium text-slate-700 dark:text-slate-300">Client Meta（72-client-meta.hcl）</span>
            <Button
              size="sm"
              onClick={() => onChange({ ...value, meta: [...value.meta, { key: '', value: '' }] })}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('添加标签', 'Add Tag')}</span>
            </Button>
          </div>
          {inheritedMeta.map((row) => inheritedRow(`im-${row.key}`, `${row.key} = ${row.value}`, value.meta.some((m) => m.key === row.key)))}
          {value.meta.map((row, idx) => (
            <div key={idx} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-center">
              <Input
                aria-label={tr(`Meta 第 ${idx + 1} 行的键`, `Meta row ${idx + 1} key`)}
                placeholder={tr('例：rack', 'e.g. rack')}
                value={row.key}
                onChange={(e) =>
                  onChange({
                    ...value,
                    meta: value.meta.map((m, i) => (i === idx ? { ...m, key: e.target.value } : m)),
                  })
                }
              />
              <Input
                aria-label={tr(`Meta 第 ${idx + 1} 行的值`, `Meta row ${idx + 1} value`)}
                placeholder={tr('例：r1', 'e.g. r1')}
                value={row.value}
                onChange={(e) =>
                  onChange({
                    ...value,
                    meta: value.meta.map((m, i) => (i === idx ? { ...m, value: e.target.value } : m)),
                  })
                }
              />
              <Button
                size="sm"
                variant="ghost"
                aria-label={tr(`删除 Meta 第 ${idx + 1} 行`, `Remove meta row ${idx + 1}`)}
                title={tr('删除该标签', 'Remove tag')}
                onClick={() => onChange({ ...value, meta: value.meta.filter((_, i) => i !== idx) })}
              >
                <Trash2 className="h-3.5 w-3.5 text-rose-500" />
              </Button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

const CUSTOM_HCL_PRESETS: Array<{
  id: string;
  label: string;
  labelEn: string;
  clientOnly?: boolean;
  hcl: string;
}> = [
  {
    id: 'client-loopback',
    label: 'Client 默认仅绑定回环（单机+反代）',
    labelEn: 'Client Loopback Default (Single-Node + Reverse Proxy)',
    clientOnly: true,
    hcl: `client {
  network_interface                  = "lo"
  preferred_address_family           = "ipv4"
  bind_wildcard_default_host_network = false
}`,
  },
  {
    id: 'client-reserved',
    label: 'Client 预留宿主机资源 (reserved)',
    labelEn: 'Client Reserved Resources',
    clientOnly: true,
    hcl: `client {
  reserved {
    cpu    = 200
    memory = 256
    disk   = 1024
  }
}`,
  },
  {
    id: 'limits',
    label: '连接限流 (limits)',
    labelEn: 'Connection Limits',
    hcl: `limits {
  http_max_conns_per_client = 200
}`,
  },
];

function CustomHCLSection({
  scope,
  value,
  onChange,
  includeClientPresets = true,
}: {
  scope: 'cluster' | 'node';
  value: string;
  onChange: (next: string) => void;
  includeClientPresets?: boolean;
}) {
  const { tr } = useI18n();
  const hasValue = value.trim().length > 0;
  const [expanded, setExpanded] = useState(hasValue);

  useEffect(() => {
    if (value.trim().length > 0) setExpanded(true);
  }, [value]);

  const fileName = scope === 'cluster' ? '90-cluster-custom.hcl' : '95-node-custom.hcl';
  const presets = CUSTOM_HCL_PRESETS.filter((p) => !p.clientOnly || includeClientPresets);
  const managedKeys = formManagedKeysInHCL(value, tr);

  const insertPreset = (hcl: string) => {
    const trimmed = value.trim();
    onChange(trimmed ? `${trimmed}\n\n${hcl}\n` : `${hcl}\n`);
    setExpanded(true);
  };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100 hover:text-indigo-600 dark:hover:text-indigo-400"
        >
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <Code2 className="h-3.5 w-3.5 text-indigo-500" />
          <span>
            {scope === 'cluster'
              ? tr(`集群自定义 HCL 配置（${fileName}，高级）`, `Cluster Custom HCL (${fileName}, Advanced)`)
              : tr(`节点自定义 HCL 配置（${fileName}，高级）`, `Node Custom HCL (${fileName}, Advanced)`)}
          </span>
          {hasValue && <Badge tone="blue">{tr('已配置', 'Configured')}</Badge>}
        </button>
        {expanded && hasValue && (
          <Button type="button" size="sm" variant="ghost" onClick={() => onChange('')}>
            {tr('清空', 'Clear')}
          </Button>
        )}
      </div>

      {expanded && (
        <div className="space-y-2.5 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">{tr('快捷插入：', 'Quick Insert:')}</span>
            {presets.map((p) => (
              <Button key={p.id} type="button" size="sm" onClick={() => insertPreset(p.hcl)}>
                <Plus className="h-3 w-3" />
                <span>{tr(p.label, p.labelEn)}</span>
              </Button>
            ))}
          </div>
          <CodeEditor
            value={value}
            onChange={onChange}
            height="180px"
            label={tr(`自定义 HCL (${fileName})`, `Custom HCL (${fileName})`)}
          />
          {managedKeys.length > 0 && scope === 'cluster' && (
            <p role="alert" className="rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] text-rose-800 dark:bg-rose-500/10 dark:text-rose-200">
              {tr(
                `包含由表单托管的配置（${managedKeys.join('、')}），保存会被拒绝：集群自定义 HCL 在节点配置之后加载，会悄悄覆盖每个节点自己的设置。请改在上方「Client 默认配置」中设置，节点仍可按需覆盖。`,
                `Contains form-managed settings (${managedKeys.join(', ')}); saving will be refused because cluster custom HCL loads after node settings and would silently override them. Use Client Defaults above instead.`,
              )}
            </p>
          )}
          {managedKeys.length > 0 && scope === 'node' && (
            <p className="rounded-lg bg-amber-50 px-2.5 py-2 text-[11px] text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
              {tr(
                `本节点自定义 HCL 设置了 ${managedKeys.join('、')}：它最后加载，生效时会覆盖表单中的同名配置。建议改用表单管理。`,
                `This node's custom HCL sets ${managedKeys.join(', ')}; it loads last and overrides the same form settings.`,
              )}
            </p>
          )}
          <p className="text-[11px] leading-5 text-slate-500 dark:text-slate-400">
            {tr(
              `将作为 ${fileName} 随配置代际下发并经 nomad config validate 校验，支持一键回滚。禁止覆盖核心托管项（tls、acl、ports、advertise、bind_addr、data_dir、vault、server.encrypt 等）；请勿在此硬编码明文密码或 Token。`,
              `Deployed as ${fileName} in the config generation, verified with nomad config validate, and rollback-safe. Overriding core managed fields (tls, acl, ports, advertise, bind_addr, data_dir, vault, server.encrypt, etc.) is blocked. Do not hardcode plaintext secrets or tokens here.`,
            )}
          </p>
        </div>
      )}
    </div>
  );
}

export function NomadClusterSettingsPanel({
  cluster,
  members = [],
  isNotDeployed = false,
  onSaved,
}: {
  cluster: any;
  members?: any[];
  isNotDeployed?: boolean;
  onSaved: (taskId?: string) => Promise<void> | void;
}) {
  const { tr } = useI18n();
  const [cniVersions, setCniVersions] = useState<string[]>([]);
  const [cniVersion, setCniVersion] = useState('');
  const [publicURL, setPublicURL] = useState('');
  const [telemetryDraft, setTelemetryDraft] = useState<TelemetryDraft>(defaultTelemetryDraft);
  const [uiEnabled, setUiEnabled] = useState(true);
  const [uiLabel, setUiLabel] = useState('');
  const [uiLabelBG, setUiLabelBG] = useState('');
  const [uiLabelFG, setUiLabelFG] = useState('');
  const [vaultUIURL, setVaultUIURL] = useState('');
  const [jobGC, setJobGC] = useState('');
  const [execEnabled, setExecEnabled] = useState(true);
  const [clientNetworkInterface, setClientNetworkInterface] = useState('');
  const [clientPreferredAddressFamily, setClientPreferredAddressFamily] = useState<ClusterPreferredAddressFamily>('ipv4');
  const [customHCL, setCustomHCL] = useState('');
  const [clientDefaults, setClientDefaults] = useState<ClientPluginDraft>(defaultClientPluginDraft);
  const [nomadProxyEnabled, setNomadProxyEnabled] = useState(false);
  const [confirmSingle, setConfirmSingle] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const isSingleDeployed = cluster?.mode === 'single' && cluster?.init_state === 'initialized';

  const resetDraft = useCallback(() => {
    if (!cluster) return;
    const st = cluster.settings || {};
    const ui = st.ui || {};
    setCniVersion(st.cni_version || '');
    setPublicURL(cluster.public_api_url || '');
    setTelemetryDraft(telemetryDraftFromSettings(st));
    setUiEnabled(!ui.disabled);
    setUiLabel(ui.label || '');
    setUiLabelBG(ui.label_background || '');
    setUiLabelFG(ui.label_text_color || '');
    setVaultUIURL(ui.vault_ui_url || '');
    setJobGC(st.job_gc_threshold || '');
    setExecEnabled(st.exec_enabled !== false);
    setClientNetworkInterface(st.client_network_interface || '');
    setClientPreferredAddressFamily(normalizeClusterPreferredFamily(st.client_preferred_address_family));
    setCustomHCL(st.custom_hcl || '');
    setClientDefaults(clientPluginDraftFromConfig(st.client_defaults));
    setConfirmSingle(false);
    setErr('');
  }, [cluster]);

  useEffect(() => {
    resetDraft();
  }, [resetDraft]);

  useEffect(() => {
    void apiGet('/api/v1/releases/cni')
      .then((r) => setCniVersions((r.versions || []) as string[]))
      .catch(() => setCniVersions([]));
    void apiGet('/api/v1/settings')
      .then((r) => {
        setNomadProxyEnabled(Boolean(r.settings?.['proxy.use_for_nomad'] ?? r.settings?.['proxy.use_for_releases']));
      })
      .catch(() => {
        setNomadProxyEnabled(false);
      });
  }, []);

  const st = cluster?.settings || {};
  const ui = st.ui || {};
  const initTelemetry = telemetryDraftFromSettings(st);
  const clientDefaultsPayload = (d: ClientPluginDraft) => {
    const p: any = buildClientSettingsPayload(d);
    delete p.network_interface;
    delete p.preferred_address_family;
    return p;
  };
  const clientDefaultsDirty =
    JSON.stringify(clientDefaultsPayload(clientDefaults)) !== JSON.stringify(clientDefaultsPayload(clientPluginDraftFromConfig(st.client_defaults)));
  const overrideCounts = countOverrides(members);
  const isDirty = Boolean(
    cluster &&
      (cniVersion !== (st.cni_version || '') ||
        publicURL !== (cluster.public_api_url || '') ||
        uiEnabled !== !ui.disabled ||
        uiLabel !== (ui.label || '') ||
        uiLabelBG !== (ui.label_background || '') ||
        uiLabelFG !== (ui.label_text_color || '') ||
        vaultUIURL !== (ui.vault_ui_url || '') ||
        jobGC !== (st.job_gc_threshold || '') ||
        execEnabled !== (st.exec_enabled !== false) ||
        clientNetworkInterface !== (st.client_network_interface || '') ||
        clientPreferredAddressFamily !== normalizeClusterPreferredFamily(st.client_preferred_address_family) ||
        customHCL !== (st.custom_hcl || '') ||
        clientDefaultsDirty ||
        JSON.stringify(telemetryDraft) !== JSON.stringify(initTelemetry)),
  );

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cluster) return;
    setBusy(true);
    setErr('');
    try {
      const res = await apiPut(`/api/v1/clusters/${cluster.id}`, {
        public_api_url: publicURL.trim(),
        cni_version: cniVersion,
        ...buildTelemetryPayload(telemetryDraft),
        job_gc_threshold: jobGC.trim(),
        exec_enabled: execEnabled,
        client_network_interface: clientNetworkInterface.trim(),
        client_preferred_address_family: clientPreferredAddressFamily,
        custom_hcl: customHCL,
        ...(clientDefaultsDirty ? { client_defaults: clientDefaultsPayload(clientDefaults) } : {}),
        confirm_single_node: confirmSingle,
        ui: {
          disabled: !uiEnabled,
          label: uiLabel.trim() || undefined,
          label_background: uiLabelBG.trim() || undefined,
          label_text_color: uiLabelFG.trim() || undefined,
          vault_ui_url: vaultUIURL.trim() || undefined,
        },
      });
      await onSaved(res?.task?.id);
    } catch (ex: any) {
      setErr(ex?.message || tr('更新集群配置失败', 'Failed to update cluster settings'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title={tr('集群配置', 'Cluster Settings')}
      description={tr('统一配置 CNI 版本、Public API、原生 UI、运行指标采集与自定义 HCL 片段；保存后自动滚动下发到集群节点。', 'Configure CNI version, Public API, native UI, telemetry, and custom HCL snippets; saving rolls out updates across cluster nodes.')}
      actions={
        isDirty ? (
          <Badge tone="amber">{tr('有未保存修改', 'Unsaved changes')}</Badge>
        ) : undefined
      }
    >
      <form onSubmit={submit} className="space-y-4 text-xs">
        <ErrorAlert message={err} onClose={() => setErr('')} />
        {isNotDeployed && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200">
            {tr(
              '当前集群尚未完成首次部署：此处保存的参数会先写入集群草稿配置，回到「集群状态详情」点击部署时将自动生效。',
              'This cluster is not deployed yet: changes saved here are stored as pre-deploy settings and applied automatically when you deploy from Cluster Status.',
            )}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select label={tr('集群 CNI 插件版本', 'Cluster CNI Plugin Version')} value={cniVersion} onChange={(e) => setCniVersion(e.target.value)}>
            <option value="">{tr('未选择', 'Not selected')}</option>
            {cniVersions.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </Select>
          <Input
            label={tr('Job GC 回收阈值（例如 4h）', 'Job GC Threshold (e.g. 4h)')}
            placeholder={tr('默认：Nomad 内置', 'Default: Nomad built-in')}
            value={jobGC}
            onChange={(e) => setJobGC(e.target.value)}
          />
        </div>
        <Input
          label={tr('统一业务入口 URL（Public API URL）', 'Public API URL')}
          placeholder={tr('例：https://nomad.example.com', 'e.g. https://nomad.example.com')}
          value={publicURL}
          onChange={(e) => setPublicURL(e.target.value)}
        />
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3">
          <div className="font-semibold text-slate-800 dark:text-slate-100">{tr('Nomad 原生 UI 与交互控制', 'Nomad Native UI & Exec Controls')}</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={uiEnabled} onChange={(e) => setUiEnabled(e.target.checked)} />
              <span>{tr('启用 Nomad 原生 UI（35-ui.hcl）', 'Enable Nomad Native UI (35-ui.hcl)')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={execEnabled} onChange={(e) => setExecEnabled(e.target.checked)} />
              <span>{tr('允许交互式终端与 Job Action（Exec）', 'Allow Interactive Terminal & Job Exec')}</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-slate-500 dark:text-slate-400">
            <span>{tr('CNI 下载网络：', 'CNI Download Network: ')}{nomadProxyEnabled ? tr('通过系统代理', 'Via system proxy') : tr('直连', 'Direct')}</span>
            <Link to="/settings?tab=proxy" className="text-indigo-600 dark:text-indigo-400 hover:underline">
              {tr('前往下载代理设置', 'Configure download proxy')}
            </Link>
          </div>
          {uiEnabled && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <Input label={tr('UI 环境标签文字（例如 prod）', 'UI Environment Label (e.g. prod)')} value={uiLabel} onChange={(e) => setUiLabel(e.target.value)} />
              <Input label={tr('关联 Vault UI 地址（可选）', 'Linked Vault UI URL (optional)')} placeholder={tr('例：https://vault.example.com', 'e.g. https://vault.example.com')} value={vaultUIURL} onChange={(e) => setVaultUIURL(e.target.value)} />
              <Input label={tr('标签背景色（可选）', 'Label Background Color (optional)')} placeholder={tr('例：#dc2626 或 red', 'e.g. #dc2626 or red')} value={uiLabelBG} onChange={(e) => setUiLabelBG(e.target.value)} />
              <Input label={tr('标签文字色（可选）', 'Label Text Color (optional)')} placeholder={tr('例：#ffffff', 'e.g. #ffffff')} value={uiLabelFG} onChange={(e) => setUiLabelFG(e.target.value)} />
            </div>
          )}
        </div>
        <TelemetryFields value={telemetryDraft} onChange={setTelemetryDraft} />
        <ClientNetworkFields
          scope="cluster"
          networkInterface={clientNetworkInterface}
          onChangeNetworkInterface={setClientNetworkInterface}
          preferredAddressFamily={clientPreferredAddressFamily}
          onChangePreferredAddressFamily={(v) => setClientPreferredAddressFamily(normalizeClusterPreferredFamily(v))}
          customHCL={customHCL}
        />
        <section aria-labelledby="client-defaults-title" className="rounded-xl border border-indigo-200/70 bg-indigo-50/30 p-3.5 space-y-3 dark:border-indigo-500/20 dark:bg-indigo-500/5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 id="client-defaults-title" className="font-semibold text-slate-800 dark:text-slate-100">
              {tr('Client 默认配置（所有 Client 节点继承）', 'Client Defaults (inherited by every client)')}
            </h4>
            {clientDefaultsDirty && <Badge tone="amber">{tr('有未保存修改', 'Unsaved changes')}</Badge>}
          </div>
          <p className="text-[11px] leading-5 text-slate-500 dark:text-slate-400">
            {tr(
              '这里是集群级默认值：没有在节点上覆盖的项一律跟随这里，修改后滚动下发到这些节点；新加入的节点也直接继承。节点可在「插件/配置」中按组覆盖。Meta、Host Volume、Host Network 会与节点自己的条目合并，同名时以节点为准。',
              'Cluster-wide defaults: every group a node does not override follows these values, and changes roll out to those nodes; new nodes inherit them. Nodes can override per group under Plugins/Config. Meta, Host Volumes and Host Networks merge with node entries (the node wins on the same name).',
            )}
          </p>
          <ClientPluginFields
            value={clientDefaults}
            onChange={setClientDefaults}
            cniVersions={cniVersions}
            cniVersion={cniVersion}
            onChangeCNIVersion={setCniVersion}
            cniVersionEditable={false}
            hideClientNetwork
            overrideCounts={overrideCounts}
          />
        </section>
        <CustomHCLSection scope="cluster" value={customHCL} onChange={setCustomHCL} />
        {isSingleDeployed && (
          <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200 cursor-pointer">
            <input
              className="mt-0.5"
              type="checkbox"
              required
              checked={confirmSingle}
              onChange={(e) => setConfirmSingle(e.target.checked)}
            />
            <span>{tr('单机模式滚动下发配置会重启唯一节点并短时中断 API 与调度，我已知悉并确认执行。', 'In single-node mode, rolling config deployment restarts the sole node and briefly interrupts API and scheduling. I understand and confirm.')}</span>
          </label>
        )}
        <div className="flex justify-end gap-2 pt-2">
          {isDirty && (
            <Button type="button" disabled={busy} onClick={resetDraft}>
              {tr('重置修改', 'Reset')}
            </Button>
          )}
          <Button type="submit" variant="primary" loading={busy}>
            {isNotDeployed ? tr('保存部署前配置', 'Save Pre-Deploy Config') : tr('保存并下发配置', 'Save & Apply Config')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function NomadClusterProxyPanel({
  cluster,
  members = [],
  isNotDeployed = false,
  onSaved,
}: {
  cluster: any;
  members?: any[];
  isNotDeployed?: boolean;
  onSaved: (taskId?: string) => Promise<void> | void;
}) {
  const { tr } = useI18n();
  const askConfirm = useConfirm();
  const { isAdmin } = useAuth();
  const toast = useToast();
  const { openTask } = useOpsDrawer();
  const [clusterProxy, setClusterProxy] = useState<ProxyDraft>(emptyProxyDraft);
  const [resetKey, setResetKey] = useState(0);
  const [testing, setTesting] = useState(false);
  const [testTarget, setTestTarget] = useState('');
  const [testRows, setTestRows] = useState<ClusterProxyTestRow[] | null>(null);
  const [controlPlaneProxy, setControlPlaneProxy] = useState<any>(null);
  const [confirmSingle, setConfirmSingle] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const isSingleDeployed = cluster?.mode === 'single' && cluster?.init_state === 'initialized';

  const resetDraft = useCallback(() => {
    if (!cluster) return;
    const st = cluster.settings || {};
    setClusterProxy(proxyDraftFrom(st.proxy, 'cluster'));
    setResetKey((k) => k + 1);
    setTestRows(null);
    setConfirmSingle(false);
    setErr('');
  }, [cluster]);

  useEffect(() => {
    resetDraft();
  }, [resetDraft]);

  useEffect(() => {
    void apiGet('/api/v1/settings/proxy')
      .then((r) =>
        setControlPlaneProxy(
          r.proxy
            ? {
                configured: Boolean(r.proxy.configured),
                type: r.proxy.type,
                address: r.proxy.host ? `${r.proxy.host}:${r.proxy.port}` : '',
                no_proxy: Array.isArray(r.proxy.no_proxy) ? r.proxy.no_proxy : undefined,
              }
            : null,
        ),
      )
      .catch(() => setControlPlaneProxy(null));
  }, []);

  const st = cluster?.settings || {};
  const initClusterProxy = proxyDraftFrom(st.proxy, 'cluster');
  const isDirty = Boolean(cluster && !isProxyDraftEqual(clusterProxy, initClusterProxy));

  const offerMemberDockerApply = async () => {
    if (!cluster) return;
    try {
      const r = await apiGet(`/api/v1/clusters/${cluster.id}/docker/status`);
      const pending = (r.hosts || []).filter((h: any) => h.config_state === 'pending');
      if (pending.length === 0) return;
      const ok = await askConfirm(
        tr(
          `集群代理已变更，${pending.length} 台成员主机的 Docker 镜像拉取代理需要重新下发才会生效（会依次重启这些主机的 Docker，Nomad 原地重启其上的容器任务）。是否立即下发？如需先疏散，可稍后在 Docker 集群模板页操作。`,
          `The cluster proxy changed; ${pending.length} member host(s) need their Docker pull proxy re-applied (restarts Docker one host at a time; Nomad restarts container tasks in place). Apply now? To drain first, apply later from the Docker cluster page.`,
        ),
        { title: tr('下发成员 Docker 配置', 'Apply Member Docker Config'), confirmText: tr('立即下发', 'Apply Now') },
      );
      if (!ok) return;
      const res = await apiPost(`/api/v1/clusters/${cluster.id}/docker/apply`, { all: false, drain: false });
      if (res?.task?.id) openTask(res.task.id, tr('下发成员 Docker 配置', 'Apply Member Docker Config'));
    } catch (ex: any) {
      toast.error(ex?.message || tr('下发成员 Docker 配置失败', 'Failed to apply member Docker config'));
    }
  };

  const testClusterProxy = async () => {
    if (!cluster) return;
    setTesting(true);
    setTestRows(null);
    try {
      const body: Record<string, any> = { proxy: proxyPayloadValue(clusterProxy), target_url: testTarget.trim() };
      const pw = proxyPayloadPassword(clusterProxy);
      if (pw !== undefined) body.password = pw;
      const res = await apiPost(`/api/v1/clusters/${cluster.id}/proxy/test`, body);
      setTestRows(Array.isArray(res?.results) ? res.results : []);
    } catch (ex: any) {
      toast.error(ex?.message || tr('测试集群代理失败', 'Cluster proxy test failed'));
    } finally {
      setTesting(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cluster) return;
    setBusy(true);
    setErr('');
    try {
      const res = await apiPut(`/api/v1/clusters/${cluster.id}`, {
        ...buildProxyPayload(clusterProxy, 'proxy'),
        confirm_single_node: confirmSingle,
      });
      await onSaved(res?.task?.id);
      if (isDirty) await offerMemberDockerApply();
    } catch (ex: any) {
      setErr(ex?.message || tr('更新集群代理失败', 'Failed to update cluster proxy'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title={tr('集群代理', 'Cluster Proxy')}
      description={tr(
        '作为集群内所有成员主机的默认兜底代理（包管理器、Docker 镜像拉取与 Nomad Artifact 下载在未单独设置且主机未设默认出站代理时生效）。',
        'Fallback proxy for all cluster member hosts (used by package managers, Docker image pulls, and Nomad artifacts when neither the consumer nor the host default outbound proxy is set).',
      )}
      actions={isDirty ? <Badge tone="amber">{tr('有未保存修改', 'Unsaved changes')}</Badge> : undefined}
    >
      <form onSubmit={submit} className="space-y-4 text-xs">
        <ErrorAlert message={err} onClose={() => setErr('')} />
        {isNotDeployed && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200">
            {tr(
              '当前集群尚未完成首次部署：此处保存的集群代理会先写入草稿配置，回到「集群状态详情」点击部署时将自动生效。',
              'This cluster is not deployed yet: the cluster proxy saved here is stored as pre-deploy settings and applied automatically when you deploy from Cluster Status.',
            )}
          </div>
        )}
        <ScopedProxyFields
          title={tr('集群代理', 'Cluster Proxy')}
          tip={tr(
            '集群内所有成员主机的包管理器、Docker 镜像拉取与 Nomad Artifact 下载在没有单独设置、且主机默认出站代理也未设置时使用它。保存后滚动重启 Nomad Client 生效，成员 Docker 需重新下发配置。',
            'Used by every member host for package managers, Docker image pulls and Nomad artifacts unless the consumer or the host default outbound proxy is set. Saving rolls Nomad clients; member Docker config must be re-applied.',
          )}
          level="cluster"
          value={clusterProxy}
          onChange={(next) => {
            setClusterProxy(next);
            setTestRows(null);
          }}
          controlPlane={controlPlaneProxy}
          noProxyHint={tr('直连例外 no_proxy（逗号分隔，Artifact 与 Docker 会自动附加回环和集群节点）', 'Bypass no_proxy (comma-separated; loopback and cluster nodes are added for Artifact and Docker)')}
          resetKey={resetKey}
          disabled={busy}
          onTest={isNotDeployed && members.length === 0 ? undefined : () => void testClusterProxy()}
          testing={testing}
          testLabel={tr('从所有成员主机测试', 'Test from All Members')}
          testTarget={testTarget}
          onTestTargetChange={setTestTarget}
          testTargetPlaceholder={tr('默认：https://github.com', 'Default: https://github.com')}
          testRows={testRows}
          onRevealPassword={
            isAdmin && cluster
              ? async () => {
                  const r = await apiPost(`/api/v1/clusters/${cluster.id}/proxy/reveal`, {});
                  return r.password || '';
                }
              : undefined
          }
        />
        {isSingleDeployed && (
          <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200 cursor-pointer">
            <input
              className="mt-0.5"
              type="checkbox"
              required
              checked={confirmSingle}
              onChange={(e) => setConfirmSingle(e.target.checked)}
            />
            <span>{tr('单机模式滚动下发代理配置会重启唯一节点并短时中断 API 与调度，我已知悉并确认执行。', 'In single-node mode, rolling proxy deployment restarts the sole node and briefly interrupts API and scheduling. I understand and confirm.')}</span>
          </label>
        )}
        <div className="flex justify-end gap-2 pt-2">
          {isDirty && (
            <Button type="button" disabled={busy} onClick={resetDraft}>
              {tr('重置修改', 'Reset')}
            </Button>
          )}
          <Button type="submit" variant="primary" loading={busy} disabled={!isDirty}>
            {isNotDeployed ? tr('保存部署前代理', 'Save Pre-Deploy Proxy') : tr('保存并下发代理', 'Save & Apply Proxy')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function NomadNodeConfigModal({
  open,
  cluster,
  member,
  nodePools,
  initialTab,
  onClose,
  onSubmitted,
}: {
  open: boolean;
  cluster: any;
  member: any;
  nodePools: string[];
  initialTab?: NodeConfigTab;
  onClose: () => void;
  onSubmitted: (taskId?: string, title?: string) => Promise<void>;
}) {
  const { locale, tr } = useI18n();
  const navigate = useNavigate();
  const toast = useToast();
  const askConfirm = useConfirm();
  const [draft, setDraft] = useState<ClientPluginDraft>(defaultClientPluginDraft);
  const [overrides, setOverrides] = useState<OverrideGroup[]>([]);
  const [cniVersions, setCniVersions] = useState<string[]>([]);
  const [cniVersion, setCniVersion] = useState('');
  const [reinstallCNI, setReinstallCNI] = useState(false);
  const [extraSANs, setExtraSANs] = useState('');
  const [customHCL, setCustomHCL] = useState('');
  const [artifactProxy, setArtifactProxy] = useState<ProxyDraft>(emptyProxyDraft);
  const [hostProxy, setHostProxy] = useState<any>(null);
  const [nomadProxyEnabled, setNomadProxyEnabled] = useState(false);
  const [testingArtifactProxy, setTestingArtifactProxy] = useState(false);
  const [artifactProxyTestResult, setArtifactProxyTestResult] = useState<ProxyTestResult | null>(null);
  const [confirmSingle, setConfirmSingle] = useState(false);
  const [dockerInfo, setDockerInfo] = useState<any>(null);
  const [dockerLoading, setDockerLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<NodeConfigTab>('plugins');
  const [reviewOpen, setReviewOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const initializedDraftKey = useRef('');

  const isClient = member ? member.role !== 'server' : false;
  const isInstalled = member?.install_state === 'installed';
  const isSingleServer = cluster?.mode === 'single' && member?.role !== 'client';
  const gen = Number(member?.config?.config_generation || 0);
  const clusterCNI = cluster?.settings?.cni_version || '';
  const hasDefaults = Boolean(cluster?.settings?.client_defaults);
  const defaultsDraft = useMemo(() => clientPluginDraftFromConfig(cluster?.settings?.client_defaults), [cluster?.settings?.client_defaults]);
  const originalOverrides = useMemo(() => normalizeOverrides(member?.config?.overrides), [member?.config?.overrides]);
  const originalDraft = useMemo(() => {
    const own = clientPluginDraftFromConfig(member?.config);
    return hasDefaults ? composeDraft(defaultsDraft, own, originalOverrides) : own;
  }, [member?.config, hasDefaults, defaultsDraft, originalOverrides]);
  const effectiveCNI = Boolean(member?.effective_client?.cni ?? member?.config?.cni);
  const showCNIProxyOption = isInstalled && isClient && draft.cni && (!effectiveCNI || reinstallCNI);

  const changes: Array<{ section: NodeConfigTab; label: string; before: string; after: string }> = [];
  const describe = (value: unknown): string => {
    if (typeof value === 'boolean') return value ? tr('开启', 'Enabled') : tr('关闭', 'Disabled');
    if (Array.isArray(value)) return value.length ? value.join(', ') : tr('未配置', 'Not configured');
    return String(value ?? '') || tr('未配置', 'Not configured');
  };
  const addChange = (section: NodeConfigTab, label: string, before: unknown, after: unknown) => {
    if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ section, label, before: describe(before), after: describe(after) });
  };
  if (isClient) {
    const original = originalDraft;
    if (hasDefaults) {
      addChange('plugins', tr('在本节点覆盖的配置组', 'Groups overridden on this node'), originalOverrides, overrides);
    }
    addChange('plugins', tr('CNI 网络插件', 'CNI Network Plugins'), original.cni, draft.cni);
    if (draft.cni) {
      addChange('plugins', tr('重新安装 CNI', 'Reinstall CNI'), false, reinstallCNI);
    }
    addChange('plugins', 'raw_exec', original.raw_exec, draft.raw_exec);
    const dockerLabels = {
      volumes: tr('Docker 卷挂载', 'Docker Volumes'),
      allow_privileged: tr('Docker 特权容器', 'Docker Privileged Containers'),
      disable_image_gc: tr('关闭镜像自动 GC', 'Disable Image Auto-GC'),
      image_gc_delay: tr('镜像 GC 延迟', 'Image GC Delay'),
      disable_container_gc: tr('关闭容器自动 GC', 'Disable Container Auto-GC'),
      extra_labels: tr('Docker 附加标签', 'Docker Extra Labels'),
      auth_config: tr('私有仓库 Auth 文件', 'Registry Auth File'),
    };
    for (const key of Object.keys(dockerLabels) as Array<keyof typeof dockerLabels>) {
      addChange('plugins', dockerLabels[key], original.docker[key], draft.docker[key]);
    }
    const danglingLabels = {
      customized: tr('自定义悬空容器回收', 'Customize Dangling Container GC'),
      enabled: tr('清理悬空容器', 'Clean Dangling Containers'),
      dry_run: tr('悬空容器仅演练', 'Dangling Container Dry Run'),
      period: tr('悬空容器巡检周期', 'Dangling Container GC Period'),
      creation_grace: tr('悬空容器创建宽限期', 'Dangling Container Creation Grace'),
    };
    for (const key of Object.keys(danglingLabels) as Array<keyof typeof danglingLabels>) {
      addChange('plugins', danglingLabels[key], original.docker.dangling_containers[key], draft.docker.dangling_containers[key]);
    }
    addChange('plugins', tr('驱动禁用列表', 'Driver Denylist'), [...original.driver_denylist].sort(), [...draft.driver_denylist].sort());
    addChange('plugins', tr('其他禁用驱动', 'Additional Denied Drivers'), original.extra_denylist, draft.extra_denylist);
    const volumeSummary = (items: HostVolumeDraft[]) => items.map((v) => `${v.name || tr('未命名', 'Unnamed')} → ${v.path} · ${v.read_only ? tr('只读', 'Read-only') : tr('读写', 'Read-write')}${v.create ? ` · ${tr('自动创建目录', 'Create directory')}` : ''}`);
    const networkSummary = (items: HostNetworkDraft[]) => items.map((n) => `${n.name || tr('未命名', 'Unnamed')} · ${[n.cidr, n.interface, n.reserved_ports].filter(Boolean).join(' / ')}`);
    addChange('storage', tr('默认指纹网卡', 'Default Network Interface'), original.network_interface, draft.network_interface);
    addChange('storage', tr('优先地址族', 'Preferred Address Family'), original.preferred_address_family, draft.preferred_address_family);
    addChange('storage', tr('宿主机挂载卷', 'Host Volumes'), volumeSummary(original.host_volumes), volumeSummary(draft.host_volumes));
    addChange('storage', tr('宿主机网络', 'Host Networks'), networkSummary(original.host_networks), networkSummary(draft.host_networks));
    addChange('node', 'Node Pool', original.node_pool, draft.node_pool);
    addChange('node', tr('CPU 总算力覆盖', 'CPU Total Compute Override'), original.cpu_total_compute, draft.cpu_total_compute);
    addChange('node', 'Client Meta', original.meta.map((m) => `${m.key}=${m.value}`), draft.meta.map((m) => `${m.key}=${m.value}`));
    if (!isProxyDraftEqual(artifactProxy, proxyDraftFrom(member?.config?.artifact_proxy))) {
      // 代理密码只提交给原接口，变更预览不展示凭据。
      changes.push({ section: 'proxy', label: tr('Artifact 拉取代理', 'Artifact Download Proxy'), before: tr('当前节点配置', 'Current node configuration'), after: tr('代理设置已修改', 'Proxy settings modified') });
    }
  }
  if (cluster?.tls_enabled) {
    addChange('proxy', tr('TLS 附加 SAN', 'Extra TLS SANs'), member?.config?.extra_sans || [], extraSANs.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean));
  }
  if (customHCL !== (member?.config?.custom_hcl || '')) {
    changes.push({ section: 'advanced', label: tr('节点自定义 HCL', 'Node Custom HCL'), before: member?.config?.custom_hcl ? tr('已配置', 'Configured') : tr('未配置', 'Not configured'), after: customHCL.trim() ? tr('已修改', 'Modified') : tr('清空', 'Cleared') });
  }
  const tabs = [
    ...(isClient ? [
      { id: 'plugins', label: tr('插件与驱动', 'Plugins & Drivers') },
      { id: 'storage', label: tr('存储与网络', 'Storage & Networks') },
      { id: 'node', label: tr('节点属性', 'Node Properties') },
    ] : []),
    ...(isClient || cluster?.tls_enabled ? [{ id: 'proxy', label: tr('代理与安全', 'Proxy & Security') }] : []),
    { id: 'advanced', label: tr('高级配置', 'Advanced') },
  ].map((item) => ({ ...item, badge: changes.filter((change) => change.section === item.id).length || undefined }));

  const confirmDiscard = async () => changes.length === 0 || askConfirm(
    tr(`有 ${changes.length} 项修改尚未保存，确认放弃这些修改吗？`, `Discard ${changes.length} unsaved changes?`),
    { title: tr('有未保存的修改', 'Unsaved Changes'), confirmText: tr('放弃修改', 'Discard Changes') },
  );
  const handleClose = async () => {
    if (!busy && !testingArtifactProxy && await confirmDiscard()) onClose();
  };

  const validateForm = () => {
    // 隐藏标签页仍保留表单字段，先定位首个无效字段再显示浏览器校验提示。
    const invalid = formRef.current?.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input:invalid, select:invalid, textarea:invalid');
    if (invalid) {
      const section = invalid.closest<HTMLElement>('[data-node-config-section]')?.dataset.nodeConfigSection as NodeConfigTab | undefined;
      if (section) setTab(section);
      requestAnimationFrame(() => invalid.reportValidity());
      return false;
    }
    if (isClient && draft.cni && !clusterCNI) {
      setTab('plugins');
      setErr(tr('集群尚未选择 CNI 插件版本：请先在「集群运维 → 集群配置」中选择 CNI 版本，再启用 CNI（建议在「Client 默认配置」中统一启用）', 'The cluster has no CNI plugin version: select one in Cluster Settings first (enable CNI in Client Defaults for all nodes)'));
      return false;
    }
    return true;
  };

  const refreshDockerInfo = useCallback(async () => {
    if (!member?.node_id || !isClient) return;
    setDockerLoading(true);
    try {
      const [r, hp] = await Promise.all([
        apiGet(`/api/v1/nodes/${member.node_id}/docker`),
        apiGet(`/api/v1/nodes/${member.node_id}/proxy`).catch(() => null),
      ]);
      setDockerInfo(r.docker || null);
      setHostProxy(hp?.proxy || null);
    } catch {
      setDockerInfo(null);
    } finally {
      setDockerLoading(false);
    }
  }, [member?.node_id, isClient]);

  useEffect(() => {
    if (!open) {
      initializedDraftKey.current = '';
      return;
    }
    if (!cluster || !member) return;
    // 仅在打开节点时初始化，避免后台轮询刷新覆盖未保存的编辑。
    const draftKey = `${cluster.id}:${member.node_id}`;
    if (initializedDraftKey.current === draftKey) return;
    initializedDraftKey.current = draftKey;
    {
      const own = clientPluginDraftFromConfig(member.config);
      const ov = normalizeOverrides(member.config?.overrides);
      const defaults = clientPluginDraftFromConfig(cluster.settings?.client_defaults);
      setDraft(cluster.settings?.client_defaults ? composeDraft(defaults, own, ov) : own);
      setOverrides(ov);
    }
    setCniVersion(cluster.settings?.cni_version || '');
    setReinstallCNI(false);
    setExtraSANs(Array.isArray(member.config?.extra_sans) ? member.config.extra_sans.join(', ') : '');
    setArtifactProxy(proxyDraftFrom(member.config?.artifact_proxy));
    setArtifactProxyTestResult(null);
    setCustomHCL(member.config?.custom_hcl || '');
    setConfirmSingle(false);
    setDockerInfo(null);
    setErr('');
    const validInitial =
      initialTab &&
      ((isClient && ['plugins', 'storage', 'node', 'proxy', 'advanced'].includes(initialTab)) ||
        (!isClient && ((cluster.tls_enabled && initialTab === 'proxy') || initialTab === 'advanced')));
    setTab(validInitial ? initialTab : isClient ? 'plugins' : cluster.tls_enabled ? 'proxy' : 'advanced');
    setReviewOpen(false);

    if (isClient) {
      void apiGet('/api/v1/releases/cni')
        .then((r) => setCniVersions((r.versions || []) as string[]))
        .catch(() => setCniVersions([]));
      void apiGet('/api/v1/settings')
        .then((r) => {
          setNomadProxyEnabled(Boolean(r.settings?.['proxy.use_for_nomad'] ?? r.settings?.['proxy.use_for_releases']));
        })
        .catch(() => {
          setNomadProxyEnabled(false);
        });
      void refreshDockerInfo();
    }
  }, [open, cluster, member, isClient, initialTab, refreshDockerInfo]);

  const submit = async () => {
    if (!cluster || !member || busy) return;
    if (!validateForm()) {
      setReviewOpen(false);
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const sans = extraSANs
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const clientPayload = isClient
        ? {
            ...buildClientSettingsPayload(draft),
            ...buildProxyPayload(artifactProxy, 'artifact_proxy'),
            ...(hasDefaults ? { overrides } : {}),
          }
        : {};
      const res = await apiPut(`/api/v1/clusters/${cluster.id}/nodes/${member.node_id}/config`, {
        ...clientPayload,
        extra_sans: sans.length > 0 ? sans : undefined,
        custom_hcl: customHCL,
        reinstall_cni: reinstallCNI,
        confirm_single_node: confirmSingle,
      });
      await onSubmitted(res?.task?.id, tr(`更新节点配置: ${member.name}`, `Update Node Config: ${member.name}`));
      setReviewOpen(false);
      onClose();
    } catch (ex: any) {
      setErr(ex?.message || tr('更新节点配置失败', 'Failed to update node config'));
    } finally {
      setBusy(false);
    }
  };

  const handleTestArtifactProxy = async () => {
    if (!cluster || !member) return;
    setTestingArtifactProxy(true);
    setArtifactProxyTestResult(null);
    setErr('');
    try {
      const res = await apiPost(
        `/api/v1/clusters/${cluster.id}/nodes/${member.node_id}/artifact-proxy/test`,
        buildProxyPayload(artifactProxy, 'artifact_proxy'),
      );
      setArtifactProxyTestResult(res?.result || null);
    } catch (ex: any) {
      setErr(ex?.message || tr('测试 Artifact 代理失败', 'Failed to test Artifact proxy'));
    } finally {
      setTestingArtifactProxy(false);
    }
  };

  const handleRollback = async () => {
    if (!cluster || !member) return;
    if (isInstalled && isSingleServer && !confirmSingle) {
      setErr(tr('单机模式回滚配置会重启唯一节点，请先勾选下方单机维护确认框。', 'Rolling back config in single-node mode restarts the sole node; please check the confirmation box below.'));
      return;
    }
    if (
      !(await askConfirm(tr(`确认将节点「${member.name}」的配置切回上一代际并重启 Nomad 服务吗？`, `Roll back node "${member.name}" to the previous config generation and restart Nomad?`), {
        title: tr('回滚节点配置代际', 'Rollback Node Config Generation'),
        confirmText: tr('确认回滚', 'Rollback'),
      }))
    ) {
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const res = await apiPost(`/api/v1/clusters/${cluster.id}/nodes/${member.node_id}/config/rollback`, {
        confirm_single_node: confirmSingle,
      });
      toast.success(tr('已发起配置代际回滚任务', 'Config generation rollback started'));
      await onSubmitted(res?.task?.id, tr(`回滚节点配置: ${member.name}`, `Rollback Node Config: ${member.name}`));
      onClose();
    } catch (ex: any) {
      setErr(ex?.message || tr('回滚配置失败', 'Failed to rollback config'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    <Modal
      open={open}
      title={
        <span className="inline-flex items-center gap-2">
          <span>{tr(`节点插件与配置：${member?.name}`, `Node Plugins & Config: ${member?.name}`)}</span>
          {gen > 0 && <Badge>{tr(`配置代际 #${gen}`, `Gen #${gen}`)}</Badge>}
        </span>
      }
      size="xl"
      busy={busy || testingArtifactProxy}
      onClose={() => void handleClose()}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {changes.length > 0 ? <Badge tone="amber">{tr(`${changes.length} 项修改未保存`, `${changes.length} unsaved changes`)}</Badge> : <span className="text-slate-500 dark:text-slate-400">{tr('配置与节点一致', 'Configuration unchanged')}</span>}
            {isInstalled && gen > 1 && (
              <Button type="button" size="sm" variant="ghost" disabled={busy || testingArtifactProxy} onClick={() => void handleRollback()}>
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{tr('回滚上一代际', 'Rollback Previous Gen')}</span>
              </Button>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2 sm:ml-auto">
            <Button type="button" disabled={busy || testingArtifactProxy} onClick={() => void handleClose()}>{tr('取消', 'Cancel')}</Button>
            <Button type="button" disabled={busy || testingArtifactProxy || changes.length === 0} onClick={() => setReviewOpen(true)}>{tr('查看变更', 'Review Changes')}</Button>
            <Button type="button" variant="primary" loading={busy} disabled={testingArtifactProxy || changes.length === 0} onClick={() => formRef.current?.requestSubmit()}>
              {isInstalled ? tr('保存并滚动生效', 'Save & Roll Out') : tr('保存配置', 'Save Config')}
            </Button>
          </div>
        </div>
      }
    >
      <form ref={formRef} noValidate onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !testingArtifactProxy && changes.length > 0 && validateForm()) setReviewOpen(true);
      }} className="space-y-4 text-xs">
        <ErrorAlert message={err} onClose={() => setErr('')} />
        {isClient && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 dark:border-slate-700 dark:bg-slate-950/30 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Container className="h-4 w-4 text-indigo-500 shrink-0" />
                <span className="font-semibold text-slate-800 dark:text-slate-100">
                  <TermLabel
                    term={tr('Docker Engine（容器运行时）', 'Docker Engine (Container Runtime)')}
                    tip={tr('Nomad Client 运行 Docker 类型容器任务所需的宿主机引擎；可直接在此安装、转为托管或配置镜像加速与代理。', 'Host container engine required for Nomad Docker tasks; install, adopt, or configure mirrors & proxy here.')}
                  />
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={dockerInfo?.mode === 'absent' ? 'primary' : 'secondary'}
                  disabled={busy || dockerLoading || !member?.node_id}
                  onClick={async () => {
                    if (!(await confirmDiscard())) return;
                    onClose();
                    navigate(dockerHostPath(member.node_id, 'config'));
                  }}
                >
                  {dockerInfo?.mode === 'absent' ? tr('前往安装 Docker', 'Install Docker in Runtime') : tr('前往配置 / 升级 Docker →', 'Configure / Upgrade Docker →')}
                </Button>
              </div>
            </div>
            {dockerLoading && !dockerInfo ? (
              <div className="text-slate-500">{tr('正在检查节点 Docker 状态…', 'Checking Docker status...')}</div>
            ) : dockerInfo ? (
              <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
                <Badge tone={dockerInfo.mode === 'absent' ? 'amber' : 'blue'}>{dockerModeLabelOf(dockerInfo.mode, locale)}</Badge>
                {dockerInfo.version && <span className="font-mono text-slate-800 dark:text-slate-100">{dockerInfo.version}</span>}
                {dockerInfo.mode !== 'absent' && <StatusBadge value={dockerInfo.status} />}
                {dockerInfo.mode === 'absent' && (
                  <span className="text-amber-700 dark:text-amber-300">
                    {tr('尚未安装 Docker Engine，无法在该节点调度 Docker 容器任务。', 'Docker Engine is not installed; Docker tasks cannot run on this node.')}
                  </span>
                )}
                {dockerInfo.mode !== 'absent' && dockerStatusLabelOf(dockerInfo.status, locale) && (
                  <span className="text-slate-500">({dockerStatusLabelOf(dockerInfo.status, locale)})</span>
                )}
              </div>
            ) : (
              <div className="text-slate-500">{tr('暂未获取到节点 Docker 状态，可点击右侧按钮进入管理或重试。', 'Docker status unavailable; click the button on the right to manage or retry.')}</div>
            )}
          </div>
        )}
        <div className="sticky -top-6 z-10 -mx-6 bg-white px-3 pt-2 dark:bg-slate-900">
          <SectionTabs variant="underline" tabs={tabs} active={tab} onChange={(next) => setTab(next as NodeConfigTab)} />
        </div>
        <div role="tabpanel" aria-label={tabs.find((item) => item.id === tab)?.label} className="min-h-[280px]">
        {isClient ? (
          <ClientPluginFields
            section={tab}
            value={draft}
            onChange={setDraft}
            cniVersions={cniVersions}
            cniVersion={cniVersion}
            onChangeCNIVersion={setCniVersion}
            cniVersionEditable={false}
            nodePools={nodePools}
            showReinstallCNI={isInstalled && Boolean(member?.config?.cni)}
            reinstallCNI={reinstallCNI}
            onChangeReinstallCNI={setReinstallCNI}
            clusterNetworkInterface={cluster?.settings?.client_network_interface || ''}
            clusterPreferredAddressFamily={normalizeClusterPreferredFamily(cluster?.settings?.client_preferred_address_family)}
            customHCL={customHCL}
            inherit={
              hasDefaults
                ? {
                    defaults: defaultsDraft,
                    overrides,
                    onToggle: (group, on) => {
                      const next = toggleOverride(draft, defaultsDraft, overrides, group, on);
                      setDraft(next.draft);
                      setOverrides(next.overrides);
                    },
                  }
                : undefined
            }
          />
        ) : (
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-slate-600 dark:border-slate-700 dark:bg-slate-950/40 dark:text-slate-300">
            {tr('纯 Server 节点不运行任务，仅支持配置 TLS 附加 SAN 与配置代际回滚；CNI、Host Volume、Docker 驱动等仅适用于 Client 或 Server + Client 节点。', 'Server-only nodes do not run tasks; only extra TLS SANs and config rollback apply. CNI, Host Volumes, and Docker apply to Client or Server+Client nodes.')}
          </div>
        )}

        <div hidden={tab !== 'proxy'} data-node-config-section="proxy" className="space-y-4">
        {cluster?.tls_enabled && (
          <Input
            label={tr('节点 TLS 证书附加 SAN（可选，逗号分隔）', 'Extra Node TLS SANs (optional, comma-separated)')}
            placeholder={tr('例：nomad-node.internal, 192.168.10.20', 'e.g. nomad-node.internal, 192.168.10.20')}
            value={extraSANs}
            onChange={(e) => setExtraSANs(e.target.value)}
          />
        )}

        {isClient && (
          <ScopedProxyFields
            title={tr('Artifact 拉取代理（Nomad Client）', 'Artifact Download Proxy (Nomad Client)')}
            tip={tr(
              '为 Nomad Client 配置 systemd HTTP(S) 代理并通过 84-artifact-proxy.hcl 放行环境变量给 artifact 下载器；自动排除回环、集群节点与关联 Vault 地址。raw_exec 任务默认也会继承这些代理变量。',
              'Configures the systemd HTTP(S) proxy drop-in and 84-artifact-proxy.hcl for Nomad artifact downloads, auto-bypassing loopback, cluster nodes and linked Vault hosts. raw_exec tasks also inherit these variables.',
            )}
            level="consumer"
            inheritLabel={tr('跟随主机默认出站代理', 'Follow host default outbound proxy')}
            value={artifactProxy}
            onChange={(next) => {
              setArtifactProxy(next);
              setArtifactProxyTestResult(null);
            }}
            effective={hostProxy?.effective?.artifact}
            inherited={hostProxy?.effective?.host_default}
            clusterName={cluster?.name}
            controlPlane={hostProxy?.control_plane}
            noProxyHint={tr('附加直连例外 no_proxy（逗号分隔，已自动包含回环、集群节点及关联 Vault）', 'Extra no_proxy (comma-separated; loopback, cluster & Vault IPs auto-added)')}
            resetKey={`${member?.node_id || ''}:${open ? 1 : 0}`}
            disabled={busy}
            onTest={() => void handleTestArtifactProxy()}
            testing={testingArtifactProxy}
            testLabel={tr('测试从节点出网', 'Test from Node')}
            testResult={artifactProxyTestResult}
            extraHeaderLinks={
              member?.node_id ? (
                <>
                  <button
                    type="button"
                    className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline"
                    onClick={async () => {
                      if (!(await confirmDiscard())) return;
                      onClose();
                      navigate(infraHostPath(member.node_id, 'proxy'));
                    }}
                  >
                    {tr('主机出站代理', 'Host Outbound Proxy')}
                  </button>
                  {cluster?.id && (
                    <button
                      type="button"
                      className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline"
                      onClick={async () => {
                        if (!(await confirmDiscard())) return;
                        onClose();
                        navigate(`/nomad?id=${encodeURIComponent(cluster.id)}&tab=ops&sub=proxy`);
                      }}
                    >
                      {tr('集群代理', 'Cluster Proxy')}
                    </button>
                  )}
                </>
              ) : undefined
            }
            onRevealPassword={
              member?.node_id
                ? async () => {
                    const r = await apiPost(`/api/v1/nodes/${member.node_id}/proxy/reveal`, { scope: 'artifact' });
                    return r.password || '';
                  }
                : undefined
            }
          />
        )}
        </div>

        <div hidden={tab !== 'advanced'} data-node-config-section="advanced">
        <CustomHCLSection scope="node" value={customHCL} onChange={setCustomHCL} includeClientPresets={isClient} />
        </div>

        {showCNIProxyOption && tab === 'plugins' && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-slate-500 dark:text-slate-400">
            <span>{tr('CNI 插件下载：', 'CNI plugin download: ')}{nomadProxyEnabled ? tr('通过系统代理', 'Via System Proxy') : tr('直连', 'Direct')}</span>
            <Link to="/settings?tab=proxy" className="text-indigo-600 dark:text-indigo-400 hover:underline">
              {tr('前往下载代理设置', 'Proxy Settings')}
            </Link>
          </div>
        )}
        </div>

        {isInstalled && isSingleServer && (
          <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200 cursor-pointer">
            <input
              className="mt-0.5"
              type="checkbox"
              required
              checked={confirmSingle}
              onChange={(e) => setConfirmSingle(e.target.checked)}
            />
            <span>{tr('单机模式更新节点配置会重启唯一节点并短时中断服务，我已知悉并确认继续。', 'Updating node config in single-node mode restarts the sole node and causes brief downtime. Confirm?')}</span>
          </label>
        )}

      </form>
    </Modal>
    <Modal
      open={open && reviewOpen}
      title={tr('确认节点配置变更', 'Confirm Node Configuration Changes')}
      busy={busy}
      onClose={() => setReviewOpen(false)}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" disabled={busy} onClick={() => setReviewOpen(false)}>{tr('继续编辑', 'Continue Editing')}</Button>
          <Button type="button" variant="primary" loading={busy} disabled={changes.length === 0} onClick={() => void submit()}>{tr('确认保存', 'Confirm Save')}</Button>
        </div>
      }
    >
      <div className="space-y-4 text-xs">
        <ErrorAlert message={err} onClose={() => setErr('')} />
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{member?.name}</Badge>
          {gen > 0 && <Badge>{tr(`配置代际 #${gen}`, `Gen #${gen}`)}</Badge>}
          <Badge tone="amber">{tr(`${changes.length} 项修改`, `${changes.length} changes`)}</Badge>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {changes.map((change, index) => (
            <div key={`${change.section}:${index}`} className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-[1fr_1fr_auto_1fr] sm:items-start">
              <span className="font-medium text-slate-800 dark:text-slate-100">{change.label}</span>
              <span className="break-words text-slate-500 dark:text-slate-400">{change.before}</span>
              <span aria-hidden="true" className="text-slate-400">→</span>
              <span className="break-words text-indigo-600 dark:text-indigo-300">{change.after}</span>
            </div>
          ))}
        </div>
        {isInstalled && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">{tr('保存后将下发配置并重启此节点的 Nomad 服务，可在运维任务中查看生效进度。', 'Saving deploys the configuration and restarts Nomad on this node. Track progress in the operations task.')}</div>}
      </div>
    </Modal>
    </>
  );
}
