import { Copy, Terminal } from 'lucide-react';
import { fmtTime } from '../../lib/api';
import { copyText } from '../../lib/clipboard';
import { Badge, Button, Card, StatusBadge, TermLabel, statusLabelOf } from '../../components/UI';
import { extractAllocPorts } from '../../lib/allocResourceChart';
import type { JobRuntimeState } from './useJobRuntime';

/** Allocation table of the job. */
export function JobAllocationsCard({ r }: { r: JobRuntimeState }) {
  const { selectedJob, jobAllocs, jobEvals, terminal, setTerminal, toast, inspectAlloc, isAdmin, locale, tr } = r;
  return (
    <Card
      title={
        <TermLabel
          term={tr(`实例副本 · Allocations (${jobAllocs.length})`, `Allocations (${jobAllocs.length})`)}
          tip={tr('Task Group 在具体 Client 节点上运行的容器/进程实例，可直接查看实时日志、CPU/内存监控、文件与进入交互终端。', 'Task Group instances running on Client nodes; inspect live logs, CPU/memory metrics, files, and interactive terminal.')}
        />
      }
    >
      <div className="space-y-3 text-xs">
        {selectedJob.status === 'pending' && jobAllocs.length === 0 && (() => {
          const latestEval = jobEvals.find(
            (ev) => ev.BlockedEval || ev.StatusDescription || (ev.FailedTGAllocs && Object.keys(ev.FailedTGAllocs).length > 0),
          );
          if (!latestEval) return null;
          const reasons: string[] = [];
          if (latestEval.FailedTGAllocs && typeof latestEval.FailedTGAllocs === 'object') {
            for (const [grp, m] of Object.entries<any>(latestEval.FailedTGAllocs)) {
              if (m?.NodesEvaluated === 0) reasons.push(tr(`任务组 ${grp} 没有匹配且在线的 Client 节点`, `Task group ${grp} has no eligible online Client nodes`));
              if (m?.ConstraintFiltered && typeof m.ConstraintFiltered === 'object') {
                for (const [k, cnt] of Object.entries<any>(m.ConstraintFiltered)) {
                  reasons.push(tr(`任务组 ${grp}：${k}（${cnt} 个节点不满足）`, `Task group ${grp}: ${k} (${cnt} nodes filtered)`));
                }
              }
              if (m?.DimensionExhausted && typeof m.DimensionExhausted === 'object') {
                for (const [k, cnt] of Object.entries<any>(m.DimensionExhausted)) {
                  reasons.push(tr(`任务组 ${grp} 资源不足：${k}（${cnt} 个节点）`, `Task group ${grp} exhausted ${k} (${cnt} nodes)`));
                }
              }
            }
          }
          if (reasons.length === 0 && latestEval.StatusDescription) {
            reasons.push(String(latestEval.StatusDescription));
          }
          if (reasons.length === 0) return null;
          return (
            <div
              role="alert"
              className="rounded-xl border border-amber-300 bg-amber-50/90 p-3 text-xs text-amber-950 space-y-1 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-100"
            >
              <div className="font-semibold">
                {tr(`调度阻塞原因（Evaluation ${String(latestEval.ID || '').slice(0, 8)}）：`, `Scheduling Blocked (Evaluation ${String(latestEval.ID || '').slice(0, 8)}):`)}
              </div>
              {reasons.map((r, i) => (
                <p key={i} className="leading-5">
                  • {r}
                </p>
              ))}
            </div>
          );
        })()}

        {jobAllocs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-slate-400 dark:border-slate-800">
            {tr('暂无 Allocation 实例', 'No Allocations yet')}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50/70 text-slate-500 dark:bg-slate-950/40 dark:text-slate-400">
                <tr className="border-b border-slate-200/80 dark:border-slate-800">
                  <th className="px-3 py-2.5 font-medium">Allocation ID</th>
                  <th className="px-3 py-2.5 font-medium">Task Group</th>
                  <th className="px-3 py-2.5 font-medium">{tr('运行节点', 'Node')}</th>
                  <th className="px-3 py-2.5 font-medium">{tr('端口 (Ports)', 'Ports')}</th>
                  <th className="px-3 py-2.5 font-medium">{tr('状态 / Tasks', 'Status / Tasks')}</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium">{tr('创建时间', 'Created At')}</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium">{tr('修改时间', 'Modified At')}</th>
                  <th className="px-3 py-2.5 text-right font-medium">{tr('操作', 'Actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {jobAllocs.map((a) => {
                  const taskEntries = Object.entries<any>(a.TaskStates || {});
                  const runningTask = taskEntries.find(([, st]) => st?.State === 'running')?.[0];
                  const ports = extractAllocPorts(a);
                  return (
                    <tr key={a.ID} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                        <button
                          type="button"
                          onClick={() => void inspectAlloc(a, 'logs')}
                          className="hover:text-indigo-600 hover:underline dark:hover:text-indigo-400"
                        >
                          {a.ID.slice(0, 8)}
                        </button>
                      </td>
                      <td className="px-3 py-2.5 text-slate-700 dark:text-slate-300">{a.TaskGroup || '-'}</td>
                      <td className="px-3 py-2.5 font-mono text-slate-600 dark:text-slate-300">{a.NodeName || '-'}</td>
                      <td className="px-3 py-2.5">
                        {ports.length === 0 ? (
                          <span className="text-slate-400">-</span>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1">
                            {ports.slice(0, 2).map((p) => (
                              <button
                                key={`${p.label}:${p.hostAddress}`}
                                type="button"
                                title={tr(`点击复制 ${p.hostAddress}`, `Click to copy ${p.hostAddress}`)}
                                onClick={() =>
                                  void copyText(p.hostAddress)
                                    .then(() => toast.success(tr(`已复制 ${p.hostAddress}`, `Copied ${p.hostAddress}`)))
                                    .catch((ex) => toast.error(ex?.message || tr('复制失败', 'Copy failed')))
                                }
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200/80 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50/60 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-300"
                              >
                                <span className="font-semibold">{p.label}</span>
                                <span className="text-slate-400">·</span>
                                <span>{p.hostAddress}</span>
                                {p.mappedPort && p.mappedPort !== p.hostPort && (
                                  <span className="text-slate-400">→{p.mappedPort}</span>
                                )}
                              </button>
                            ))}
                            {ports.length > 2 && (
                              <button
                                type="button"
                                onClick={() => void inspectAlloc(a, 'events')}
                                className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                              >
                                +{ports.length - 2}
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge value={a.ClientStatus} />
                          {taskEntries.map(([tName, st]) => (
                            <Badge key={tName} tone={st?.State === 'running' ? 'green' : st?.Failed ? 'red' : 'neutral'}>
                              {tName}: {st?.State ? statusLabelOf(st.State, locale) : '-'}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      {[a.CreateTime, a.ModifyTime].map((value, index) => {
                        // Nomad 返回纳秒时间戳，转换为毫秒后按本地时间展示。
                        const timestamp = Number(value);
                        const date = new Date(timestamp / 1_000_000);
                        const time = timestamp > 0 && !Number.isNaN(date.getTime()) ? fmtTime(date.toISOString(), locale) : '-';
                        return (
                          <td key={index} className="whitespace-nowrap px-3 py-2.5 text-slate-600 dark:text-slate-300">{time}</td>
                        );
                      })}
                      <td className="px-3 py-2.5 text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <Button size="sm" onClick={() => void inspectAlloc(a, 'logs')}>
                            {tr('日志与详情', 'Logs & Inspect')}
                          </Button>
                          {isAdmin && runningTask && (
                            <Button
                              size="sm"
                              onClick={() => setTerminal({ allocId: a.ID, task: runningTask })}
                            >
                              <Terminal className="h-3.5 w-3.5" />
                              <span>{tr('终端', 'Exec')}</span>
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}
