import { RefreshCw } from 'lucide-react';
import { deleteNomadVolume } from '../../api/nomad.ts';
import { Button, Card, EmptyState, TermLabel } from '../../components/UI';
import type { NomadWorkbenchState } from './useNomadWorkbench';

/** CSI volumes and plugins. */
export function WorkbenchStorage({ w }: { w: NomadWorkbenchState }) {
  const { subTab, namespace, volumes, plugins, setErr, toast, askConfirm, loadInfraViews, filteredVolumes, clusterId, isAdmin, tr } = w;
  return (
    <>
          {subTab === 'storage' && (
            <Card
              title={<TermLabel term={tr('CSI 卷与存储插件', 'CSI Volumes & Plugins')} tip={tr('通过 Container Storage Interface (CSI) 对接外部持久化块/文件存储。', 'Integrate external persistent block or file storage via Container Storage Interface (CSI).')} />}
              actions={
                <Button size="sm" onClick={() => void loadInfraViews('storage')}>
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              }
            >
              <div className="space-y-3 text-xs">
                <div className="text-slate-500">
                  {tr('CSI 卷数量：', 'CSI Volumes: ')}<strong className="font-mono text-slate-800 dark:text-slate-200">{filteredVolumes.length}</strong> · {tr('插件数量：', 'Plugins: ')}
                  <strong className="font-mono text-slate-800 dark:text-slate-200">{plugins.length}</strong>
                </div>
                {filteredVolumes.length === 0 ? (
                  <EmptyState title={tr('暂无已注册 CSI 卷', 'No Registered CSI Volumes')} description={tr('如需持久化块存储或分布式文件系统，部署 CSI 插件并注册卷后会在此展示。', 'Deploy a CSI plugin and register volumes to see them here.')} />
                ) : (
                  filteredVolumes.map((v) => {
                    const vid = v.ID || v.id;
                    const vns = v.Namespace || v.namespace || 'default';
                    return (
                      <div
                        key={`${vns}:${vid}`}
                        className="flex items-center justify-between rounded-xl border border-slate-200 p-3 dark:border-slate-800"
                      >
                        <span className="font-mono">
                          {vid} ({v.Name || v.name || vns})
                        </span>
                        {isAdmin && (
                          <Button
                            size="sm"
                            variant="danger-outline"
                            onClick={() =>
                              void askConfirm(tr(`确定要注销 CSI 卷「${vid}」吗？`, `Deregister CSI volume "${vid}"?`), {
                                title: tr('注销 CSI 卷', 'Deregister CSI Volume'),
                                confirmText: tr('确认注销', 'Deregister'),
                                danger: true,
                              })
                                .then((ok) =>
                                  ok
                                    ? deleteNomadVolume(clusterId, vid, vns).then(() => {
                                        toast.success(tr('CSI 卷已注销', 'CSI volume deregistered'));
                                        return loadInfraViews('storage');
                                      })
                                    : undefined,
                                )
                                .catch((ex) => setErr(ex.message))
                            }
                          >
                            {tr('注销', 'Deregister')}
                          </Button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </Card>
          )}
    </>
  );
}
