import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { putVaultPolicy, deleteVaultPolicy } from '../../api/vault.ts';
import { CodeEditor } from '../../components/CodeEditor';
import { Button, Card, Input, Select } from '../../components/ui';
import type { VaultPageState } from './useVaultPage';

/** ACL policy list and HCL editor. */
export function VaultPoliciesCard({ v }: { v: VaultPageState }) {
  const { selectedId, policies, selectedPolicy, setSelectedPolicy, policyIsNew, setPolicyIsNew, policyLoading, policyEdit, setPolicyEdit, setErr, toast, askConfirm, selectPolicy, startNewPolicy, loadManage, isAdmin, tr } = v;
  return (
    <Card
      title={tr('ACL Policies（权限规则）', 'ACL Policies')}
      description={tr('选择左侧策略查看或编辑 HCL 规则；由「集群联动」自动维护的策略建议在联动页面修改。', 'Select a policy to inspect or edit HCL rules. Policies managed by Integrations should be edited there.')}
      actions={
        isAdmin && (
          <Button size="sm" variant={policyIsNew ? 'primary' : 'secondary'} onClick={startNewPolicy}>
            <Plus className="h-3.5 w-3.5" />
            <span>{tr('新建 Policy', 'New Policy')}</span>
          </Button>
        )
      }
    >
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[260px_minmax(0,1fr)] text-xs">
        <div className="space-y-1.5 rounded-xl border border-slate-200/80 bg-slate-50/50 p-2.5 dark:border-slate-800 dark:bg-slate-950/40 max-h-[440px] overflow-y-auto">
          {policies.length === 0 ? (
            <p className="px-2 py-4 text-center text-[11px] text-slate-500">{tr('暂无 Policy，可点击右上角新建。', 'No policies yet. Click "New Policy" above.')}</p>
          ) : (
            policies.map((p) => {
              const active = !policyIsNew && selectedPolicy === p;
              const isBuiltin = ['root', 'default', 'nomad-deck-admin'].includes(p);
              const isManaged = p.startsWith('nomad-') && !isBuiltin;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => void selectPolicy(p)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition ${
                    active
                      ? 'bg-indigo-50 text-indigo-800 ring-1 ring-indigo-300 dark:bg-indigo-500/20 dark:text-indigo-100 dark:ring-indigo-500/40'
                      : 'text-slate-700 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-800/80'
                  }`}
                >
                  <span className="font-mono truncate">{p}</span>
                  {isBuiltin && (
                    <span className="shrink-0 rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                      {tr('内置', 'Built-in')}
                    </span>
                  )}
                  {isManaged && (
                    <span className="shrink-0 rounded bg-indigo-100/90 px-1.5 py-0.5 text-[10px] text-indigo-700 dark:bg-indigo-500/25 dark:text-indigo-200">
                      {tr('联动', 'Managed')}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="space-y-3 min-w-0">
          {!policyIsNew && selectedPolicy.startsWith('nomad-') && selectedPolicy !== 'nomad-deck-admin' && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2.5 text-[11px] text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-950/30 dark:text-indigo-200">
              {tr(
                <>该策略由「集群联动」自动生成并维护，建议前往 <Link to="/integrations" className="font-semibold underline">集群联动</Link> 修改对应的 Role；在此手动改动会在下次「应用联动」时被覆盖。</>,
                <>This policy is managed by <Link to="/integrations" className="font-semibold underline">Integrations</Link>. Edit the corresponding Role there; manual changes here will be overwritten on the next Apply.</>,
              )}
            </div>
          )}
          {!policyIsNew && selectedPolicy === 'root' && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
              {tr(
                <><code className="font-mono">root</code> 为 Vault 内置最高权限策略，不可修改或删除。</>,
                <><code className="font-mono">root</code> is Vault&apos;s built-in superuser policy and cannot be modified or deleted.</>,
              )}
            </div>
          )}

          <Input
            label={policyIsNew ? tr('新建 Policy 名称', 'New Policy Name') : tr('Policy 名称', 'Policy Name')}
            placeholder={tr('例：app-readonly', 'e.g. app-readonly')}
            disabled={!policyIsNew && Boolean(selectedPolicy)}
            hint={
              policyIsNew
                ? tr('填写英文名称后，在下方编写 HCL 权限规则并点击「保存 Policy」。', 'Enter a policy name, write HCL rules below, and click "Save Policy".')
                : selectedPolicy
                  ? tr('当前正在编辑左侧选中的 Policy；如需新增，请点右上角「新建 Policy」。', 'Editing selected policy; click "New Policy" above to create one.')
                  : tr('请在左侧选择任意 Policy，或点右上角「新建 Policy」。', 'Select a policy on the left or click "New Policy".')
            }
            value={policyEdit.name}
            onChange={(e) => setPolicyEdit({ ...policyEdit, name: e.target.value })}
          />
          <CodeEditor
            label={policyLoading ? tr('正在加载规则内容…', 'Loading policy rules...') : tr('Policy 规则（HCL）', 'Policy Rules (HCL)')}
            value={policyEdit.rules}
            onChange={(v) => setPolicyEdit({ ...policyEdit, rules: v })}
            readOnly={!isAdmin || (!policyIsNew && selectedPolicy === 'root')}
            height="260px"
          />
          {isAdmin && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                disabled={!policyEdit.name.trim() || (!policyIsNew && selectedPolicy === 'root') || policyLoading}
                title={!policyEdit.name.trim() ? tr('请先选择已有 Policy 或点击「新建 Policy」输入名称', 'Select a policy or click "New Policy" first') : undefined}
                onClick={() => {
                  const targetName = policyEdit.name.trim();
                  if (!targetName) return;
                  void putVaultPolicy(selectedId, targetName, policyEdit.rules)
                    .then(async () => {
                      toast.success(tr(`Policy「${targetName}」已保存`, `Policy "${targetName}" saved`));
                      setPolicyIsNew(false);
                      setSelectedPolicy(targetName);
                      await loadManage();
                    })
                    .catch((ex) => setErr(ex.message));
                }}
              >
                {tr('保存 Policy', 'Save Policy')}
              </Button>
              {!policyIsNew && selectedPolicy && !['root', 'default', 'nomad-deck-admin'].includes(selectedPolicy) && (
                <Button
                  variant="danger-outline"
                  onClick={async () => {
                    if (!(await askConfirm(tr(`确认删除 Policy「${selectedPolicy}」吗？`, `Delete policy "${selectedPolicy}"?`), { title: tr('删除 Policy', 'Delete Policy'), confirmText: tr('确认删除', 'Delete'), danger: true }))) return;
                    void deleteVaultPolicy(selectedId, selectedPolicy)
                      .then(() => {
                        setPolicyEdit({ name: '', rules: '' });
                        setSelectedPolicy('');
                        toast.success(tr('Policy 已删除', 'Policy deleted'));
                        return loadManage();
                      })
                      .catch((ex) => setErr(ex.message));
                  }}
                >
                  {tr('删除 Policy', 'Delete Policy')}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}
