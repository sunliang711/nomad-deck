import { Database, KeyRound, Server, SlidersHorizontal, Terminal } from 'lucide-react';
import { fmtTime } from '../../lib/api';
import { Badge, Button, Card, ExternalUrlLink, StatusBadge, TermLabel } from '../../components/ui';
import type { ClusterOpsState } from './useClusterOps';

/** Member table with per-node actions. */
export function ClusterMembersCard({ o }: { o: ClusterOpsState }) {
  const { product, cluster, status, clusterNodes, isAdmin, onOpenWebUI, onUninstall, onOpenJoin, onOpenLogs, onCheckGate, onRestartNode, onConfigureNode, nodeConfigs, busyKey, setRemoveTarget, setForceRemove, setVolumesNode, askConfirm, runBusy, isVault, isNomad, isConsul, serverCount, initialized, isVaultAwaitInit, blocked, productName, locale, tr } = o;
  return (
    <Card
      title={tr('节点成员状态', 'Cluster Members')}
      actions={
        isAdmin && (
          <Button size="sm" disabled={blocked || !initialized} onClick={onOpenJoin}>
            {tr('扩容节点', 'Add Node')}
          </Button>
        )
      }
    >
      <div className="overflow-x-auto">
        <table className="w-full min-w-[920px] text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 dark:border-slate-800 dark:text-slate-400 whitespace-nowrap">
              <th className="py-2.5 pr-4 font-medium">{tr('节点 / API 地址', 'Node / API Address')}</th>
              <th className="py-2.5 pr-4 font-medium">
                {isVault ? (
                  <TermLabel
                    term={tr('密封 / 状态', 'Seal / Status')}
                    tip={tr('Sealed 表示 Vault 主密钥未在内存中解封，无法提供服务；Unsealed 表示已解封可正常读写。', 'Sealed means Vault cannot serve requests until unsealed; Unsealed means ready for operations.')}
                  />
                ) : (
                  tr('角色 / 服务状态', 'Role / Service')
                )}
              </th>
              <th className="py-2.5 pr-4 font-medium">
                <TermLabel term={tr('Raft 角色', 'Raft Role')} tip={tr('节点在 Raft 共识集群中的角色（leader / follower / voter / none）。', 'Role in the Raft consensus group (leader / follower / voter / none).')} />
              </th>
              <th className="py-2.5 pr-4 font-medium">{tr('版本', 'Version')}</th>
              <th className="py-2.5 text-right font-medium">{tr('操作', 'Actions')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {clusterNodes.length === 0 && (
              <tr>
                <td colSpan={5} className="py-8 text-center text-slate-500">
                  {tr('正在读取节点状态…', 'Loading node statuses...')}
                </td>
              </tr>
            )}
            {clusterNodes.map((n: any) => {
              const nodeInstalled = Boolean(n.installed_version) || n.service_status === 'active' || n.reachable;
              const cfg = nodeConfigs?.[n.node_id];
              const hasClientBadges = Boolean(
                cfg &&
                  (cfg.cni ||
                    cfg.raw_exec ||
                    (Array.isArray(cfg.host_volumes) && cfg.host_volumes.length > 0) ||
                    (Array.isArray(cfg.host_networks) && cfg.host_networks.length > 0) ||
                    (Array.isArray(cfg.overrides) && cfg.overrides.length > 0) ||
                    cfg.custom_hcl),
              );
              return (
                <tr key={n.node_id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                  <td className="py-3.5 pr-4 align-top">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-slate-900 dark:text-slate-100">{n.name}</span>
                      {(isVault || !cluster?.settings?.ui?.disabled) &&
                        isAdmin &&
                        initialized &&
                        nodeInstalled &&
                        onOpenWebUI &&
                        /^https?:\/\//i.test(String(n.api_addr || n.advertise_addr || '')) && (
                        <button
                          type="button"
                          onClick={() => onOpenWebUI(String(n.api_addr || n.advertise_addr), n.name)}
                          title={tr(`验证管理员密码后自动登录 ${productName} UI，无需手动输入 Token，会话有效期为 1 小时`, `Verify your admin password to sign in to ${productName} UI automatically without entering a token. Session valid for 1 hour.`)}
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25"
                        >
                          <KeyRound className="h-3 w-3" />
                          <span>{tr('快捷登录UI', 'Quick UI Login')}</span>
                        </button>
                      )}
                    </div>
                    <div className="mt-0.5">
                      <ExternalUrlLink url={n.api_addr || n.advertise_addr} />
                    </div>
                    {n.cluster_host && (
                      <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400" title={tr('节点之间通信使用的地址（Nomad RPC/Serf、Vault cluster_addr）', 'Address used between nodes (Nomad RPC/Serf, Vault cluster_addr)')}>
                        {tr('集群通信', 'Cluster')}: <span className="font-mono">{n.cluster_host}</span>
                        {n.cluster_host === n.advertise_addr && <span className="ml-1">{tr('（同管理地址）', '(same as management)')}</span>}
                      </div>
                    )}
                  </td>
                  <td className="py-3.5 pr-4 align-top">
                    {isVault ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {!nodeInstalled ? (
                          <Badge>{tr('待部署', 'Pending')}</Badge>
                        ) : (
                          <Badge tone={n.sealed == null ? 'neutral' : n.sealed ? 'red' : 'green'}>
                            {n.sealed == null ? tr('待探测', 'Unknown') : n.sealed ? tr('已密封', 'Sealed') : tr('已解封', 'Unsealed')}
                          </Badge>
                        )}
                        <StatusBadge value={n.service_status} />
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge>{n.role === 'server_client' ? 'Server + Client' : n.role === 'server' ? 'Server' : 'Client'}</Badge>
                          <StatusBadge value={n.service_status} />
                          {isNomad && (n.role === 'client' || n.role === 'server_client') && (
                            <Badge tone={n.client_status === 'ready' ? 'green' : n.client_status === 'down' || n.client_status === 'disconnected' ? 'red' : 'amber'}>
                              {n.client_status === 'ready' ? tr('Client 就绪', 'Client Ready')
                                : n.client_status === 'down' ? tr('Client 失联', 'Client Down')
                                  : n.client_status === 'disconnected' ? tr('Client 断开连接', 'Client Disconnected')
                                    : n.client_status === 'initializing' ? tr('Client 初始化中', 'Client Initializing')
                                      : n.client_status === 'not_registered' ? tr('Client 未注册', 'Client Not Registered')
                                        : tr('Client 状态未知', 'Client Unknown')}
                            </Badge>
                          )}
                          {isConsul && n.serf_status && (
                            <Badge tone={n.serf_status === 'alive' ? 'green' : 'amber'}>Serf: {n.serf_status}</Badge>
                          )}
                        </div>
                        {hasClientBadges && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {cfg.cni && <Badge tone="blue">CNI</Badge>}
                            {cfg.raw_exec && <Badge tone="purple">raw_exec</Badge>}
                            {Array.isArray(cfg.host_volumes) && cfg.host_volumes.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setVolumesNode({ node_id: n.node_id, name: n.name })}
                                title={tr('打开节点 Host Volumes 数据卷抽屉', 'Open node Host Volumes drawer')}
                                className="inline-flex cursor-pointer"
                              >
                                <Badge tone="green">HV×{cfg.host_volumes.length}</Badge>
                              </button>
                            )}
                            {Array.isArray(cfg.host_networks) && cfg.host_networks.length > 0 && (
                              <Badge tone="blue">HN×{cfg.host_networks.length}</Badge>
                            )}
                            {Array.isArray(cfg.overrides) && cfg.overrides.length > 0 && (
                              <span title={tr('该节点覆盖了集群 Client 默认配置中的部分配置组', 'This node overrides some cluster client defaults')}>
                                <Badge tone="amber">{tr(`覆盖 ${cfg.overrides.length} 组`, `${cfg.overrides.length} overrides`)}</Badge>
                              </span>
                            )}
                            {Boolean(cfg.custom_hcl) && (
                              <Badge tone="blue">{tr('自定义 HCL', 'Custom HCL')}</Badge>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                    {!isVault && n.error && <p className="mt-2 max-w-lg break-words text-xs leading-5 text-amber-700 dark:text-amber-300">{n.error}</p>}
                    {!isVault && n.client_status_updated_at && (
                      <p className="mt-1 text-xs text-slate-500">{tr('Client 状态更新时间：', 'Client status updated: ')}{fmtTime(n.client_status_updated_at, locale)}</p>
                    )}
                    {!isVault && n.client_event?.Timestamp && (
                      <p className="mt-1 text-xs text-slate-500">{tr('最近事件时间：', 'Last event: ')}{fmtTime(n.client_event.Timestamp, locale)}</p>
                    )}
                  </td>
                  <td className="py-3.5 pr-4 align-top whitespace-nowrap text-xs sm:text-[13px] text-slate-800 dark:text-slate-200">
                    {n.raft_role === 'leader' || n.raft_role === 'active'
                      ? tr('主节点', 'Leader')
                      : n.raft_role === 'follower' || n.raft_role === 'standby'
                        ? tr('跟随节点', 'Follower')
                        : !n.raft_role || n.raft_role === 'none'
                          ? isVaultAwaitInit
                            ? tr('待初始化', 'Pending Init')
                            : tr('待加入', 'Not Joined')
                          : n.raft_role}
                    {n.is_voter ? (
                      <span className="text-slate-500 dark:text-slate-400">{tr(' · 投票成员', ' · Voter')}</span>
                    ) : null}
                  </td>
                  <td className="py-3.5 pr-4 align-top whitespace-nowrap font-mono text-xs text-slate-600 dark:text-slate-300">{n.installed_version || '-'}</td>
                  <td className="py-3.5 align-top text-right whitespace-nowrap">
                    <div className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
                      <Button size="sm" onClick={() => onOpenLogs(n)}>
                        <Terminal className="h-3 w-3" /> {tr('日志', 'Logs')}
                      </Button>
                      {isNomad && (n.role === 'client' || n.role === 'server_client') && (
                        <Button
                          size="sm"
                          title={tr('查看该节点 Host Volumes 并导入导出数据', 'Inspect and export/import Host Volumes on this node')}
                          onClick={() => setVolumesNode({ node_id: n.node_id, name: n.name })}
                        >
                          <Database className="h-3 w-3" /> {tr('数据卷', 'Volumes')}
                        </Button>
                      )}
                      {onCheckGate && (
                        <Button
                          size="sm"
                          title={tr('检查当前下线或重启该节点是否会导致 Raft 仲裁多数派受损', 'Check if stopping/restarting this node preserves Raft quorum')}
                          loading={busyKey === `gate:${n.node_id}`}
                          disabled={blocked || !initialized}
                          onClick={() => void runBusy(`gate:${n.node_id}`, () => onCheckGate(n))}
                        >
                          {tr('门禁', 'Gate')}
                        </Button>
                      )}
                      {isAdmin && (
                        <>
                          {onConfigureNode && (
                            <Button
                              size="sm"
                              disabled={blocked}
                              onClick={() => onConfigureNode(n)}
                            >
                              <SlidersHorizontal className="h-3 w-3" /> {tr('插件/配置', 'Plugins/Config')}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            loading={busyKey === `restart:${n.node_id}`}
                            disabled={blocked || (!initialized && !nodeInstalled)}
                            onClick={async () => {
                              if (
                                !(await askConfirm(tr(`确认重启节点「${n.name}」的 ${product} 服务吗？`, `Restart ${product} service on node "${n.name}"?`), {
                                  title: tr('重启节点服务', 'Restart Node Service'),
                                  confirmText: tr('确认重启', 'Restart'),
                                }))
                              ) {
                                return;
                              }
                              await runBusy(`restart:${n.node_id}`, () => onRestartNode(n));
                            }}
                          >
                            {tr('重启', 'Restart')}
                          </Button>
                          {(() => {
                            const isLastNode = clusterNodes.length <= 1;
                            const isOnlyNomadServer =
                              !isVault && (n.role === 'server' || n.role === 'server_client') && serverCount <= 1;
                            const mustUninstallInstead = isLastNode || isOnlyNomadServer;
                            if (mustUninstallInstead && onUninstall) {
                              return (
                                <Button
                                  size="sm"
                                  variant="danger-outline"
                                  loading={busyKey === 'uninstall'}
                                  disabled={blocked}
                                  title={
                                    isLastNode
                                      ? tr('这是集群的最后一个节点，点击将卸载并清理整个集群（失联节点可勾选强制卸载）', 'Last node in cluster; clicking will uninstall the entire cluster')
                                      : tr('该节点是集群唯一 Server，点击将卸载并清理整个集群（失联节点可勾选强制卸载）', 'Sole Server in cluster; clicking will uninstall the entire cluster')
                                  }
                                  onClick={() => void runBusy('uninstall', onUninstall)}
                                >
                                  {tr('卸载清理', 'Uninstall')}
                                </Button>
                              );
                            }
                            return (
                              <Button
                                size="sm"
                                variant="danger-outline"
                                loading={busyKey === `remove:${n.node_id}`}
                                disabled={blocked || mustUninstallInstead}
                                title={
                                  isLastNode
                                    ? tr('集群仅剩 1 个节点，如需清理请使用下方卸载集群', 'Only 1 node left; use Uninstall Cluster below')
                                    : isOnlyNomadServer
                                      ? tr('不能移除集群的最后一台 Server', 'Cannot remove the last Server')
                                      : undefined
                                }
                                onClick={() => {
                                  setRemoveTarget(n);
                                  setForceRemove(false);
                                }}
                              >
                                {tr('缩容', 'Remove')}
                              </Button>
                            );
                          })()}
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
