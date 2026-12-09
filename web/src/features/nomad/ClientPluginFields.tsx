import { Container, Plus, Trash2 } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { normalizeNodePreferredFamily, type ClusterPreferredAddressFamily } from '../../lib/nomadClientNetwork';
import { type OverrideGroup } from '../../lib/clientInheritance';
import { Badge, Button, Input, Select, TermLabel } from '../../components/UI';
import { ClientNetworkFields } from './ClientNetworkFields';
import { ClientPluginDraft, COMMON_DRIVERS, COMMON_DOCKER_EXTRA_LABELS } from './clientConfig';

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

export const CUSTOM_HCL_PRESETS: Array<{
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
