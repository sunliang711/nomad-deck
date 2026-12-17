import { Button, InfoTip, Input, Select } from '../../components/ui';
import { ABNORMAL_INTERVAL_CHIPS, PLAN_PRESETS, RETENTION_CHIPS, inferNormalCronIntervalSeconds, parseDurationSeconds, validateAbnormalIntervalDraft } from './cronConstants';
import type { CronPageState } from './useCronPage';

/** Task-specific options: retention, health reminders and backup. */
export function CronTaskOptions({ v }: { v: CronPageState }) {
  const { jobs, backupCfg, editing, form, safekeepTargets, safeKeepSyncTip, safeKeepAsyncTip, updateDraft, openDrConfig, isCleanupEditing, isHealthReminderEditing, isAbnormalIntervalEditing, isJobHealthEditing, isBackupEditing, isEn, tr } = v;
  const activeExpr = (PLAN_PRESETS[form.schedule_type] || form.cron_expr).trim();
  const normalIntervalSec = inferNormalCronIntervalSeconds(form.schedule_type, activeExpr);
  const abnormalIntervalErr = isAbnormalIntervalEditing
    ? validateAbnormalIntervalDraft(form.abnormal_interval, form.schedule_type, activeExpr, tr)
    : '';
  return (
    <>
                {isCleanupEditing && (
                  <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                    <Input
                      label={
                        editing.job_key === 'cleanup_audit_logs'
                          ? tr('审计日志保留时长', 'Audit Log Retention')
                          : editing.job_key === 'release_cache_cleanup'
                            ? tr('安装包未使用保留时长', 'Unused Package Retention')
                            : tr('运维任务日志保留时长', 'Operation Log Retention')
                      }
                      placeholder={tr('默认：沿用系统设置（例：30d）', 'Default: system setting (e.g. 30d)')}
                      hint={tr('支持时长格式如 24h、7d、30d（最小 1m）；留空则沿用系统设置中的保留天数。', 'Supports durations like 24h, 7d, 30d (min 1m); leave blank to inherit System Settings.')}
                      value={form.retention}
                      onChange={(e) => updateDraft({ retention: e.target.value })}
                    />
                    <div className="flex flex-wrap gap-1.5">
                      {RETENTION_CHIPS.map((chip) => (
                        <Button
                          key={chip.value}
                          size="sm"
                          variant={form.retention === chip.value ? 'primary' : 'secondary'}
                          onClick={() => updateDraft({ retention: chip.value })}
                        >
                          {isEn ? chip.labelEn : chip.label}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}

                {(isHealthReminderEditing || isAbnormalIntervalEditing) && (
                  <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                    {isHealthReminderEditing && (
                      <>
                        <Select
                          label={tr('持续异常提醒频率', 'Ongoing Alert Reminder')}
                          value={form.reminder_interval}
                          onChange={(e) => updateDraft({ reminder_interval: e.target.value })}
                        >
                          <option value="none">{tr('不重复提醒（仅首次异常与恢复时通知）', 'Do not repeat (alert once & on recovery)')}</option>
                          <option value="hourly">{tr('每小时提醒一次', 'Remind hourly')}</option>
                          <option value="daily">{tr('每天提醒一次', 'Remind daily')}</option>
                        </Select>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {tr(
                            '同一项异常未恢复期间的重复邮件提醒策略；默认仅首次通知，恢复正常后另发恢复邮件。',
                            'How often to re-send email reminders while an issue remains unresolved. Defaults to initial alert and recovery only.',
                          )}
                        </p>
                      </>
                    )}

                    {isAbnormalIntervalEditing && (
                      <div className={`${isHealthReminderEditing ? 'pt-2 ' : ''}space-y-2`}>
                        <Input
                          label={tr('异常巡检间隔（可选）', 'Abnormal Check Interval (Optional)')}
                          placeholder={tr('默认：不启用（沿用正常计划，例：2m）', 'Default: off (normal schedule, e.g. 2m)')}
                          hint={tr(
                            '发现异常后按此频率加密巡检（最小 1m，且需小于等于正常计划间隔），恢复正常后自动切回正常计划；留空则不启用。',
                            'Speeds up polling to this interval while issues persist (min 1m, <= normal interval), returning to normal once clear; leave blank to disable.',
                          )}
                          value={form.abnormal_interval}
                          onChange={(e) => updateDraft({ abnormal_interval: e.target.value })}
                        />
                        {abnormalIntervalErr && (
                          <p className="text-[11px] text-rose-600 dark:text-rose-400">{abnormalIntervalErr}</p>
                        )}
                        <div className="flex flex-wrap gap-1.5">
                          {ABNORMAL_INTERVAL_CHIPS.map((chip) => {
                            const chipSec = chip.value ? parseDurationSeconds(chip.value) : null;
                            const exceedsNormal = Boolean(
                              chipSec !== null && normalIntervalSec !== null && chipSec > normalIntervalSec,
                            );
                            const selected = form.abnormal_interval.trim() === chip.value;
                            return (
                              <Button
                                key={chip.value || 'off'}
                                size="sm"
                                disabled={exceedsNormal}
                                variant={selected ? 'primary' : 'secondary'}
                                onClick={() => updateDraft({ abnormal_interval: chip.value })}
                              >
                                {isEn ? chip.labelEn : chip.label}
                              </Button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {isJobHealthEditing && (
                  <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                    <Input
                      label={tr('忽略的 Namespace', 'Ignored Namespaces')}
                      placeholder={tr('默认：不排除（例：test, dev）', 'Default: none (e.g. test, dev)')}
                      hint={tr('精确匹配 Namespace 名称，多个用逗号或分号分隔。', 'Exact namespace match; separate multiple entries with commas or semicolons.')}
                      value={form.ignore_namespaces}
                      onChange={(e) => updateDraft({ ignore_namespaces: e.target.value })}
                    />
                    <Input
                      label={tr('忽略的 Job 前缀', 'Ignored Job Prefixes')}
                      placeholder={tr('默认：不排除（例：test-, debug-）', 'Default: none (e.g. test-, debug-)')}
                      hint={tr('按 Job ID 前缀匹配，命中前缀的 Job 及其周期子任务都会跳过巡检。', 'Prefix match against Job ID; matching jobs and their periodic children are skipped.')}
                      value={form.ignore_job_prefixes}
                      onChange={(e) => updateDraft({ ignore_job_prefixes: e.target.value })}
                    />
                  </div>
                )}

                {isBackupEditing && (
                  <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
                    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-[13px] text-slate-900 dark:text-slate-100">{tr('SafeKeep 上传配置', 'SafeKeep Upload Settings')}</strong>
                        <Button size="sm" onClick={openDrConfig}>
                          {tr('修改上传配置', 'Edit Upload Settings')}
                        </Button>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {tr('统一使用定时任务中的 SafeKeep 网关与加密口令配置。', 'Uses the unified SafeKeep gateway and encryption passphrase configured here.')}
                      </p>
                      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
                        <dt className="text-slate-500">{tr('SafeKeep 目标', 'SafeKeep Target')}</dt>
                        <dd className="text-right break-all">
                          {safekeepTargets[0]?.safekeep_url || tr('未配置', 'Not configured')}
                          {safekeepTargets.length > 1 ? tr(`（共 ${safekeepTargets.length} 个）`, ` (${safekeepTargets.length} total)`) : ''}
                        </dd>
                        <dt className="text-slate-500">{tr('上传模式', 'Upload Mode')}</dt>
                        <dd className="text-right">
                          <span className="inline-flex items-center justify-end">
                            <span>
                              {safekeepTargets[0]?.safekeep_mode === 'async'
                                ? tr('异步上传（async）', 'Async upload')
                                : tr('同步上传（sync）', 'Sync upload')}
                            </span>
                            <InfoTip
                              text={safekeepTargets[0]?.safekeep_mode === 'async' ? safeKeepAsyncTip : safeKeepSyncTip}
                            />
                          </span>
                        </dd>
                        <dt className="text-slate-500">{tr('备份加密', 'Encryption')}</dt>
                        <dd className="text-right">{backupCfg?.passphrase_set ? tr('已设置', 'Configured') : tr('未设置（不加密）', 'Not set (unencrypted)')}</dd>
                      </dl>
                    </div>
                  </div>
                )}
    </>
  );
}
