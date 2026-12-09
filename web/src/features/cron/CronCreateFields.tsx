import { BundleSelectionFields } from '../../components/BundleSelection';
import { Input, Select } from '../../components/UI';
import type { CronPageState } from './useCronPage';

/** Fields shown only when creating a custom task. */
export function CronCreateFields({ v }: { v: CronPageState }) {
  const { clusters, integrations, creating, form, safekeepTargets, updateDraft, openDrConfig, needsBackupSelection, tr } = v;
  return (
    <>
                {creating && (
                  <div className="space-y-3 border-t border-slate-200 dark:border-slate-800 pt-4">
                    <Select
                      label={tr('任务类型', 'Job Type')}
                      value={form.payload_type}
                      onChange={(e) => {
                        const pt = e.target.value;
                        updateDraft({
                          payload_type: pt,
                          cluster_id: pt === 'safekeep_backup' ? '' : form.cluster_id || clusters[0]?.id || '',
                          target_id: pt === 'safekeep_backup' ? form.target_id || safekeepTargets[0]?.id || '' : '',
                        });
                      }}
                    >
                      <option value="cluster_snapshot">{tr('cluster_snapshot（集群 Raft 快照）', 'cluster_snapshot (Cluster Raft Snapshot)')}</option>
                      <option value="safekeep_backup">{tr('safekeep_backup（SafeKeep 定时灾备）', 'safekeep_backup (SafeKeep Scheduled DR)')}</option>
                      <option value="doctor">{tr('doctor（集群体检）', 'doctor (Cluster Health Doctor)')}</option>
                      <option value="nomad_job_export">{tr('nomad_job_export（导出 Nomad Jobs）', 'nomad_job_export (Export Nomad Jobs)')}</option>
                      <option value="static_jwks_sync">{tr('static_jwks_sync（同步静态 JWKS）', 'static_jwks_sync (Sync Static JWKS)')}</option>
                    </Select>

                    {form.payload_type === 'safekeep_backup' ? (
                      <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-700 p-3.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium">{tr('SafeKeep 目标配置', 'SafeKeep Target Config')}</span>
                          <button
                            type="button"
                            onClick={openDrConfig}
                            className="text-indigo-600 hover:underline dark:text-indigo-400"
                          >
                            {tr('+ 新增/管理 SafeKeep 目标', '+ Add/Manage Targets')}
                          </button>
                        </div>
                        <Select
                          label={tr('SafeKeep 目标', 'SafeKeep Target')}
                          required
                          value={form.target_id}
                          onChange={(e) => updateDraft({ target_id: e.target.value })}
                        >
                          <option value="">{tr('请选择 SafeKeep 目标...', 'Select SafeKeep target...')}</option>
                          {safekeepTargets.map((t: any) => (
                            <option key={t.id} value={t.id}>
                              {t.name} ({t.safekeep_url}){t.enabled ? '' : tr(' [已停用]', ' [Disabled]')}
                            </option>
                          ))}
                        </Select>
                        <Select
                          label={tr('备份范围', 'Backup Scope')}
                          value={form.cluster_id}
                          onChange={(e) => updateDraft({ cluster_id: e.target.value })}
                        >
                          <option value="">{tr('控制面备份 (.ndbundle)', 'Control-plane backup (.ndbundle)')}</option>
                          {clusters.map((c: any) => (
                            <option key={c.id} value={c.id}>
                              {tr('集群 Raft 快照：', 'Cluster Raft Snapshot: ')}{c.name} ({c.type})
                            </option>
                          ))}
                        </Select>
                        {needsBackupSelection && <BundleSelectionFields value={form.backup_selection}
                          onChange={(selection) => updateDraft({ backup_selection: selection })} />}
                      </div>
                    ) : form.payload_type === 'static_jwks_sync' ? (
                      <Select
                        label={tr('关联联动', 'Integration')}
                        required
                        value={form.integration_id}
                        onChange={(e) => updateDraft({ integration_id: e.target.value })}
                      >
                        <option value="">{tr('请选择 Nomad-Vault 联动...', 'Select Nomad-Vault integration...')}</option>
                        {integrations.map((i: any) => (
                          <option key={i.id} value={i.id}>{i.name}</option>
                        ))}
                      </Select>
                    ) : clusters.length > 0 ? (
                      <Select
                        label={tr('关联集群', 'Target Cluster')}
                        required
                        value={form.cluster_id}
                        onChange={(e) => updateDraft({ cluster_id: e.target.value })}
                      >
                        <option value="">{tr('请选择集群...', 'Select cluster...')}</option>
                        {clusters.map((c: any) => (
                          <option key={c.id} value={c.id}>{c.name} ({c.type})</option>
                        ))}
                      </Select>
                    ) : (
                      <Input
                        label={tr('关联集群 ID', 'Cluster ID')}
                        required
                        value={form.cluster_id}
                        onChange={(e) => updateDraft({ cluster_id: e.target.value })}
                      />
                    )}
                  </div>
                )}
    </>
  );
}
