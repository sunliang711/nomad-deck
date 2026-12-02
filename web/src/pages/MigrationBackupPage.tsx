import React, { useState } from 'react';
import { Download, ShieldCheck, Upload } from 'lucide-react';
import { apiDownload, apiPost, apiUpload } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useToast } from '../components/Toast';
import {
  Button,
  Card,
  ErrorAlert,
  PageHeader,
  PasswordConfirmModal,
  SecretInput,
  Select,
} from '../components/UI';
import { BundleSelectionFields, defaultBundleSelection, type BundleSelection } from '../components/BundleSelection';
import { WorkloadMigrationPanel } from './WorkloadMigrationPanel';

export function MigrationBackupPage() {
  const { isAdmin } = useAuth();
  const { isEn, tr } = useI18n();
  const toast = useToast();

  const [err, setErr] = useState('');

  // Migration export/import state
  const [expPass, setExpPass] = useState('');
  const [expSelection, setExpSelection] = useState<BundleSelection>(defaultBundleSelection);
  const [impPass, setImpPass] = useState('');
  const [impStrategy, setImpStrategy] = useState<'replace' | 'merge'>('replace');
  const [impFile, setImpFile] = useState<File | null>(null);
  const [previewRep, setPreviewRep] = useState<any>(null);
  const [previewBusy, setPreviewBusy] = useState(false);

  const [pwAction, setPwAction] = useState<{ title: string; description?: string; run: (pw: string) => Promise<void> } | null>(null);

  if (!isAdmin) {
    return (
      <div className="space-y-5">
        <PageHeader title={tr('环境迁移', 'Migration')} subtitle={tr('控制面数据打包导出（.ndbundle）、预检导入与控制面激活', 'Export (.ndbundle), dry-run preview import, and activate control plane')} />
        <Card title={tr('权限受限', 'Access Restricted')}>{tr('环境迁移操作仅限 admin 角色。', 'Migration operations require the admin role.')}</Card>
      </div>
    );
  }

  const doPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!impFile) return;
    setErr('');
    setPreviewBusy(true);
    try {
      const res = await apiUpload(
        '/api/v1/migration/import/preview',
        [
          ['passphrase', impPass],
          ['strategy', impStrategy],
        ],
        impFile,
      );
      setPreviewRep(res.report);
      toast.info(tr('迁移包解析与 Dry-Run 预检完成', 'Bundle parsed and dry-run preview completed'));
    } catch (ex: any) {
      setPreviewRep(null);
      toast.error(ex?.message || tr('迁移预检失败', 'Migration preview failed'));
    } finally {
      setPreviewBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('环境迁移', 'Migration')}
        subtitle={tr('选择控制面、Nomad 和 Vault 数据，导出或恢复 .ndbundle', 'Select control plane, Nomad and Vault data to export or restore as .ndbundle')}
      />

      <ErrorAlert message={err} onClose={() => setErr('')} />

      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-indigo-100 dark:border-indigo-500/30 bg-indigo-50/60 dark:bg-indigo-500/10 p-4 text-xs text-indigo-800 dark:text-indigo-200">
          <span className="font-semibold">{tr('迁移流程：', 'Workflow: ')}</span>
          <span>{tr('1. 导出迁移包（.ndbundle）', '1. Export bundle (.ndbundle)')}</span>
          <span aria-hidden="true">→</span>
          <span>{tr('2. 在新控制面上传并 Dry-Run 预检', '2. Upload & dry-run preview on target')}</span>
          <span aria-hidden="true">→</span>
          <span>{tr('3. 确认还原并激活控制面', '3. Apply restore & activate')}</span>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card title={<span className="flex items-center gap-2"><Download className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />{tr('导出迁移包（.ndbundle）', 'Export Migration Bundle (.ndbundle)')}</span>}>
            <div className="space-y-4 text-xs">
              <BundleSelectionFields value={expSelection} onChange={setExpSelection} />
              {!expPass && <p className="text-amber-700 dark:text-amber-300">{tr('口令留空会导出明文，包内数据可直接读取。', 'A blank passphrase exports a readable plaintext bundle.')}</p>}
              <SecretInput
                label={tr('临时迁移口令（可选，填写则至少 6 位）', 'Migration Passphrase (optional, min 6 chars)')}
                value={expPass}
                onChangeValue={setExpPass}
              />
              <Button
                variant="primary"
                disabled={!expSelection.items.length}
                onClick={() => {
                  if (expPass && expPass.length < 6) {
                    toast.error(tr('迁移口令至少 6 位（或留空不加密）', 'Passphrase must be at least 6 chars (or leave blank)'));
                    return;
                  }
                  setPwAction({
                    title: tr('验证当前密码并导出迁移包', 'Verify Password & Export Bundle'),
                    run: async (pw) => {
                      await apiDownload(
                        '/api/v1/migration/export',
                        {
                          current_password: pw,
                          passphrase: expPass,
                          selection: expSelection,
                        },
                        'nomad-deck.ndbundle',
                      );
                      toast.success(tr('迁移包已导出并开始下载', 'Migration bundle exported and download started'));
                    },
                  });
                }}
              >
                <Download className="h-3.5 w-3.5" />
                <span>{tr('导出 .ndbundle', 'Export .ndbundle')}</span>
              </Button>
            </div>
          </Card>

          <Card
            title={<span className="flex items-center gap-2"><Upload className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />{tr('导入预检与控制面激活', 'Import Preview & Activation')}</span>}
            actions={
              <Button
                size="sm"
                variant="primary"
                onClick={() =>
                  setPwAction({
                    title: tr('激活控制面自动调度与解封', 'Activate Auto-Scheduling & Unseal'),
                    description: tr('请确认旧控制面已下线，避免双活冲突。', 'Confirm the previous control plane is stopped to avoid split-brain conflicts.'),
                    run: async (pw) => {
                      await apiPost('/api/v1/migration/activate', { current_password: pw });
                      toast.success(tr('控制面已激活，定时任务与自动解封已恢复', 'Control plane activated; cron jobs and auto-unseal resumed'));
                    },
                  })
                }
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>{tr('激活控制面', 'Activate Control Plane')}</span>
              </Button>
            }
          >
            <form onSubmit={doPreview} className="space-y-4 text-xs">
              <Select label={tr('还原策略', 'Restore Strategy')} value={impStrategy} onChange={(e) => { setImpStrategy(e.target.value as any); setPreviewRep(null); }}>
                <option value="replace">{tr('replace（覆盖包内所选控制面数据）', 'replace (Replace selected control-plane data)')}</option>
                <option value="merge">{tr('merge（增量合并）', 'merge (Incremental merge)')}</option>
              </Select>
              <SecretInput label={tr('迁移/备份口令（未加密包可留空）', 'Migration/Backup Passphrase (blank if unencrypted)')} value={impPass} onChangeValue={(pass) => { setImpPass(pass); setPreviewRep(null); }} />
              <label className="block space-y-1.5">
                <span className="block font-medium text-slate-700 dark:text-slate-300">{tr('选择 .ndbundle 文件', 'Select .ndbundle File')}</span>
                <input
                  type="file"
                  required
                  accept=".ndbundle"
                  onChange={(e) => {
                    setImpFile(e.target.files?.[0] || null);
                    setPreviewRep(null);
                  }}
                  className="block w-full text-xs"
                />
              </label>
              <Button type="submit" variant="primary" disabled={previewBusy || !impFile}>
                <Upload className="h-3.5 w-3.5" />
                <span>{previewBusy ? tr('正在解析预检...', 'Parsing preview...') : tr('上传并 Dry-Run 预检', 'Upload & Dry-Run Preview')}</span>
              </Button>
            </form>

            {previewRep && (
              <div className="mt-4 space-y-3 border-t border-slate-200 pt-4 text-xs dark:border-slate-800">
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {tr('预检报告', 'Preview Report')}（SHA256: <code className="font-mono">{previewRep.bundle_sha256?.slice(0, 12)}…</code>）
                </div>
                {previewRep.manifest?.tables?.length > 0 && (
                  <section className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-medium text-slate-900 dark:text-slate-100">
                        {tr('控制面数据还原（与工作负载恢复独立执行）', 'Restore Control-Plane Data (independent of workload restore)')}
                      </h3>
                    </div>
                    <div className="text-slate-600 dark:text-slate-300">
                      {tr('导入后可登录账号：', 'Accounts after import: ')}
                      {(previewRep.login_accounts || []).map((a: any) => `${a.username}(${a.role})`).join(isEn ? ', ' : '、')}
                    </div>
                    {(previewRep.warnings?.length > 0 || previewRep.renamed?.length > 0 || previewRep.reused?.length > 0) && (
                      <div className="space-y-1.5 rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
                        {(previewRep.warnings || []).map((w: string, i: number) => (
                          <div key={`w-${i}`}>• {w}</div>
                        ))}
                        {(previewRep.reused || []).map((item: string, i: number) => (
                          <div key={`ru-${i}`}>• {item}</div>
                        ))}
                        {(previewRep.renamed || []).map((item: string, i: number) => (
                          <div key={`rn-${i}`}>• {item}</div>
                        ))}
                      </div>
                    )}
                    <pre className="max-h-48 overflow-auto rounded-xl bg-slate-950 p-3 font-mono text-slate-100">
                      {JSON.stringify(previewRep.tables, null, 2)}
                    </pre>
                    <Button
                      variant="danger"
                      onClick={() =>
                        setPwAction({
                          title: tr(`确认执行 ${previewRep.strategy} 还原`, `Confirm ${previewRep.strategy} Restore`),
                          description: tr('还原后现有会话将全部失效，需重新登录并激活控制面。', 'All active sessions will be invalidated after restore; sign in again and activate the control plane.'),
                          run: async (pw) => {
                            await apiPost('/api/v1/migration/import/apply', {
                              preview_token: previewRep.preview_token,
                              current_password: pw,
                            });
                            window.location.reload();
                          },
                        })
                      }
                    >
                      {tr('还原所选控制面数据', 'Restore selected control-plane data')}
                    </Button>
                  </section>
                )}
                {impFile && previewRep.manifest?.selected_items?.some((item: string) => ['nomad_jobs', 'vault_kv', 'vault_jwt_roles'].includes(item)) && (
                  <WorkloadMigrationPanel key={previewRep.bundle_sha256} file={impFile} passphrase={impPass} items={previewRep.manifest.selected_items} origins={previewRep.workload_origins} />
                )}
              </div>
            )}
          </Card>
        </div>
      </div>

      <PasswordConfirmModal
        open={Boolean(pwAction)}
        title={pwAction?.title || ''}
        description={pwAction?.description}
        onClose={() => setPwAction(null)}
        onConfirm={async (pw) => {
          if (pwAction) await pwAction.run(pw);
        }}
      />
    </div>
  );
}
