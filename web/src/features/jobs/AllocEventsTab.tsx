import { Copy, ExternalLink } from 'lucide-react';
import { copyText } from '../../lib/clipboard';
import { StatusBadge } from '../../components/UI';
import { ResourceUtilizationPanel } from '../../components/ResourceUtilizationPanel';
import { extractAllocPorts } from '../../lib/allocResourceChart';
import type { JobRuntimeState } from './useJobRuntime';

/** Task events and resource usage of the selected allocation. */
export function AllocEventsTab({ r }: { r: JobRuntimeState }) {
  const { selectedAlloc, allocStats, allocCapacity, cpuHist, memHist, statsNowTs, allocTab, toast, tr } = r;
  return (
    <>
                {allocTab === 'events' && (
                  <div className="space-y-4">
                    {(() => {
                      const selectedPorts = extractAllocPorts(selectedAlloc);
                      return (
                        <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
                          <div className="border-b border-slate-200 bg-slate-50/80 px-3.5 py-2.5 font-semibold text-slate-800 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-100">
                            Ports ({selectedPorts.length})
                          </div>
                          {selectedPorts.length === 0 ? (
                            <div className="px-3.5 py-3 text-slate-400 dark:text-slate-500">
                              {tr('该 Allocation 未分配端口。', 'No ports allocated for this Allocation.')}
                            </div>
                          ) : (
                            <div className="overflow-x-auto">
                              <table className="w-full text-left text-xs">
                                <thead className="border-b border-slate-200/80 bg-slate-50/40 text-slate-500 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-400">
                                  <tr>
                                    <th className="px-3.5 py-2 font-medium">Name</th>
                                    <th className="px-3.5 py-2 font-medium">Host Address</th>
                                    <th className="px-3.5 py-2 font-medium">Mapped Port</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                  {selectedPorts.map((p) => (
                                    <tr key={`${p.label}:${p.hostAddress}`} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                                      <td className="px-3.5 py-2 font-mono font-medium text-slate-800 dark:text-slate-100">{p.label}</td>
                                      <td className="px-3.5 py-2 font-mono">
                                        <div className="inline-flex items-center gap-2">
                                          {p.hostIP && p.hostIP !== '0.0.0.0' ? (
                                            <a
                                              href={`http://${p.hostAddress}`}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="inline-flex items-center gap-1 text-indigo-600 hover:underline dark:text-indigo-400"
                                            >
                                              <span>{p.hostAddress}</span>
                                              <ExternalLink className="h-3 w-3 shrink-0" />
                                            </a>
                                          ) : (
                                            <span className="text-slate-700 dark:text-slate-200">{p.hostAddress}</span>
                                          )}
                                          <button
                                            type="button"
                                            title={tr('复制 Host Address', 'Copy Host Address')}
                                            aria-label={tr(`复制 ${p.hostAddress}`, `Copy ${p.hostAddress}`)}
                                            onClick={() =>
                                              void copyText(p.hostAddress)
                                                .then(() => toast.success(tr(`已复制 ${p.hostAddress}`, `Copied ${p.hostAddress}`)))
                                                .catch((ex) => toast.error(ex?.message || tr('复制失败', 'Copy failed')))
                                            }
                                            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                                          >
                                            <Copy className="h-3 w-3" />
                                          </button>
                                        </div>
                                      </td>
                                      <td className="px-3.5 py-2 font-mono text-slate-700 dark:text-slate-200">
                                        {p.mappedPort ?? '-'}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    <ResourceUtilizationPanel
                      cpuSamples={cpuHist}
                      memSamples={memHist}
                      capacity={allocCapacity}
                      nowTs={statsNowTs}
                      hasStats={Boolean(allocStats)}
                    />
                    <div className="space-y-2">
                      <div className="font-semibold text-slate-800 dark:text-slate-100">{tr('Task 生命周期事件', 'Task Lifecycle Events')}</div>
                      {Object.entries<any>(selectedAlloc.TaskStates || {}).map(([task, state]) => (
                        <div key={task} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                          <div className="flex items-center gap-2 font-mono font-semibold text-slate-900 dark:text-slate-100">
                            <span>{task}</span>
                            <StatusBadge value={state.State} />
                          </div>
                          {(state.Events || [])
                            .slice(-10)
                            .reverse()
                            .map((event: any, i: number) => (
                              <div key={i} className="mt-1.5 whitespace-pre-wrap break-words text-slate-600 dark:text-slate-300">
                                <b>{event.Type}</b>: {event.DisplayMessage || event.Message || '-'}
                              </div>
                            ))}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
    </>
  );
}
