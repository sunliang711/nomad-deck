import { Download, KeyRound, Server, ShieldCheck } from 'lucide-react';
import { fmtTime } from '../../lib/api';
import { Card, ExternalUrlLink, StatusBadge, TermLabel } from '../../components/ui';
import type { ClusterOpsState } from './useClusterOps';

/** Connection details and quorum health of a deployed cluster. */
export function ClusterInfoGrid({ o }: { o: ClusterOpsState }) {
  const { cluster, status, clusterNodes, isAdmin, onOpenWebUI, setShowCACert, isVault, isConsul, serverCount, clientCount, initState, initialized, healthy, isVaultAwaitInit, productName, isSingleMode, locale, tr } = o;
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <Card title={tr('连接与运行信息', 'Connection & Runtime')}>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-5 gap-y-3 text-sm">
          <dt className="text-slate-500">{tr('初始化状态', 'Init State')}</dt>
          <dd>
            <StatusBadge value={initState} label={isVaultAwaitInit ? tr('待初始化托管', 'Pending Init') : undefined} />
          </dd>
          <dt className="text-slate-500">{isVault ? tr('Active 主节点', 'Active Node') : tr('Leader 主节点', 'Leader Node')}</dt>
          <dd className="font-mono text-xs break-all">{status?.active_node || status?.leader || (isVaultAwaitInit ? tr('初始化后自动选主', 'Elected after init') : tr('等待集群就绪', 'Waiting for cluster'))}</dd>
          <dt className="text-slate-500">{tr('CA 证书到期', 'CA Expires')}</dt>
          <dd className="text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span>{fmtTime(cluster.ca_expires_at, locale)}</span>
              {cluster.tls_enabled && cluster.ca_cert_pem && (
                <button
                  type="button"
                  onClick={() => setShowCACert(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 hover:border-indigo-300 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-indigo-500/50 dark:hover:text-indigo-300"
                >
                  <ShieldCheck className="h-3 w-3" />
                  <span>{tr('查看 / 下载 CA', 'View / Download CA')}</span>
                </button>
              )}
            </div>
          </dd>
          <dt className="text-slate-500">{tr('统一入口', 'Public Endpoint')}</dt>
          <dd className="min-w-0 break-all">
            {cluster.public_api_url ? (
              <div className="flex flex-wrap items-center gap-2">
                <ExternalUrlLink url={cluster.public_api_url} />
                {(isVault || !cluster?.settings?.ui?.disabled) && isAdmin && initialized && onOpenWebUI && /^https?:\/\//i.test(cluster.public_api_url) && (
                  <button
                    type="button"
                    onClick={() => onOpenWebUI(cluster.public_api_url, tr('统一入口', 'Public Endpoint'))}
                    title={tr(`验证管理员密码后自动登录 ${productName} UI，无需手动输入 Token，会话有效期为 1 小时`, `Verify your admin password to sign in to ${productName} UI automatically without entering a token. Session valid for 1 hour.`)}
                    className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25"
                  >
                    <KeyRound className="h-3 w-3" />
                    <span>{tr('快捷登录UI', 'Quick UI Login')}</span>
                  </button>
                )}
              </div>
            ) : (
              <span className="text-xs text-slate-500">{tr('未配置，直接使用下方节点地址', 'Not configured; use node addresses below')}</span>
            )}
          </dd>
          {(status?.maintenance_reason || cluster.maintenance_reason) && (
            <>
              <dt className="text-amber-600">{tr('维护原因', 'Maintenance Reason')}</dt>
              <dd className="break-words text-amber-700 dark:text-amber-300">{status?.maintenance_reason || cluster.maintenance_reason}</dd>
            </>
          )}
        </dl>
      </Card>

      <Card
        title={
          <TermLabel
            term={isSingleMode ? tr('单机运行健康', 'Single-Node Health') : tr('Raft 仲裁健康', 'Raft Quorum Health')}
            tip={
              isSingleMode
                ? tr('单机体验模式共 1 个节点，用于学习与功能测试；如需容忍单节点宕机，请使用 3 台及以上主机组建高可用集群。', 'Single-node mode has 1 node for testing. Use 3+ hosts for HA fault tolerance.')
                : tr('超过半数投票节点在线，集群才能正常选主和写入。3 个投票节点可容忍 1 台故障。', 'A majority of voting peers must be online to elect a leader and commit writes. 3 voters tolerate 1 failure.')
            }
          />
        }
      >
        <div className="grid grid-cols-3 gap-3 text-center">
          <div>
            <div className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {initialized ? status?.healthy_voters ?? (isSingleMode && healthy ? 1 : '—') : '—'}
              <span className="text-sm font-normal text-slate-400">
                {' '}
                / {initialized ? status?.voters ?? (isSingleMode ? 1 : '—') : '—'}
              </span>
            </div>
            <div className="mt-2 text-xs text-slate-500">{isSingleMode ? tr('在线节点', 'Online Nodes') : tr('健康投票节点', 'Healthy Voters')}</div>
          </div>
          <div>
            <div className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {initialized ? (isSingleMode ? tr('0 (单机)', '0 (Single)') : status?.failure_tolerance ?? '—') : '—'}
            </div>
            <div className="mt-2 text-xs text-slate-500">{tr('可容忍故障', 'Fault Tolerance')}</div>
          </div>
          <div>
            <div className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {!initialized
                ? '—'
                : isVault
                  ? status
                    ? clusterNodes.filter((n) => n.sealed === false && n.service_status === 'active').length
                    : '—'
                  : isConsul
                    ? clusterNodes.filter((n) => n.role === 'client' && n.service_status === 'active').length
                    : status?.ready_clients ?? '—'}
            </div>
            <div className="mt-2 text-xs text-slate-500">
              {isVault ? tr('已解封节点', 'Unsealed Nodes') : isConsul ? tr('活跃 Client', 'Active Clients') : tr('就绪 Client', 'Ready Clients')}
            </div>
          </div>
        </div>
        {!isVault && status && (
          <p className="mt-4 text-xs text-slate-500">
            {tr(`节点角色：${serverCount} 个 Server · ${clientCount} 个 Client`, `Roles: ${serverCount} Server(s) · ${clientCount} Client(s)`)}
          </p>
        )}
        {isSingleMode && initialized && healthy && (
          <p className="mt-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
            {tr('单机体验模式运行正常，不支持节点宕机容灾；生产环境建议使用 3 台主机。', 'Single-node mode is healthy (no HA failover). Use 3+ hosts for production.')}
          </p>
        )}
        {status?.raft_error && !status?.health_reasons?.length && (
          <p className="mt-4 break-words text-xs text-amber-700 dark:text-amber-300">{tr('仲裁信息暂不可用：', 'Quorum info unavailable: ')}{status.raft_error}</p>
        )}
        {!isSingleMode && initialized && status?.failure_tolerance === 0 && (
          <p className="mt-4 rounded-lg bg-amber-50 p-3 text-xs leading-5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
            {tr('当前高可用集群没有故障余量，请先恢复异常节点，再进行重启或缩容。', 'Zero fault tolerance remaining. Recover unhealthy nodes before restarting or removing members.')}
          </p>
        )}
      </Card>
    </div>
  );
}
