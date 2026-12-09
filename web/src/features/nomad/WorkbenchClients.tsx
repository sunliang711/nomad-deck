import { RefreshCw } from 'lucide-react';
import { setClientDrain, setClientEligibility } from '../../api/nomad.ts';
import { Button, Card, EmptyState, StatusBadge, TermLabel } from '../../components/ui';
import type { NomadWorkbenchState } from './useNomadWorkbench';

/** Client nodes with eligibility and drain actions. */
export function WorkbenchClients({ w }: { w: NomadWorkbenchState }) {
  const { subTab, clients, setClientDetailId, setErr, toast, askConfirm, loadInfraViews, clusterId, isAdmin, tr } = w;
  return (
    <>
          {subTab === 'clients' && (
            <Card
              title={<TermLabel term={tr('Nomad Client 节点', 'Nomad Client Nodes')} tip={tr('工作负载执行节点；Drain 操作会平滑驱逐节点上的运行实例并阻止新调度。', 'Workload execution nodes; Drain gracefully migrates running allocations off the node and prevents new placements.')} />}
              actions={
                <Button size="sm" onClick={() => void loadInfraViews('clients')}>
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              }
            >
              {clients.length === 0 ? (
                <EmptyState title={tr('暂无 Client 节点', 'No Client Nodes')} description={tr('当节点以 Client 或 Server + Client 模式加入集群后将在此显示。', 'Nodes joined in client or server_client mode will appear here.')} />
              ) : (
                <div className="space-y-2.5 text-xs">
                  {clients.map((c) => (
                    <div
                      key={c.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3.5 dark:border-slate-800"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            className="font-semibold text-sm text-indigo-700 hover:underline dark:text-indigo-300"
                            title={tr('查看节点详情（Meta、驱动、资源）', 'View node details (meta, drivers, resources)')}
                            onClick={() => setClientDetailId(c.id)}
                          >
                            {c.name}
                          </button>
                          <span className="font-mono text-slate-500">({(c.id || '').slice(0, 8)})</span>
                        </div>
                        <div className="text-slate-500 dark:text-slate-400 mt-1 flex flex-wrap gap-2">
                          <span>{tr('调度：', 'Eligibility: ')}{c.scheduling_eligibility === 'eligible' ? tr('允许调度', 'Eligible') : tr('不可调度', 'Ineligible')}</span>
                          <span>·</span>
                          <span>Drain: {c.drain ? tr('排空中', 'Draining') : tr('否', 'No')}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <StatusBadge value={c.status} />
                        {isAdmin && (
                          <>
                            <Button
                              size="sm"
                              onClick={() =>
                                void setClientEligibility(clusterId, c.id, c.scheduling_eligibility !== 'eligible')
                                  .then(() => {
                                    toast.success(c.scheduling_eligibility === 'eligible' ? tr('已设为不可调度', 'Set to Ineligible') : tr('已恢复可调度', 'Set to Eligible'));
                                    return loadInfraViews('clients');
                                  })
                                  .catch((ex) => setErr(ex.message))
                              }
                            >
                              {c.scheduling_eligibility === 'eligible' ? tr('设为不可调度', 'Mark Ineligible') : tr('恢复可调度', 'Mark Eligible')}
                            </Button>
                            <Button
                              size="sm"
                              variant="danger-outline"
                              onClick={() =>
                                void askConfirm(
                                  c.drain
                                    ? tr(`确定要取消节点 ${c.name} 的 Drain 状态吗？`, `Cancel Drain on node ${c.name}?`)
                                    : tr(`确定要对节点 ${c.name} 执行 Drain 吗？将驱逐其上运行实例。`, `Drain node ${c.name}? Running allocations will be evicted.`),
                                  {
                                    title: c.drain ? tr('取消节点 Drain', 'Cancel Node Drain') : tr('启用节点 Drain', 'Enable Node Drain'),
                                    confirmText: c.drain ? tr('确认取消', 'Cancel Drain') : tr('确认 Drain', 'Drain'),
                                    danger: !c.drain,
                                  },
                                )
                                  .then((ok) =>
                                    ok
                                      ? setClientDrain(clusterId, c.id, Boolean(c.drain)).then(() => {
                                          toast.success(c.drain ? tr('已取消 Drain', 'Drain cancelled') : tr('已开启 Drain', 'Drain enabled'));
                                          return loadInfraViews('clients');
                                        })
                                      : undefined,
                                  )
                                  .catch((ex) => setErr(ex.message))
                              }
                            >
                              {c.drain ? tr('取消 Drain', 'Cancel Drain') : 'Drain'}
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}
    </>
  );
}
