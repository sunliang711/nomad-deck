import { flattenPlanDiff, planUpdateLabel } from '../../lib/planDiff';
import { Badge } from '../../components/UI';
import type { JobComposerState } from './useJobComposer';

/** Plan preview with diff, blockers and apply confirmation. */
export function ComposerPlanPreview({ c }: { c: JobComposerState }) {
  const { namespace, plan, ignorePreflight, setIgnorePreflight, planBlockingReasons, tr } = c;
  return (
    <>
                {plan && (
                  <div className="space-y-2.5 rounded-xl border border-indigo-200/90 bg-indigo-50/40 p-4 dark:border-indigo-500/40 dark:bg-indigo-950/30">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-indigo-950 dark:text-indigo-100">
                          {tr('调度变更预览 · 请核对后点击上方「3. 确认运行」', 'Plan Preview · Review and click "3. Apply" above')}
                        </span>
                        <Badge tone="blue">
                          {({
                            Added: tr('创建任务', 'Create Job'),
                            Edited: tr('更新任务', 'Update Job'),
                            None: tr('配置无变化', 'No Changes'),
                            Deleted: tr('删除任务', 'Delete Job'),
                          } as Record<string, string>)[plan.diff?.Type] || tr('配置变更', 'Config Diff')}
                        </Badge>
                      </div>
                      <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400" title={plan.plan_id}>
                        Plan #{String(plan.plan_id || '').slice(0, 8)}
                      </span>
                    </div>
                    <p className="leading-5 text-slate-700 dark:text-slate-200">
                      {tr('任务', 'Job')} <code className="font-mono font-semibold">{plan.job_id}</code> · {tr('命名空间', 'Namespace')}{' '}
                      <code className="font-mono">{plan.namespace}</code>
                    </p>
                    {(plan.warnings || plan.validation_warnings) && (() => {
                      const lines = Array.from(
                        new Set(
                          [plan.validation_warnings, plan.warnings]
                            .filter(Boolean)
                            .flatMap((block) => String(block).split('\n').map((s) => s.trim()))
                            .filter(Boolean),
                        ),
                      );
                      return lines.length > 0 ? (
                        <p role="alert" className="whitespace-pre-wrap text-amber-700 dark:text-amber-300">
                          {lines.join('\n')}
                        </p>
                      ) : null;
                    })()}
                    {planBlockingReasons.length > 0 && (
                      <div
                        role="alert"
                        className="rounded-xl border border-rose-300 bg-rose-50/90 p-3 text-xs text-rose-950 space-y-2 dark:border-rose-500/40 dark:bg-rose-950/35 dark:text-rose-100"
                      >
                        <div className="font-semibold">{tr('环境或调度检查未通过（已阻止直接提交）：', 'Environment or scheduling checks failed (submission blocked):')}</div>
                        <div className="space-y-1">
                          {planBlockingReasons.map((msg, idx) => (
                            <p key={idx} className="leading-5">
                              • {msg}
                            </p>
                          ))}
                        </div>
                        <label className="flex items-center gap-2 pt-1 border-t border-rose-200/80 dark:border-rose-500/30 cursor-pointer text-rose-900 dark:text-rose-200">
                          <input
                            type="checkbox"
                            checked={ignorePreflight}
                            onChange={(e) => setIgnorePreflight(e.target.checked)}
                          />
                          <span>{tr('忽略环境与调度检查，仍强行提交为待调度状态（pending）', 'Ignore environment & scheduling checks and force submit as pending')}</span>
                        </label>
                      </div>
                    )}
                    {(() => {
                      const flat = flattenPlanDiff(plan.diff);
                      return (
                        <>
                          {flat.groups.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {flat.groups.map((g) =>
                                Object.entries(g.updates)
                                  .filter(([, n]) => Number(n) > 0)
                                  .map(([kind, n]) => (
                                    <Badge key={`${g.group}:${kind}`} tone={kind === 'destroy' || kind === 'stop' ? 'red' : kind === 'ignore' ? 'neutral' : 'blue'}>
                                      {g.group} · {planUpdateLabel(kind, tr)} × {n}
                                    </Badge>
                                  )),
                              )}
                            </div>
                          )}
                          <details>
                            <summary className="cursor-pointer py-1 font-medium text-indigo-700 dark:text-indigo-300">
                              {flat.jobType === 'Added'
                                ? tr(`查看新建 Job 的完整定义（${flat.rows.length} 个字段）`, `View the new job definition (${flat.rows.length} fields)`)
                                : flat.rows.length > 0
                                  ? tr(`查看调度变更详情（${flat.rows.length} 处字段变化）`, `View plan diff (${flat.rows.length} field changes)`)
                                  : tr('查看调度变更详情', 'View plan diff details')}
                            </summary>
                            {flat.rows.length > 0 && (
                              <div className="mt-2 max-h-64 overflow-auto rounded-lg border border-slate-200 dark:border-slate-700">
                                <table className="w-full text-left text-[11px]">
                                  <thead className="sticky top-0 bg-slate-50 text-slate-500 dark:bg-slate-900">
                                    <tr>
                                      <th className="px-2 py-1.5">{tr('字段', 'Field')}</th>
                                      <th className="px-2 py-1.5">{tr('变化', 'Change')}</th>
                                      <th className="px-2 py-1.5">{tr('原值', 'Old')}</th>
                                      <th className="px-2 py-1.5">{tr('新值', 'New')}</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                    {flat.rows.map((r, i) => (
                                      <tr key={`${r.path}:${i}`}>
                                        <td className="px-2 py-1 font-mono">{r.path}</td>
                                        <td className="px-2 py-1">
                                          {r.type === 'Added' ? tr('新增', 'Added') : r.type === 'Deleted' ? tr('删除', 'Deleted') : tr('修改', 'Edited')}
                                        </td>
                                        <td className="max-w-[180px] break-all px-2 py-1 font-mono text-slate-500">{r.old}</td>
                                        <td className="max-w-[180px] break-all px-2 py-1 font-mono text-slate-800 dark:text-slate-100">{r.new}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                            <details className="mt-1.5">
                              <summary className="cursor-pointer text-[11px] text-slate-500">{tr('原始 JSON', 'Raw JSON')}</summary>
                              <pre className="mt-1 max-h-56 overflow-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-slate-100">
                                {JSON.stringify({ plan_id: plan.plan_id, diff: plan.diff, failed_tg_allocs: plan.failed_tg_allocs }, null, 2)}
                              </pre>
                            </details>
                          </details>
                        </>
                      );
                    })()}
                  </div>
                )}
    </>
  );
}
