import { Play } from 'lucide-react';
import { fmtTime } from '../../lib/api';
import { createJobTemplate } from '../../api/jobs.ts';
import { Badge, Button, Input, Select } from '../../components/ui';
import type { JobComposerState } from './useJobComposer';

/** Validate, plan and apply actions. */
export function ComposerActionBar({ c }: { c: JobComposerState }) {
  const { setErr, applying, applyDelay, setApplyDelay, customApplyDelay, setCustomApplyDelay, applyDelayUnit, setApplyDelayUnit, applyAt, applyRemaining, editMode, hcl, visualReady, modeBusy, plan, ignorePreflight, tplName, setTplName, tplDesc, setTplDesc, toast, needsDeployment, loadClusters, cancelPendingApply, validateJob, runPlan, confirmApply, planBlockingReasons, onChanged, isAdmin, tr } = c;
  return (
    <>
                {isAdmin && (
                  <div className="z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 shadow-sm dark:border-slate-800 dark:bg-slate-950 sm:sticky sm:bottom-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        placeholder={tr('输入名称保存为模板…', 'Template name...')}
                        value={tplName}
                        onChange={(e) => setTplName(e.target.value)}
                        className="w-40 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                      />
                      <input
                        placeholder={tr('前置/用途说明（可选）', 'Prerequisites / note (optional)')}
                        value={tplDesc}
                        onChange={(e) => setTplDesc(e.target.value)}
                        className="w-48 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                      />
                      <Button
                        size="sm"
                        disabled={!tplName.trim() || modeBusy || editMode === 'json' || (editMode === 'visual' && !visualReady)}
                        onClick={() =>
                          tplName.trim() &&
                          void createJobTemplate({
                            name: tplName.trim(),
                            description: tplDesc.trim(),
                            edit_mode: 'hcl',
                            hcl,
                          })
                            .then(() => {
                              setTplName('');
                              setTplDesc('');
                              toast.success(tr('模板已保存至模板库', 'Saved to template library'));
                              onChanged();
                              return loadClusters();
                            })
                            .catch((ex) => setErr(ex.message))
                        }
                      >
                        {tr('存为模板', 'Save Template')}
                      </Button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {plan?.plan_id && <Badge tone="blue">{tr('计划已生成', 'Plan Generated')}</Badge>}
                      <Button
                        size="sm"
                        disabled={needsDeployment || modeBusy || (editMode === 'visual' && !visualReady)}
                        onClick={() => void validateJob()}
                      >
                        {tr('1. 校验配置', '1. Validate')}
                      </Button>
                      <Button
                        size="sm"
                        variant={plan ? 'secondary' : 'primary'}
                        disabled={applying || needsDeployment || modeBusy || (editMode === 'visual' && !visualReady)}
                        onClick={() => void runPlan()}
                      >
                        {tr('2. 预览计划', '2. Plan')}
                      </Button>
                      <div className="w-32">
                        <Select aria-label={tr('运行延迟', 'Apply delay')} size="sm" value={applyDelay} disabled={applying || applyAt !== null} onChange={(event) => setApplyDelay(event.target.value)}>
                          <option value="0">{tr('立即运行', 'Immediately')}</option>
                          <option value="10">{tr('10秒', '10 seconds')}</option>
                          <option value="30">{tr('30秒', '30 seconds')}</option>
                          <option value="60">{tr('1分钟', '1 minute')}</option>
                          <option value="120">{tr('2分钟', '2 minutes')}</option>
                          <option value="180">{tr('3分钟', '3 minutes')}</option>
                          <option value="300">{tr('5分钟', '5 minutes')}</option>
                          <option value="600">{tr('10分钟', '10 minutes')}</option>
                          <option value="custom">{tr('自定义', 'Custom')}</option>
                        </Select>
                      </div>
                      {applyDelay === 'custom' && (
                        <>
                          <div className="w-24"><Input aria-label={tr('自定义延迟时间', 'Custom delay')} type="number" min="1" step="1" value={customApplyDelay} disabled={applying || applyAt !== null} onChange={(event) => setCustomApplyDelay(event.target.value)} className="py-1.5 text-xs" /></div>
                          <div className="w-20"><Select aria-label={tr('延迟时间单位', 'Delay unit')} size="sm" value={applyDelayUnit} disabled={applying || applyAt !== null} onChange={(event) => setApplyDelayUnit(event.target.value as 'seconds' | 'minutes')}><option value="seconds">{tr('秒', 'Seconds')}</option><option value="minutes">{tr('分钟', 'Minutes')}</option></Select></div>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant={
                          plan?.plan_id && (planBlockingReasons.length === 0 || ignorePreflight) ? 'primary' : 'secondary'
                        }
                        disabled={
                          applying ||
                          applyAt !== null ||
                          !plan?.plan_id ||
                          needsDeployment ||
                          modeBusy ||
                          (planBlockingReasons.length > 0 && !ignorePreflight)
                        }
                        title={
                          !plan?.plan_id
                            ? tr('请先点击「2. 预览计划」生成执行计划', 'Click "2. Plan" first to generate an execution plan')
                            : planBlockingReasons.length > 0 && !ignorePreflight
                              ? tr('当前集群环境或调度条件未满足，请先处理问题或勾选忽略检查', 'Cluster environment or scheduling checks failed; resolve blockers or check ignore')
                              : tr('确认将任务提交至 Nomad 集群运行并跳转查看运行态', 'Submit job to Nomad cluster and open runtime view')
                        }
                        loading={applying}
                        onClick={confirmApply}
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>{tr('3. 确认运行', '3. Apply')}</span>
                      </Button>
                    </div>
                    {applyDelay !== '0' && (
                      <div className="flex w-full flex-wrap items-center gap-2 border-t border-slate-200/80 pt-2 text-xs dark:border-slate-800">
                        {applyAt !== null ? (
                          <>
                            <span role="timer" className="font-semibold text-indigo-700 dark:text-indigo-300">{tr('距离自动运行', 'Applying in')} <span className="font-mono tabular-nums">{Math.floor(applyRemaining / 60)}:{String(applyRemaining % 60).padStart(2, '0')}</span></span>
                            <span className="text-slate-500">{tr('预计运行时间：', 'Scheduled for: ')}{fmtTime(new Date(applyAt).toISOString())}</span>
                            <Button size="sm" onClick={cancelPendingApply}>{tr('取消延迟运行', 'Cancel delayed apply')}</Button>
                          </>
                        ) : <span className="text-slate-500">{tr('点击「3. 确认运行」后开始倒计时，到点自动运行。', 'Click "3. Apply" to start the countdown and apply automatically.')}</span>}
                        <span className="text-slate-500">{tr('请保持此页面打开；最小化编排窗口可继续，刷新或关闭将取消。', 'Keep this page open; minimizing the composer continues the countdown, while refreshing or closing cancels it.')}</span>
                      </div>
                    )}
                  </div>
                )}
    </>
  );
}
