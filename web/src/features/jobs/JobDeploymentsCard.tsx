import { deploymentDescription, deploymentNeedsPromotion } from '../../lib/deployment';
import { deploymentAction } from '../../api/nomad.ts';
import { Button, Card, StatusBadge, TermLabel } from '../../components/UI';
import type { JobRuntimeState } from './useJobRuntime';

/** Active deployments with promote, pause, resume and fail actions. */
export function JobDeploymentsCard({ r }: { r: JobRuntimeState }) {
  const { jobDeps, setErr, toast, askConfirm, loadJobRuntime, isAdmin, tr, clusterId } = r;
  return (
    <>
              {jobDeps.length > 0 && (
                <Card
                  title={
                    <TermLabel
                      term={`Deployments (${jobDeps.length})`}
                      tip={tr('滚动发布与金丝雀升级控制器，支持 Promote（放行全量）、Pause、Resume 与 Fail 回滚。', 'Rolling/canary deployment controller supporting Promote, Pause, Resume, and Fail rollback.')}
                    />
                  }
                  bodyClassName="p-4"
                >
                  <div className="space-y-2 text-xs">
                    {jobDeps.slice(0, 5).map((d) => (
                      <div
                        key={d.ID}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/50 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/30"
                      >
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">{d.ID.slice(0, 8)}</span>
                          <StatusBadge value={d.Status} />
                          <span className="text-slate-600 dark:text-slate-300">{deploymentDescription(d.StatusDescription, tr) || '-'}</span>
                        </div>
                        {isAdmin && (d.Status === 'running' || d.Status === 'paused') && (
                          <div className="flex flex-wrap gap-1.5">
                            {d.Status === 'running' && deploymentNeedsPromotion(d) && (
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() =>
                                void deploymentAction(clusterId, d.ID, 'promote')
                                  .then(() => {
                                    toast.success(tr('已放行 Deployment (Promote)', 'Deployment promoted'));
                                    return loadJobRuntime(true);
                                  })
                                  .catch((ex) => setErr(ex.message))
                              }
                            >
                              Promote
                            </Button>
                            )}
                            {d.Status === 'running' && (
                            <Button
                              size="sm"
                              onClick={() =>
                                void deploymentAction(clusterId, d.ID, 'pause')
                                  .then(() => {
                                    toast.success(tr('已暂停 Deployment', 'Deployment paused'));
                                    return loadJobRuntime(true);
                                  })
                                  .catch((ex) => setErr(ex.message))
                              }
                            >
                              Pause
                            </Button>
                            )}
                            {d.Status === 'paused' && (
                            <Button
                              size="sm"
                              onClick={() =>
                                void deploymentAction(clusterId, d.ID, 'resume')
                                  .then(() => {
                                    toast.success(tr('已恢复 Deployment', 'Deployment resumed'));
                                    return loadJobRuntime(true);
                                  })
                                  .catch((ex) => setErr(ex.message))
                              }
                            >
                              Resume
                            </Button>
                            )}
                            <Button
                              size="sm"
                              variant="danger-outline"
                              onClick={() =>
                                void askConfirm(tr(`确定要将 Deployment ${d.ID.slice(0, 8)} 标记为失败并触发回滚吗？`, `Mark Deployment ${d.ID.slice(0, 8)} as failed and trigger rollback?`), {
                                  title: tr('回滚 Deployment', 'Rollback Deployment'),
                                  confirmText: tr('确认 Fail', 'Fail Deployment'),
                                  danger: true,
                                })
                                  .then((ok) =>
                                    ok
                                      ? deploymentAction(clusterId, d.ID, 'fail').then(() => {
                                          toast.success(tr('已触发 Deployment Fail', 'Deployment marked as failed'));
                                          return loadJobRuntime(true);
                                        })
                                      : undefined,
                                  )
                                  .catch((ex) => setErr(ex.message))
                              }
                            >
                              Fail
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </Card>
              )}
    </>
  );
}
