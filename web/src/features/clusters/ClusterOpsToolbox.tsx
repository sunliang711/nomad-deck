import { ArrowUpCircle, KeyRound, Network, ShieldAlert, SlidersHorizontal, Wrench } from 'lucide-react';
import { Badge, Button, Card } from '../../components/ui';
import type { ClusterOpsState } from './useClusterOps';

/** Upgrade, certificates, maintenance and uninstall actions. */
export function ClusterOpsToolbox({ o }: { o: ClusterOpsState }) {
  const { cluster, status, clusterNodes, isAdmin, upVer, setUpVer, drainClients, setDrainClients, onUpgrade, onRenewCerts, onRotateCA, onRotateGossip, onDoctor, onReconcile, onRevealRootToken, onUninstall, onOpenClusterSettings, busyKey, setCredentialsClusterID, setAddrOpen, showOpsSection, hasClusterConfigTab, showOpsSubPanel, runBusy, clusterVersion, isVault, isNomad, needsDeploy, initialized, healthy, blocked, versionPicker, proxyOption, tr, tasks } = o;
  return (
    <Card
      title={tr('集群运维', 'Cluster Operations')}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {!hasClusterConfigTab && onOpenClusterSettings && (
            <Button size="sm" disabled={blocked} onClick={onOpenClusterSettings}>
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>{tr('集群配置', 'Cluster Config')}</span>
            </Button>
          )}
          <Button size="sm" loading={busyKey === 'doctor'} disabled={blocked || !initialized} onClick={() => void runBusy('doctor', onDoctor)}>
            {tr('集群体检', 'Cluster Doctor')}
          </Button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {!needsDeploy && (
          <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-950/40">
            <div className="space-y-3">
              <div className="flex items-start gap-2.5">
                <div className="rounded-lg bg-indigo-50 p-2 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300 shrink-0">
                  <ArrowUpCircle className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tr('版本升级', 'Version Upgrade')}</h3>
                    {clusterVersion !== '-' && <Badge>{tr(`当前 v${clusterVersion}`, `Current v${clusterVersion}`)}</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{tr('按节点逐一滚动升级服务，降低业务中断风险。', 'Rolling upgrade one node at a time to minimize service disruption.')}</p>
                </div>
              </div>
              {versionPicker(upVer, setUpVer, tr('目标版本', 'Target Version'))}
              <div className="space-y-1.5">
                {proxyOption}
                {isNomad && setDrainClients && (
                  <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <input type="checkbox" checked={drainClients} onChange={(e) => setDrainClients(e.target.checked)} />
                    {tr('升级前疏散 Client，将任务迁移到其他节点', 'Drain Clients before upgrade to migrate workloads')}
                  </label>
                )}
              </div>
            </div>
            <div className="mt-auto border-t border-slate-200/70 pt-3 dark:border-slate-800/80">
              <Button size="sm" loading={busyKey === 'upgrade'} disabled={blocked} onClick={() => void runBusy('upgrade', onUpgrade)}>
                {tr('开始滚动升级', 'Start Rolling Upgrade')}
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="space-y-2.5">
            <div className="flex items-start gap-2.5">
              <div className="rounded-lg bg-emerald-50 p-2 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300 shrink-0">
                <KeyRound className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tr('证书与访问凭据', 'Certificates & Credentials')}</h3>
                <p className="mt-0.5 text-xs leading-5 text-slate-500 dark:text-slate-400">
                  {isVault
                    ? tr('续期节点 TLS 证书或轮换集群根 CA。请在集群健康时执行，并在后台任务中确认结果。', 'Renew node TLS certs or rotate the cluster root CA while the cluster is healthy.')
                    : tr('续期节点证书、轮换 CA / Gossip 密钥或查看管理员凭据。请在集群健康时执行，并在后台任务中确认结果。', 'Renew node certs, rotate CA / Gossip keys, or reveal admin credentials while healthy.')}
                </p>
              </div>
            </div>
          </div>
          <div className="mt-auto flex flex-wrap gap-2 border-t border-slate-200/70 pt-3 dark:border-slate-800/80">
            <Button size="sm" loading={busyKey === 'renew'} disabled={blocked || !initialized} onClick={() => void runBusy('renew', onRenewCerts)}>
              {tr('续期证书', 'Renew Certs')}
            </Button>
            <Button size="sm" disabled={blocked || !initialized} onClick={() => void runBusy('ca', onRotateCA)}>
              {tr('轮换 CA', 'Rotate CA')}
            </Button>
            {!isVault && onRotateGossip && (
              <Button size="sm" disabled={blocked || !initialized} onClick={() => void runBusy('gossip', onRotateGossip)}>
                {tr('轮换 Gossip', 'Rotate Gossip')}
              </Button>
            )}
            {onRevealRootToken && initialized && (
              <Button size="sm" disabled={blocked} onClick={() => void runBusy('root-token', onRevealRootToken)}>
                {isVault ? tr('签发临时 Root Token', 'Issue Temp Root Token') : tr('查看 Root Token', 'Reveal Root Token')}
              </Button>
            )}
            {initialized && (
              <Button size="sm" disabled={blocked} onClick={() => setCredentialsClusterID(cluster.id)}>
                {tr('生成节点应急凭据', 'Generate Node Emergency Credentials')}
              </Button>
            )}
            {isVault && initialized && !onRevealRootToken && (
              <span className="w-full text-[11px] text-slate-500 dark:text-slate-400">
                {tr('如需签发临时 Root Token，请前往「初始化与密钥托管」页签。', 'Go to the "Init & Key Custody" tab to generate a temporary Root Token.')}
              </span>
            )}
          </div>
        </div>

        {initialized && (
          <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-950/40">
            <div className="flex items-start gap-2.5">
              <div className="rounded-lg bg-sky-50 p-2 text-sky-600 dark:bg-sky-500/15 dark:text-sky-300 shrink-0">
                <Network className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tr('集群通信地址', 'Cluster Address')}</h3>
                <p className="mt-0.5 text-xs leading-5 text-slate-500 dark:text-slate-400">
                  {tr('节点之间通信使用的地址，与控制面访问使用的管理地址分开。单节点集群可检测后迁移到本机网卡地址，避免同机流量绕行公网和防火墙。', 'Address used between nodes, separate from the management address the control plane uses. Single-node clusters can be checked and moved to a local NIC address so same-host traffic avoids the public path and firewall.')}
                </p>
                {clusterNodes.length === 1 && clusterNodes[0]?.cluster_host && (
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    {tr('当前', 'Current')}: <span className="font-mono">{clusterNodes[0].cluster_host}</span>
                    {clusterNodes[0].cluster_host === clusterNodes[0].advertise_addr && <span className="ml-1 text-slate-500">{tr('（同管理地址）', '(same as management)')}</span>}
                  </p>
                )}
              </div>
            </div>
            <div className="mt-auto border-t border-slate-200/70 pt-3 dark:border-slate-800/80">
              <Button size="sm" disabled={blocked} onClick={() => setAddrOpen(true)}>
                {tr('检测与迁移', 'Check & Migrate')}
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="flex items-start gap-2.5">
            <div className="rounded-lg bg-amber-50 p-2 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300 shrink-0">
              <Wrench className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tr('异常恢复与维护', 'Recovery & Maintenance')}</h3>
                {(status?.maintenance_mode ?? cluster.maintenance_mode) && <Badge tone="amber">{tr('维护锁开启', 'Maintenance Lock')}</Badge>}
              </div>
              <p className="mt-0.5 text-xs leading-5 text-slate-500 dark:text-slate-400">
                {tr('任务中断或状态不一致时，核对远端实际服务并在确认一致后解除维护屏障。', 'Verify actual remote service state after interrupted tasks and clear the maintenance barrier.')}
              </p>
            </div>
          </div>
          <div className="mt-auto border-t border-slate-200/70 pt-3 dark:border-slate-800/80">
            <Button size="sm" loading={busyKey === 'reconcile'} disabled={blocked} onClick={() => void runBusy('reconcile', onReconcile)}>
              {tr('核对并解锁', 'Reconcile & Unlock')}
            </Button>
          </div>
        </div>

        {onUninstall && (
          <div className="flex flex-col justify-between gap-3 rounded-xl border border-rose-200/80 bg-rose-50/35 p-4 dark:border-rose-900/50 dark:bg-rose-950/20">
            <div className="flex items-start gap-2.5">
              <div className="rounded-lg bg-rose-100/80 p-2 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300 shrink-0">
                <ShieldAlert className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-rose-800 dark:text-rose-200">{tr('危险操作区', 'Danger Zone')}</h3>
                <p className="mt-0.5 text-xs leading-5 text-slate-600 dark:text-slate-400">
                  {tr('卸载服务并清除此集群全部节点的数据，操作前请先备份快照并二次确认管理员密码。', 'Uninstall services and wipe data on all cluster nodes. Back up snapshots and confirm your admin password first.')}
                </p>
              </div>
            </div>
            <div className="mt-auto border-t border-rose-200/70 pt-3 dark:border-rose-900/50">
              <Button size="sm" variant="danger-outline" loading={busyKey === 'uninstall'} disabled={blocked} onClick={() => void runBusy('uninstall', onUninstall)}>
                {tr('卸载集群', 'Uninstall Cluster')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
