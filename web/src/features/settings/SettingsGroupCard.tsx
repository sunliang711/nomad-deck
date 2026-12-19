import { settingFocusId } from '../../lib/settingsCatalog';
import { CodeEditor } from '../../components/CodeEditor';
import { Button, Card, Input, Select, Switch, TermLabel } from '../../components/ui';
import { DurationSettingInput } from './DurationSettingInput';
import type { SettingsPageState } from './useSettingsPage';

/** General, release and cluster default settings. */
export function SettingsGroupCard({ v }: { v: SettingsPageState }) {
  const { loading, savingSettings, settings, setSettings, tab, timeZoneOffsets, settingsDirty, saveSettings, isFocusHighlighted, highlightClass, activeGroupTitle, visibleMeta, isAdmin, isEn, tr } = v;
  return (
    <>
              {(tab === 'general' || tab === 'releases' || tab === 'clusters') && (
                <Card title={activeGroupTitle}>
                  <form onSubmit={saveSettings} className="space-y-5">
                    {visibleMeta.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                        {tr('当前标签页没有匹配的设置项，请切换到带有命中数字的标签页或清空搜索。', 'No matching settings in this tab. Switch to a tab with matches or clear the search.')}
                      </div>
                    ) : (
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      {visibleMeta.map((m) => {
                        const mLabel = isEn ? m.labelEn : m.label;
                        const mTip = isEn ? m.tipEn : m.tip;
                        const labelNode = mTip ? <TermLabel term={mLabel} tip={mTip} /> : mLabel;
                        const focusId = settingFocusId(m.key);
                        const focusRing = isFocusHighlighted(focusId) ? `p-2.5 -m-2.5 ${highlightClass(focusId)}` : '';
                        if (m.type === 'bool') {
                          return (
                            <div key={m.key} data-setting-focus={focusId} className={focusRing}>
                              <label className="flex items-center gap-2.5 pt-5 text-xs font-medium text-slate-700 dark:text-slate-200">
                                <input
                                  type="checkbox"
                                  disabled={!isAdmin}
                                  checked={Boolean(settings[m.key])}
                                  onChange={(e) => setSettings({ ...settings, [m.key]: e.target.checked })}
                                />
                                <span>{labelNode}</span>
                              </label>
                            </div>
                          );
                        }
                        if (m.type === 'select') {
                          return (
                            <div key={m.key} data-setting-focus={focusId} className={focusRing}>
                              <Select
                                label={labelNode}
                                disabled={!isAdmin}
                                value={settings[m.key] ?? m.options?.[0]}
                                onChange={(e) => setSettings({ ...settings, [m.key]: e.target.value })}
                              >
                                {m.options?.map((o) => (
                                  <option key={o} value={o} data-suffix={m.key === 'cron.timezone' ? timeZoneOffsets[o] : undefined}>{o}</option>
                                ))}
                              </Select>
                            </div>
                          );
                        }
                        if (m.type === 'duration') {
                          return (
                            <div key={m.key} data-setting-focus={focusId} className={focusRing}>
                              <DurationSettingInput
                                id={`setting-${m.key}`}
                                label={labelNode}
                                value={String(settings[m.key] ?? '')}
                                disabled={!isAdmin}
                                isEn={isEn}
                                onChange={(next) => setSettings({ ...settings, [m.key]: next })}
                              />
                            </div>
                          );
                        }
                        if (m.type === 'textarea') {
                          return (
                            <div key={m.key} data-setting-focus={focusId} className={`space-y-1.5 sm:col-span-2 ${focusRing}`}>
                              <label htmlFor={`setting-${m.key}`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">{labelNode}</label>
                              <CodeEditor
                                label={mLabel}
                                value={settings[m.key] ?? '{}'}
                                onChange={(value) => setSettings({ ...settings, [m.key]: value })}
                                textarea={{
                                  id: `setting-${m.key}`,
                                  rows: 4,
                                  disabled: !isAdmin,
                                  className: 'w-full rounded-lg border border-[#dce3ee] bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100',
                                }}
                              />
                            </div>
                          );
                        }
                        return (
                          <div key={m.key} data-setting-focus={focusId} className={focusRing}>
                            <Input
                              label={labelNode}
                              disabled={!isAdmin}
                              type={m.type === 'number' ? 'number' : 'text'}
                              value={settings[m.key] ?? ''}
                              onChange={(e) =>
                                setSettings({
                                  ...settings,
                                  [m.key]: m.type === 'number' ? Number(e.target.value) : e.target.value,
                                })
                              }
                            />
                          </div>
                        );
                      })}
                    </div>
                    )}
                    {isAdmin && (
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
                        <span role="status" className={`text-xs ${settingsDirty ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'}`}>
                          {settingsDirty ? tr('当前表单有未保存的更改', 'You have unsaved changes') : tr('已与服务器配置同步', 'Synced with server')}
                        </span>
                        <Button type="submit" variant="primary" loading={savingSettings} disabled={!settingsDirty}>
                          {savingSettings ? tr('保存中...', 'Saving...') : settingsDirty ? tr('保存系统设置', 'Save Settings') : tr('已保存', 'Saved')}
                        </Button>
                      </div>
                    )}
                  </form>
                </Card>
              )}
    </>
  );
}
