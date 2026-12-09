import { RefreshCw, Server as ServerIcon, Terminal, Trash2 } from 'lucide-react';
import { fmtBytes, fmtTime } from '../../lib/api';
import type { InfraHostTab } from './navigation';
import {
  Badge,
  Button,
  InfoTip,
  SectionTabs,
  StatusBadge,
} from '../../components/UI';
import type { HostRecord, InfraPageState } from './useInfraPage';
import type { HostDetailView } from './detailView';

/** Host identity, actions, hardware summary and the detail tab bar. */
export function HostDetailHeader({ v, dn, d }: { v: InfraPageState; dn: HostRecord; d: HostDetailView }) {
  const { isAdmin, locale, tr, hostTab, setPwResetNode, detailWarnings, detailTesting, switchHostTab, openEditNode, openPushModal, testNode, openDocker, openTerminalFor, handleDeleteNode, refreshNodeMetrics } = v;
  const { dockerModeLabel, dockerStatusLabel } = d;
  return (
    <>
                <div className="space-y-4 rounded-2xl border border-[#e3e8f1] bg-white p-5 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold text-slate-900 dark:text-slate-100">
                        <ServerIcon className="h-5 w-5 shrink-0 text-indigo-500" aria-hidden="true" />
                        <span className="break-all">{dn.name}</span>
                        <StatusBadge value={dn.status || 'unknown'} />
                        {dn.status === 'online' && (dn.time_sync === 'unsynced' || dn.time_sync === 'skewed') && (
                          <Badge tone="amber">{tr('待校时', 'Clock Skew')}</Badge>
                        )}
                        {dn.is_control_plane_host && (
                          <span className="inline-flex items-center gap-0.5">
                            <Badge tone="amber">{tr('同机', 'Co-located')}</Badge>
                            <InfoTip
                              text={
                                dn.control_plane_in_docker
                                  ? tr(
                                      '该主机与 NomadDeck 控制面同机，且当前控制面运行在 Docker 容器中：请勿重装或重启该主机 Docker，否则会中断控制面服务；组成多节点集群时，请在集群配置中将管理地址（advertise_addr）设为真实内网 IP 而非 127.0.0.1。',
                                      'Co-located with NomadDeck control plane running inside a Docker container: do not reinstall or restart Docker here, as it will interrupt the control plane; use a real private IP (not 127.0.0.1) for advertise_addr in multi-node clusters.',
                                    )
                                  : tr(
                                      '该主机与 NomadDeck 控制面同机：组成多节点集群时，请在集群配置中将管理地址（advertise_addr）设为真实内网 IP 而非 127.0.0.1。',
                                      'Co-located with NomadDeck control plane: use a real private IP (not 127.0.0.1) for advertise_addr in multi-node clusters.',
                                    )
                              }
                            />
                          </span>
                        )}
                      </h2>
                      <div className="mt-1 break-all font-mono text-xs text-slate-500 dark:text-slate-400">
                        {dn.ssh_user}@{dn.host}:{dn.ssh_port} ·{' '}
                        {dn.last_checked_at
                          ? tr(`最近探测 ${fmtTime(dn.last_checked_at, locale)}`, `Last probed ${fmtTime(dn.last_checked_at, locale)}`)
                          : tr('尚未探测', 'Not probed yet')}
                      </div>
                      {dn.status === 'offline' && dn.last_error && (
                        <div className="mt-1.5 break-all rounded-lg border border-rose-200/80 bg-rose-50/70 px-2.5 py-1.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                          {tr('最近探测异常：', 'Last probe error: ')}
                          <span className="font-mono">{dn.last_error}</span>
                        </div>
                      )}
                    </div>

                    {isAdmin && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {dn.status !== 'online' && (
                          <Button size="sm" variant="primary" onClick={() => openPushModal(dn)}>
                            {tr('推送公钥', 'Push Key')}
                          </Button>
                        )}
                        <Button size="sm" loading={detailTesting} onClick={() => void testNode(dn)}>
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>{tr('重新探测', 'Re-probe')}</span>
                        </Button>
                        <Button size="sm" onClick={() => openTerminalFor(dn)}>
                          <Terminal className="h-3.5 w-3.5" />
                          <span>{tr('打开终端', 'Open Terminal')}</span>
                        </Button>
                        <Button size="sm" onClick={() => void refreshNodeMetrics(dn)}>
                          {tr('采集负载', 'Metrics')}
                        </Button>
                        <Button size="sm" onClick={() => openDocker(dn)}>
                          Docker
                        </Button>
                        <Button size="sm" onClick={() => setPwResetNode(dn)}>
                          {tr('重置指纹', 'Reset Key')}
                        </Button>
                        <Button size="sm" onClick={() => openEditNode(dn)}>
                          {tr('编辑主机', 'Edit Host')}
                        </Button>
                        <Button
                          size="sm"
                          variant="danger-outline"
                          onClick={() => void handleDeleteNode(dn, { redirectToList: true })}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>{tr('删除主机', 'Delete Host')}</span>
                        </Button>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <span>{dn.os_info || tr('系统信息待探测', 'OS Not Probed')}</span>
                    <span className="font-mono">{dn.arch || '-'}</span>
                    <span>
                      CPU{' '}
                      <span className="font-mono text-slate-800 dark:text-slate-200">
                        {dn.cpu_cores > 0 ? tr(`${dn.cpu_cores} 核`, `${dn.cpu_cores} cores`) : '-'}
                      </span>
                    </span>
                    <span>
                      {tr('内存', 'Mem')}{' '}
                      <span className="font-mono text-slate-800 dark:text-slate-200">
                        {dn.mem_total_bytes > 0 ? fmtBytes(dn.mem_total_bytes) : '-'}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span>Docker</span>
                      <Badge tone={dn.docker_mode === 'absent' ? 'neutral' : 'blue'}>{dockerModeLabel}</Badge>
                      {dn.docker_version && <span className="font-mono text-slate-800 dark:text-slate-200">{dn.docker_version}</span>}
                      {dn.docker_mode && dn.docker_mode !== 'absent' && (
                        <span className="text-slate-500">{dockerStatusLabel}</span>
                      )}
                    </span>
                  </div>

                  <SectionTabs
                    variant="underline"
                    tabs={[
                      { id: 'overview', label: tr('概览与资源', 'Overview & Resources') },
                      {
                        id: 'preflight',
                        label: tr('环境预检', 'Preflight Checks'),
                        badge: detailWarnings.length > 0 ? detailWarnings.length : undefined,
                      },
                      { id: 'identity', label: tr('SSH 与节点身份', 'SSH & Host Identity') },
                      { id: 'proxy', label: tr('出站代理', 'Outbound Proxy') },
                      { id: 'firewall', label: tr('防火墙设置', 'Firewall') },
                    ]}
                    active={hostTab}
                    onChange={(id) => switchHostTab(id as InfraHostTab)}
                  />
                </div>
    </>
  );
}
