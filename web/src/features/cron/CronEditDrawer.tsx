import { Loader2 } from 'lucide-react';
import { Drawer } from '../../components/Drawer';
import { BundleSelectionFields } from '../../components/BundleSelection';
import { Button, ErrorAlert, Input, Select, TermLabel } from '../../components/UI';
import { SCHEDULE_OPTIONS } from './cronConstants';
import { COMMON_TIMEZONES } from './cronConstants';
import { BUILTIN_DESCRIPTIONS } from './cronConstants';
import { formatScheduleTime } from './cronConstants';
import type { CronPageState } from './useCronPage';
import { CronCreateFields } from './CronCreateFields';
import { CronTaskOptions } from './CronTaskOptions';

/** Create or edit a scheduled task. */
export function CronEditDrawer({ v }: { v: CronPageState }) {
  const { drawerOpen, creating, editing, saving, formErr, setFormErr, form, previewRuns, previewTimezone, previewValid, previewStatus, previewError, previewLoading, updateDraft, isDirty, closeDrawer, handleSave, needsBackupSelection, locale, isEn, tr } = v;
  return (
    <>
          {drawerOpen && (
            <Drawer
              title={creating ? tr('新建自定义定时任务', 'New Custom Cron Job') : editing?.name || tr('配置定时任务', 'Configure Cron Job')}
              subtitle={
                creating
                  ? tr('支持集群快照、SafeKeep 异地灾备、巡检、Job 导出与 JWKS 同步。', 'Supports cluster snapshots, SafeKeep offsite DR, doctor checks, job export, and JWKS sync.')
                  : (isEn ? BUILTIN_DESCRIPTIONS[editing?.job_key]?.en : BUILTIN_DESCRIPTIONS[editing?.job_key]?.zh) || editing?.description || tr('调整任务触发周期、执行时区、超时与运行策略。', 'Adjust schedule interval, timezone, timeout, and execution policies.')
              }
              onClose={() => void closeDrawer()}
              busy={saving}
              width="md"
              footer={
                <>
                  <Button disabled={saving} onClick={() => void closeDrawer()}>
                    {tr('取消', 'Cancel')}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={saving || !previewValid || (!creating && !isDirty) || (needsBackupSelection && !form.backup_selection.items.length)}
                    onClick={() => void handleSave()}
                  >
                    {saving ? tr('保存中...', 'Saving...') : tr('保存配置', 'Save Settings')}
                  </Button>
                </>
              }
            >
              <form onSubmit={handleSave} className="space-y-4 text-xs">
                <ErrorAlert message={formErr} onClose={() => setFormErr('')} />

                {(creating || !editing?.is_builtin) && (
                  <Input
                    label={tr('任务名称', 'Job Name')}
                    required
                    value={form.name}
                    onChange={(e) => updateDraft({ name: e.target.value })}
                    placeholder={tr('例：每晚 Nomad 快照', 'e.g. Nightly Nomad Snapshot')}
                  />
                )}

                <Select
                  label={tr('计划', 'Schedule')}
                  value={form.schedule_type}
                  onChange={(e) => updateDraft({ schedule_type: e.target.value }, true)}
                >
                  {SCHEDULE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {isEn ? opt.labelEn : opt.label}
                    </option>
                  ))}
                </Select>

                {form.schedule_type === 'cron' && (
                  <div className="space-y-1.5">
                    <label htmlFor="cron-expr" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      {tr('Cron 表达式（分 时 日 月 周）', 'Cron Expression (min hour day month weekday)')}
                    </label>
                    <input
                      id="cron-expr"
                      required
                      value={form.cron_expr}
                      placeholder={tr('例：0 2 * * 1（每周一 02:00）', 'e.g. 0 2 * * 1 (Mondays at 02:00)')}
                      onChange={(e) => updateDraft({ cron_expr: e.target.value }, true)}
                      className={`w-full rounded-lg border px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 focus:outline-none ${
                        previewError
                          ? 'border-rose-400 focus:border-rose-500'
                          : 'border-[#dce3ee] dark:border-slate-700 focus:border-indigo-400'
                      }`}
                    />
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tr('支持五字段 Cron、列表、范围和步长；星期 0 表示周日。', 'Supports 5-field cron, lists, ranges, and steps; weekday 0 means Sunday.')}
                    </p>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label htmlFor="cron-timezone" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    {tr('执行时区', 'Timezone')}
                  </label>
                  <input
                    id="cron-timezone"
                    list="cron-timezone-presets"
                    required
                    value={form.timezone}
                    onChange={(e) => updateDraft({ timezone: e.target.value }, true)}
                    className="w-full rounded-lg border border-[#dce3ee] dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs focus:border-indigo-400 focus:outline-none"
                  />
                  <datalist id="cron-timezone-presets">
                    {COMMON_TIMEZONES.map((tz) => (
                      <option key={tz} value={tz} />
                    ))}
                  </datalist>
                </div>

                <div className="space-y-1.5" aria-live="polite" aria-atomic="true">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">{tr('未来执行时间', 'Upcoming Runs')}</span>
                    {previewLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />}
                  </div>
                  <p className={`text-[11px] ${previewError ? 'text-rose-600 dark:text-rose-400' : 'text-indigo-600 dark:text-indigo-400'}`}>
                    {previewStatus || '—'}
                  </p>
                  {!previewError && (
                    <ol className="list-decimal list-inside rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700 px-3.5 py-2.5 space-y-1">
                      {previewRuns.length > 0 ? (
                        previewRuns.map((rawTime) => (
                          <li key={rawTime} className="text-xs font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                            {formatScheduleTime(rawTime, previewTimezone || form.timezone, locale)}
                          </li>
                        ))
                      ) : (
                        <li className="list-none text-xs text-slate-400">—</li>
                      )}
                    </ol>
                  )}
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">{tr('预览未来 5 次执行时间，按所选时区显示。', 'Preview of the next 5 execution times in the selected timezone.')}</p>
                </div>

                <div className="grid grid-cols-2 gap-3.5 items-start">
                  <Input
                    label={tr('超时（秒）', 'Timeout (sec)')}
                    type="number"
                    min={1}
                    max={86400}
                    required
                    hint={tr('范围 1 ~ 86400 秒。', 'Range: 1 to 86400 seconds.')}
                    value={form.timeout_seconds}
                    onChange={(e) => updateDraft({ timeout_seconds: Number(e.target.value) })}
                  />
                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">{tr('启用状态', 'Enabled')}</span>
                    <label className="flex items-center gap-2 min-h-[38px] cursor-pointer text-slate-700 dark:text-slate-200">
                      <input
                        type="checkbox"
                        checked={form.enabled}
                        onChange={(e) => updateDraft({ enabled: e.target.checked })}
                      />
                      <span>{tr('启用此定时任务', 'Enable this cron job')}</span>
                    </label>
                  </div>
                </div>

                <CronTaskOptions v={v} />

                <div className="pt-4 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 gap-3">
                  <Select
                    label={<TermLabel term={tr('防重入策略', 'Overlap Policy')} tip={tr('skip_if_running：前一次尚未跑完则跳过本次；queue_one：排入 1 个等待槽位。', 'skip_if_running: skip if previous run is still active; queue_one: queue 1 pending run.')} />}
                    value={form.overlap_policy}
                    onChange={(e) => updateDraft({ overlap_policy: e.target.value })}
                  >
                    <option value="skip_if_running">{tr('运行中跳过 (skip_if_running)', 'Skip if running')}</option>
                    <option value="queue_one">{tr('排队一次 (queue_one)', 'Queue one')}</option>
                  </Select>
                  <Select
                    label={<TermLabel term={tr('漏执行策略', 'Misfire Policy')} tip={tr('控制面重启导致错过触发窗口时：skip 放弃补跑，run_once 立即补偿执行一次。', 'When a trigger window is missed during restart: skip ignores it, run_once catches up once.')} />}
                    value={form.misfire_policy}
                    onChange={(e) => updateDraft({ misfire_policy: e.target.value })}
                  >
                    <option value="skip">{tr('漏过不补 (skip)', 'Skip missed')}</option>
                    <option value="run_once">{tr('补跑一次 (run_once)', 'Run once to catch up')}</option>
                  </Select>
                </div>

                {!creating && needsBackupSelection && <BundleSelectionFields value={form.backup_selection}
                  onChange={(selection) => updateDraft({ backup_selection: selection })} />}

                <CronCreateFields v={v} />
              </form>
            </Drawer>
          )}
    </>
  );
}
