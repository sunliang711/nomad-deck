import { ArrowUpRight, RefreshCw } from 'lucide-react';
import { Button, Card, EmptyState, StatusBadge } from '../../components/ui';
import type { NomadWorkbenchState } from './useNomadWorkbench';

/** Recent evaluations. */
export function WorkbenchEvaluations({ w }: { w: NomadWorkbenchState }) {
  const { subTab, evaluations, loadInfraViews, openJobRuntime, filteredEvaluations, tr } = w;
  return (
    <>
          {subTab === 'evaluations' && (
            <Card
              title={tr('全局 Evaluations', 'Global Evaluations')}
              description={tr('点击 Job 名称将跳转至「Nomad Job 中心」查看对应任务的完整运行态与日志', 'Click a Job name to open its full runtime status and logs in Job Center')}
              actions={
                <Button size="sm" onClick={() => void loadInfraViews('evaluations')}>
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              }
            >
              {filteredEvaluations.length === 0 ? (
                <EmptyState title={tr('暂无调度评估记录', 'No Evaluations')} description={tr('提交或变更 Job 时，Nomad 产生的调度计算记录会展示在这里。', 'Scheduler evaluation records appear here when jobs are submitted or updated.')} />
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                          <th className="py-2 pr-3">Eval ID</th>
                          <th className="py-2 pr-3">Job</th>
                          <th className="py-2 pr-3">{tr('触发原因', 'Triggered By')}</th>
                          <th className="py-2 pr-3">{tr('状态', 'Status')}</th>
                          <th className="py-2">{tr('说明', 'Description')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {filteredEvaluations.slice(0, 30).map((ev: any) => (
                          <tr key={ev.ID}>
                            <td className="py-2 pr-3 font-mono">{(ev.ID || '').slice(0, 8)}</td>
                            <td className="py-2 pr-3 font-mono font-medium">
                              {ev.JobID ? (
                                <button
                                  type="button"
                                  onClick={() => openJobRuntime(ev.JobID, ev.Namespace)}
                                  className="inline-flex items-center gap-1 text-left text-indigo-600 hover:underline dark:text-indigo-400"
                                >
                                  <span>{ev.JobID}</span>
                                  <ArrowUpRight className="h-3 w-3" />
                                </button>
                              ) : (
                                '-'
                              )}
                            </td>
                            <td className="py-2 pr-3">{ev.TriggeredBy || '-'}</td>
                            <td className="py-2 pr-3">
                              <StatusBadge value={ev.Status} />
                            </td>
                            <td className="py-2 text-slate-500">{ev.StatusDescription || (ev.BlockedEval ? tr('等待资源或约束', 'Waiting on resources or constraints') : '-')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <details className="rounded-lg border border-slate-200/80 dark:border-slate-800 p-2.5">
                    <summary className="cursor-pointer text-slate-500 hover:text-indigo-600">{tr('查看原始 JSON 数据', 'View Raw JSON')}</summary>
                    <pre className="mt-2 max-h-64 overflow-auto rounded bg-slate-950 p-3 font-mono text-xs text-slate-100">
                      {JSON.stringify(filteredEvaluations, null, 2)}
                    </pre>
                  </details>
                </div>
              )}
            </Card>
          )}
    </>
  );
}
