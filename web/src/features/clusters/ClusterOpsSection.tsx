import { AlertTriangle, ArrowRight, Loader2 } from 'lucide-react';
import { formatActionLabel } from '../../lib/actionLabels';
import { NodeCredentialsModal } from '../../components/NodeCredentialsModal';
import { NodeHostVolumesDrawer } from '../../components/NodeHostVolumesDrawer';
import { ClusterAddrModal } from '../../components/ClusterAddrModal';
import { Button, SectionTabs } from '../../components/UI';
import { useClusterOps, type ClusterOpsSectionProps } from './useClusterOps';
import { CACertModal } from './CACertModal';
import { ClusterIdentityCard } from './ClusterIdentityCard';
import { ClusterInfoGrid } from './ClusterInfoGrid';
import { ClusterMembersCard } from './ClusterMembersCard';
import { ClusterOpsToolbox } from './ClusterOpsToolbox';
import { ClusterSetupSteps } from './ClusterSetupSteps';
import { RemoveNodeModal } from './RemoveNodeModal';
import { RenameClusterModal } from './RenameClusterModal';

/** Cluster status and operations section shared by the Nomad and Vault pages. */
export function ClusterOpsSection(props: ClusterOpsSectionProps) {
  const o = useClusterOps(props);
  const { product, cluster, status, isAdmin, onError, section, opsSubTab, onOpsSubTabChange, clusterSettingsPanel, clusterProxyPanel, onRenamed, credentialsClusterID, setCredentialsClusterID, volumesNode, setVolumesNode, addrOpen, setAddrOpen, showStatusSection, showOpsSection, hasClusterConfigTab, hasClusterProxyTab, hasOpsSubTabs, showOpsConfigView, showOpsProxyView, showOpsSubPanel, activeTask, lastFailed, isVault, isNotDeployed, locale, tr, openTask } = o;

  return (
    <div className="space-y-5">
      {/* 顶部集群身份与进度卡片 */}
      <ClusterIdentityCard o={o} />

      {/* 后台执行状态条 */}
      {activeTask && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50 p-4 dark:border-indigo-500/30 dark:bg-indigo-500/10"
        >
          <span className="flex items-center gap-2 text-sm text-indigo-800 dark:text-indigo-200">
            <Loader2 className="h-4 w-4 animate-spin" />
            {tr('集群操作正在后台执行，完成后会自动刷新状态。', 'Cluster operation running in the background; status refreshes automatically upon completion.')}
          </span>
          <Button size="sm" onClick={() => openTask(activeTask.id)}>
            {tr('查看任务进度', 'View Progress')} <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {lastFailed && (
        <div
          role="alert"
          className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200"
        >
          <div className="min-w-0 space-y-1">
            <div className="font-semibold">
              {tr(`上次操作「${formatActionLabel(lastFailed.action, locale)}」未成功`, `Last operation "${formatActionLabel(lastFailed.action, locale)}" did not succeed`)}
            </div>
            {lastFailed.error_message && <div className="break-words text-xs">{lastFailed.error_message}</div>}
          </div>
          <Button size="sm" onClick={() => openTask(lastFailed.id)}>
            {tr('查看任务日志', 'View Task Log')} <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {section === 'ops' && isAdmin && hasOpsSubTabs && (
        <SectionTabs
          variant="underline"
          tabs={[
            { id: 'actions', label: tr('运维操作', 'Operations') },
            ...(hasClusterConfigTab ? [{ id: 'config', label: tr('集群配置', 'Cluster Config') }] : []),
            ...(hasClusterProxyTab ? [{ id: 'proxy', label: tr('集群代理', 'Cluster Proxy') }] : []),
          ]}
          active={opsSubTab}
          onChange={(id) => onOpsSubTabChange?.(id as 'actions' | 'config' | 'proxy')}
        />
      )}

      {showOpsConfigView && isAdmin && clusterSettingsPanel}
      {showOpsProxyView && isAdmin && clusterProxyPanel}

      <ClusterSetupSteps o={o} />

      {/* 已部署后才展示连接信息、仲裁健康、节点成员表与运维工具箱 */}
      {!isNotDeployed && (
        <>
          {showStatusSection && (
            <>
          {!isVault && status?.health_reasons?.length > 0 && (
            <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {tr('异常原因', 'Health Issues')}
              </div>
              <ul className="mt-2 list-disc space-y-1 break-words pl-5 text-sm leading-6">
                {status.health_reasons.map((reason: string, index: number) => <li key={index}>{reason}</li>)}
              </ul>
              <p className="mt-2 text-xs opacity-80">{tr('可在下方异常节点的「日志」中查看连接目标和详细错误。', 'Open Logs on the affected node below to inspect connection targets and detailed errors.')}</p>
            </div>
          )}
          <ClusterInfoGrid o={o} />

          <ClusterMembersCard o={o} />
            </>
          )}

          {showOpsSection && !showOpsSubPanel && isAdmin && <ClusterOpsToolbox o={o} />}
        </>
      )}

      <RemoveNodeModal o={o} />

      {isAdmin && credentialsClusterID === cluster.id && (
        <NodeCredentialsModal cluster={cluster} product={product} onClose={() => setCredentialsClusterID('')} />
      )}

      {isAdmin && (
        <ClusterAddrModal
          open={addrOpen}
          product={product}
          clusterId={cluster.id}
          clusterName={cluster?.name || ''}
          onClose={() => setAddrOpen(false)}
          onError={onError}
        />
      )}

      {isAdmin && onRenamed && <RenameClusterModal o={o} />}

      <CACertModal o={o} />
      {!isVault && cluster?.id && volumesNode && (
        <NodeHostVolumesDrawer
          open={Boolean(volumesNode)}
          clusterId={cluster.id}
          nodeId={volumesNode.node_id}
          nodeName={volumesNode.name}
          isAdmin={isAdmin}
          onClose={() => setVolumesNode(null)}
        />
      )}
    </div>
  );
}
