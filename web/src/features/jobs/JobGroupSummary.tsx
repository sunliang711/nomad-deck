import { Minus, Plus } from 'lucide-react';
import { Button, Card } from '../../components/UI';
import type { JobRuntimeState } from './useJobRuntime';

/** Task group summary cards with inline scaling. */
export function JobGroupSummary({ r }: { r: JobRuntimeState }) {
  const { groupCounts, setGroupCounts, serverCounts, draftBases, setDraftBases, scalingGroup, handleScaleGroup, summaryEntries, editCount, isAdmin, tr } = r;
  return (
    <>
              {summaryEntries.length > 0 && (
                <div className={`grid grid-cols-1 gap-3 ${summaryEntries.length > 1 ? 'md:grid-cols-2' : ''}`}>
                  {summaryEntries.map(([groupName, stats]) => {
                    const desired = groupCounts[groupName] ?? serverCounts[groupName] ?? 0;
                    const countUnknown = serverCounts[groupName] === undefined;
                    return (
                      <Card
                        key={groupName}
                        bodyClassName="p-4"
                        title={
                          <div className="flex items-center gap-2">
                            <span className="font-mono">{groupName}</span>
                            <span className="text-[11px] font-normal text-slate-400">Task Group</span>
                          </div>
                        }
                        actions={
                          isAdmin && (
                            <div className="flex items-center gap-1.5">
                              <div className="inline-flex items-center rounded-lg border border-[#dce3ee] bg-white dark:border-slate-700 dark:bg-slate-950">
                                <button
                                  type="button"
                                  aria-label={tr(`减少 ${groupName} 副本数`, `Decrease ${groupName} count`)}
                                  disabled={countUnknown || desired <= 0 || scalingGroup === groupName}
                                  onClick={() =>
                                    editCount(groupName, Math.max(0, desired - 1))
                                  }
                                  className="px-2 py-1 text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800 rounded-l-lg"
                                >
                                  <Minus className="h-3 w-3" />
                                </button>
                                <input
                                  aria-label={tr(`${groupName} 目标副本数`, `${groupName} target count`)}
                                  type="number"
                                  min={0}
                                  disabled={countUnknown || scalingGroup === groupName}
                                  value={desired}
                                  onChange={(e) =>
                                    editCount(groupName, Math.max(0, Math.round(Number(e.target.value) || 0)))
                                  }
                                  className="w-12 border-x border-[#dce3ee] bg-transparent py-1 text-center font-mono text-xs font-semibold text-slate-900 focus:outline-none dark:border-slate-700 dark:text-slate-100"
                                />
                                <button
                                  type="button"
                                  aria-label={tr(`增加 ${groupName} 副本数`, `Increase ${groupName} count`)}
                                  disabled={countUnknown || scalingGroup === groupName}
                                  onClick={() =>
                                    editCount(groupName, desired + 1)
                                  }
                                  className="px-2 py-1 text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800 rounded-r-lg"
                                >
                                  <Plus className="h-3 w-3" />
                                </button>
                              </div>
                              <Button
                                size="sm"
                                loading={scalingGroup === groupName}
                                disabled={countUnknown || desired === serverCounts[groupName]}
                                onClick={() => void handleScaleGroup(groupName, desired)}
                              >
                                {tr('扩缩容', 'Scale')}
                              </Button>
                              {groupName in groupCounts && <Button size="sm" onClick={() => {
                                setGroupCounts((prev) => { const next = { ...prev }; delete next[groupName]; return next; });
                                setDraftBases((prev) => { const next = { ...prev }; delete next[groupName]; return next; });
                              }}>{tr('重置草稿', 'Reset draft')}</Button>}
                            </div>
                          )
                        }
                      >
                        <p className="mb-2 text-xs text-slate-500">
                          {countUnknown ? tr('期望副本数暂不可用，扩缩容已禁用', 'Desired count unavailable; scaling disabled') : tr(`服务端期望 ${serverCounts[groupName]} · 目标 ${desired}`, `Server desired ${serverCounts[groupName]} · Target ${desired}`)}
                          {groupName in draftBases && draftBases[groupName] !== serverCounts[groupName] && tr(' · 服务端数量已变化，已保留你的草稿', ' · Server count changed; your draft is preserved')}
                        </p>
                        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 text-center text-xs">
                          {[
                            { label: tr('运行中', 'Running'), val: stats.Running || 0, cls: 'text-emerald-600 dark:text-emerald-400' },
                            { label: tr('启动中', 'Starting'), val: stats.Starting || 0, cls: 'text-indigo-600 dark:text-indigo-400' },
                            { label: tr('排队中', 'Queued'), val: stats.Queued || 0, cls: 'text-amber-600 dark:text-amber-400' },
                            { label: tr('已完成', 'Complete'), val: stats.Complete || 0, cls: 'text-slate-600 dark:text-slate-300' },
                            { label: tr('失败', 'Failed'), val: stats.Failed || 0, cls: stats.Failed ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400' },
                            { label: tr('失联', 'Lost'), val: stats.Lost || 0, cls: stats.Lost ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400' },
                          ].map((m) => (
                            <div key={m.label} className="rounded-lg bg-slate-50/80 py-2 dark:bg-slate-950/50">
                              <div className={`font-mono text-base font-bold tabular-nums ${m.cls}`}>{m.val}</div>
                              <div className="mt-0.5 text-[10px] text-slate-500">{m.label}</div>
                            </div>
                          ))}
                        </div>
                      </Card>
                    );
                  })}
                </div>
              )}
    </>
  );
}
