import { Copy } from 'lucide-react';
import { Link } from 'react-router-dom';
import { copyText } from '../../lib/clipboard';
import { buildTaskVaultSnippet, parseKVPath } from '../../lib/vaultHelpers';
import { Button, Input, Modal, Select } from '../../components/UI';
import { CodeEditor } from '../../components/CodeEditor';
import type { JobComposerState } from './useJobComposer';

/** Insert a Vault secret template into a task. */
export function VaultSecretWizardModal({ c }: { c: JobComposerState }) {
  const { namespace, vaultRoles, vaultIntegrations, showVaultWizard, setShowVaultWizard, vaultWizardBusy, vaultWizard, setVaultWizard, toast, vaultRoleListId, insertVaultIntoJob, locale, tr } = c;
  return (
    <Modal open={showVaultWizard} title={tr('插入 Vault 密钥读取模板', 'Insert Vault Secret Template')} onClose={() => setShowVaultWizard(false)} wide>
      {(() => {
        const parsed = parseKVPath(vaultWizard.secretPath, 'secret', locale);
        const keys = vaultWizard.keys
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const snippet = buildTaskVaultSnippet({
          role: vaultWizard.role,
          secretPath: vaultWizard.secretPath,
          keys,
          mode: vaultWizard.mode,
          fileName: vaultWizard.fileName,
          envVarName: vaultWizard.envVarName,
        });
        const pickedRole = vaultRoles.find((r) => r.role === vaultWizard.role);
        return (
          <div className="space-y-3 text-xs">
            {vaultIntegrations.length === 0 ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
                {tr('当前 Nomad 集群尚未创建 Nomad-Vault 联动。可先前往 ', 'No Nomad-Vault integration configured for this cluster yet. Visit ')}
                <Link to="/integrations" className="font-semibold underline">
                  {tr('集群联动', 'Integrations')}
                </Link>
                {tr(' 创建并应用。', ' to create and apply one.')}
              </div>
            ) : vaultIntegrations.some((ig) => ig.status !== 'applied') ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
                {tr('检测到联动尚未应用生效，请记得在 ', 'Integration is not applied yet. Remember to click "Apply" in ')}
                <Link to="/integrations" className="font-semibold underline">
                  {tr('集群联动', 'Integrations')}
                </Link>
                {tr(' 点击「应用联动」后再运行 Job。', ' before running this Job.')}
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Input
                  label={tr('Vault Role 名称', 'Vault Role Name')}
                  list={vaultRoleListId}
                  value={vaultWizard.role}
                  onChange={(e) => {
                    const val = e.target.value;
                    const matched = vaultRoles.find((r) => r.role === val);
                    setVaultWizard((prev) => ({
                      ...prev,
                      role: val,
                      secretPath: matched?.secret_paths?.[0] || prev.secretPath,
                    }));
                  }}
                  placeholder={tr('例：postgres', 'e.g. postgres')}
                />
                <datalist id={vaultRoleListId}>
                  {vaultRoles.map((r) => (
                    <option key={r.role} value={r.role} />
                  ))}
                </datalist>
                {pickedRole && (
                  <p className="text-[11px] text-slate-500">
                    {tr('状态：', 'Status: ')}
                    {pickedRole.status === 'applied' ? tr('已应用', 'Applied') : tr('草稿（待应用）', 'Draft (Pending)')}
                    {tr(' · 允许 Namespace：', ' · Allowed Namespace: ')}
                    <code className="font-mono">{pickedRole.namespace || 'default'}</code>
                  </p>
                )}
              </div>
              <Input
                label={tr('Secret 路径（自动补全 /data/）', 'Secret Path (auto /data/)')}
                value={vaultWizard.secretPath}
                onChange={(e) => setVaultWizard((prev) => ({ ...prev, secretPath: e.target.value }))}
                placeholder={tr('例：secret/apps/postgres', 'e.g. secret/apps/postgres')}
                hint={tr(`模板读取路径：${parsed.templatePath || 'secret/data/apps/demo'}`, `Template path: ${parsed.templatePath || 'secret/data/apps/demo'}`)}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Select
                label={tr('密钥注入方式', 'Secret Injection Mode')}
                value={vaultWizard.mode}
                onChange={(e) => setVaultWizard((prev) => ({ ...prev, mode: e.target.value as 'env' | 'file' }))}
              >
                <option value="env">{tr('注入为容器环境变量（env = true）', 'Container environment variables (env = true)')}</option>
                <option value="file">{tr('挂载为 0600 密码文件（/secrets/xxx）', 'Mount as 0600 secret file (/secrets/xxx)')}</option>
              </Select>
              <Input
                label={
                  vaultWizard.mode === 'file'
                    ? tr('提取字段名（留空则写入完整 JSON）', 'Secret key (leave blank for full JSON)')
                    : tr('提取字段名（逗号分隔，留空则注入全部字段）', 'Secret keys (comma-separated, blank for all)')
                }
                value={vaultWizard.keys}
                onChange={(e) => setVaultWizard((prev) => ({ ...prev, keys: e.target.value }))}
                placeholder={vaultWizard.mode === 'file' ? tr('例：password', 'e.g. password') : tr('例：username, password', 'e.g. username, password')}
              />
            </div>

            {vaultWizard.mode === 'file' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  label={tr('容器内密码文件名（/secrets/ 下）', 'Secret filename in container (/secrets/)')}
                  value={vaultWizard.fileName}
                  onChange={(e) => setVaultWizard((prev) => ({ ...prev, fileName: e.target.value }))}
                />
                <Input
                  label={tr('指向该文件的环境变量名', 'Env var pointing to file')}
                  value={vaultWizard.envVarName}
                  onChange={(e) => setVaultWizard((prev) => ({ ...prev, envVarName: e.target.value }))}
                />
              </div>
            )}

            <div>
              <div className="mb-1 font-semibold text-slate-700 dark:text-slate-200">{tr('生成代码预览（放入 task 块内）', 'Generated HCL Preview (inside task block)')}</div>
              <CodeEditor value={snippet} readOnly height="200px" />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                size="sm"
                onClick={() =>
                  void copyText(snippet)
                    .then(() => toast.success(tr('已复制代码片段', 'Snippet copied')))
                    .catch((ex) => toast.error(ex.message))
                }
              >
                <Copy className="h-3.5 w-3.5" />
                <span>{tr('仅复制片段', 'Copy Snippet')}</span>
              </Button>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => setShowVaultWizard(false)}>
                  {tr('取消', 'Cancel')}
                </Button>
                <Button size="sm" variant="primary" loading={vaultWizardBusy} onClick={() => void insertVaultIntoJob()}>
                  {tr('插入当前 Job 第一个 Task', 'Insert into First Task')}
                </Button>
              </div>
            </div>
          </div>
        );
      })()}
    </Modal>
  );
}
