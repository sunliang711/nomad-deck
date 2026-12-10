import { useEffect, useState, type ReactNode } from 'react';
import { Check, Pencil, Plus, Trash2 } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { Badge, Button, Input, TermLabel } from '../../components/ui';
import type { ClientPluginDraft, HostVolumeDraft } from './clientConfig';
import {
  HOST_VOLUME_CHECKBOX_LABELS,
  addEditingIndex,
  appendLoopbackHostNetwork,
  createEmptyHostVolume,
  hasLoopbackHostNetwork,
  removeEditingIndex,
  toggleEditingIndex,
  updateHostVolumeName,
} from './clientStorage';

interface HostStorageProps {
  value: ClientPluginDraft;
  onChange: (next: ClientPluginDraft) => void;
  hidden: boolean;
  inherit?: boolean;
  inheritedVolumes: HostVolumeDraft[];
  inheritedNetworks: ClientPluginDraft['host_networks'];
  inheritedRow: (key: string, text: string, shadowed: boolean) => ReactNode;
  resetKey?: string;
}

/** Host Volumes section: existing entries are read-only by default with per-row Edit buttons. */
export function HostVolumesSection({
  value,
  onChange,
  hidden,
  inherit,
  inheritedVolumes,
  inheritedRow,
  resetKey,
}: Pick<HostStorageProps, 'value' | 'onChange' | 'hidden' | 'inherit' | 'inheritedVolumes' | 'inheritedRow' | 'resetKey'>) {
  const { tr } = useI18n();
  const [editingIndices, setEditingIndices] = useState<number[]>([]);

  useEffect(() => {
    setEditingIndices([]);
  }, [resetKey]);

  const handleAddVolume = () => {
    const nextIndex = value.host_volumes.length;
    onChange({
      ...value,
      host_volumes: [...value.host_volumes, createEmptyHostVolume()],
    });
    setEditingIndices((prev) => addEditingIndex(prev, nextIndex));
  };

  return (
    <div hidden={hidden} data-node-config-section="storage" className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold text-slate-800 dark:text-slate-100">
          <TermLabel
            term={tr('Host Volumes（宿主机挂载卷）', 'Host Volumes')}
            tip={tr(
              '在 Client 节点生成 70-host-volume-<name>.hcl，Job 可通过 volume 块按名称挂载宿主机目录。禁止使用 /etc、/usr 等系统目录。',
              'Generates 70-host-volume-<name>.hcl on Client nodes so Jobs can mount host paths by volume name. System dirs like /etc and /usr are disallowed.',
            )}
          />
        </div>
        <Button size="sm" onClick={handleAddVolume}>
          <Plus className="h-3.5 w-3.5" />
          <span>{tr('添加卷', 'Add Volume')}</span>
        </Button>
      </div>

      {inheritedVolumes.map((hv) =>
        inheritedRow(
          `iv-${hv.name}`,
          `${hv.name} → ${hv.path}${hv.read_only ? ` · ${tr(HOST_VOLUME_CHECKBOX_LABELS.readOnly.zh, HOST_VOLUME_CHECKBOX_LABELS.readOnly.en)}` : ''}`,
          value.host_volumes.some((v) => v.name === hv.name),
        ),
      )}

      {value.host_volumes.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-slate-200 px-3 py-2.5 text-slate-500 dark:border-slate-800">
          <span>
            {inherit
              ? tr('本节点没有额外的 Host Volume。', 'No node-specific Host Volumes.')
              : tr('未配置 Host Volume。', 'No Host Volumes configured.')}
          </span>
          <Button size="sm" variant="ghost" onClick={handleAddVolume}>
            <Plus className="h-3.5 w-3.5" />
            <span>{tr('新增空行', 'Add Blank Row')}</span>
          </Button>
        </div>
      ) : (
        <div className="space-y-2.5">
          {value.host_volumes.map((hv, idx) => {
            const isEditing = editingIndices.includes(idx);
            if (!isEditing) {
              return (
                <div
                  key={idx}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/50 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/30"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">
                      {hv.name || tr('未命名', 'Unnamed')}
                    </span>
                    <span className="text-slate-400">→</span>
                    <span className="truncate font-mono text-slate-600 dark:text-slate-300">
                      {hv.path || '-'}
                    </span>
                    <Badge tone={hv.read_only ? 'amber' : 'neutral'}>
                      {hv.read_only
                        ? tr(HOST_VOLUME_CHECKBOX_LABELS.readOnly.zh, HOST_VOLUME_CHECKBOX_LABELS.readOnly.en)
                        : tr('读写', 'Read-write')}
                    </Badge>
                    {hv.create && (
                      <Badge tone="blue">
                        {tr(HOST_VOLUME_CHECKBOX_LABELS.autoCreate.zh, HOST_VOLUME_CHECKBOX_LABELS.autoCreate.en)}
                      </Badge>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={tr(`编辑 Host Volume ${hv.name || idx + 1}`, `Edit Host Volume ${hv.name || idx + 1}`)}
                    onClick={() => setEditingIndices((prev) => addEditingIndex(prev, idx))}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>{tr('编辑', 'Edit')}</span>
                  </Button>
                </div>
              );
            }

            return (
              <div key={idx} className="rounded-lg border border-indigo-200/80 dark:border-indigo-500/40 p-2.5 space-y-2 bg-slate-50/70 dark:bg-slate-950/40">
                <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr_auto] gap-2 items-end">
                  <Input
                    label={tr('卷名称', 'Volume Name')}
                    required
                    placeholder={tr('例：data', 'e.g. data')}
                    pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,62}"
                    value={hv.name}
                    onChange={(e) =>
                      onChange({
                        ...value,
                        host_volumes: value.host_volumes.map((item, i) =>
                          i === idx ? updateHostVolumeName(item, e.target.value) : item,
                        ),
                      })
                    }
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
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      title={tr('完成编辑', 'Done')}
                      onClick={() => setEditingIndices((prev) => toggleEditingIndex(prev, idx))}
                    >
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span>{tr('完成', 'Done')}</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      title={tr('移除该 Host Volume', 'Remove Host Volume')}
                      onClick={() => {
                        onChange({
                          ...value,
                          host_volumes: value.host_volumes.filter((_, i) => i !== idx),
                        });
                        setEditingIndices((prev) => removeEditingIndex(prev, idx));
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                    </Button>
                  </div>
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
                    <span>{tr(HOST_VOLUME_CHECKBOX_LABELS.readOnly.zh, HOST_VOLUME_CHECKBOX_LABELS.readOnly.en)}</span>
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
                    <span>{tr(HOST_VOLUME_CHECKBOX_LABELS.autoCreate.zh, HOST_VOLUME_CHECKBOX_LABELS.autoCreate.en)}</span>
                  </label>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Host Networks section with a quick-add button for loopback (127.0.0.1/32). */
export function HostNetworksSection({
  value,
  onChange,
  hidden,
  inherit,
  inheritedNetworks,
  inheritedRow,
}: Pick<HostStorageProps, 'value' | 'onChange' | 'hidden' | 'inherit' | 'inheritedNetworks' | 'inheritedRow'>) {
  const { tr } = useI18n();
  const hasLoopback = hasLoopbackHostNetwork(value.host_networks);

  return (
    <div hidden={hidden} data-node-config-section="storage" className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold text-slate-800 dark:text-slate-100">
          <TermLabel
            term={tr('Host Networks（宿主机网络）', 'Host Networks')}
            tip={tr(
              '在 Client 节点生成 71-host-network-<name>.hcl（client { host_network }），需至少填写 CIDR 或网卡名，Job 端口可通过 host_network 绑定指定网络。',
              'Generates 71-host-network-<name>.hcl (client { host_network }) on Client nodes. Specify cidr and/or interface so Job ports can bind via host_network.',
            )}
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            disabled={hasLoopback}
            title={
              hasLoopback
                ? tr('已存在 loopback 或 127.0.0.1/32 网络', 'loopback or 127.0.0.1/32 already configured')
                : tr('快捷添加 loopback (127.0.0.1/32)', 'Quick-add loopback (127.0.0.1/32)')
            }
            onClick={() =>
              onChange({
                ...value,
                host_networks: appendLoopbackHostNetwork(value.host_networks),
              })
            }
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{tr('快捷添加 loopback (127.0.0.1/32)', 'Add loopback (127.0.0.1/32)')}</span>
          </Button>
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
      </div>

      {inheritedNetworks.map((hn) =>
        inheritedRow(
          `in-${hn.name}`,
          `${hn.name} · ${[hn.cidr, hn.interface, hn.reserved_ports].filter(Boolean).join(' / ')}`,
          value.host_networks.some((n) => n.name === hn.name),
        ),
      )}

      {value.host_networks.length === 0 ? (
        <p className="text-slate-500">
          {inherit
            ? tr('本节点没有额外的 Host Network。', 'No node-specific Host Networks.')
            : tr('未配置 Host Network（默认使用宿主机主网卡）。', 'No Host Networks configured.')}
        </p>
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
  );
}
