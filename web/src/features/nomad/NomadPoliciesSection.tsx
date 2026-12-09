import { Plus } from 'lucide-react';
import { deleteACLPolicy, getACLPolicy, putACLPolicy } from '../../api/nomad.ts';
import { Button, Card, Input } from '../../components/UI';
import { CodeEditor } from '../../components/CodeEditor';
import type { NomadPageState } from './useNomadPage';

/** ACL policy list and editor. */
export function NomadPoliciesSection({ v }: { v: NomadPageState }) {
  const { selectedId, policies, policyTemplates, policyEdit, setPolicyEdit, setErr, toast, askConfirm, loadGovernance, applyPolicyTemplate, isAdmin, tr } = v;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_minmax(0,1fr)] items-start">
      <Card
        title={`ACL Policies (${policies.length})`}
        bodyClassName="p-3"
        actions={
          isAdmin && (
            <Button size="sm" onClick={() => setPolicyEdit({ name: '', description: '', rules: '' })}>
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('新建', 'New')}</span>
            </Button>
          )
        }
      >
        {policies.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-400">{tr('暂无 ACL Policy', 'No ACL Policies')}</div>
        ) : (
          <div className="space-y-1 text-xs">
            {policies.map((p) => {
              const active = policyEdit.name === p.name;
              return (
                <button
                  key={p.name}
                  type="button"
                  onClick={() =>
                    void getACLPolicy(selectedId, p.name)
                      .then((r) =>
                        setPolicyEdit({
                          name: p.name,
                          description: r.policy?.description || p.description || '',
                          rules: r.policy?.rules || '',
                          editingName: p.name,
                        }),
                      )
                      .catch((ex) => setErr(ex.message))
                  }
                  className={`flex w-full flex-col items-start rounded-lg px-3 py-2 text-left transition ${
                    active
                      ? 'bg-indigo-50 font-semibold text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  <span className="w-full truncate font-mono">{p.name}</span>
                  {p.description && (
                    <span className="mt-0.5 w-full truncate text-[11px] font-normal text-slate-500 dark:text-slate-400">
                      {p.description}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </Card>

      <Card
        title={policyEdit.editingName ? tr(`编辑 Policy：${policyEdit.editingName}`, `Edit Policy: ${policyEdit.editingName}`) : tr('新建 ACL Policy', 'New ACL Policy')}
        description={tr('可点选下方常用参考模板快速填入，或直接编写 Nomad HCL 权限规则（供 ACL Role 或 Client Token 关联使用）', 'Start from a common template below or write Nomad HCL policy rules (bound to ACL Roles or Client Tokens)')}
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label={tr('Policy 名称', 'Policy Name')}
              disabled={!isAdmin}
              placeholder={tr('例：readonly-operator', 'e.g. readonly-operator')}
              value={policyEdit.name}
              onChange={(e) => setPolicyEdit({ ...policyEdit, name: e.target.value })}
            />
            <Input
              label={tr('说明（可选）', 'Description (optional)')}
              disabled={!isAdmin}
              placeholder={tr('例：全局只读运维策略', 'e.g. Read-only operator policy')}
              value={policyEdit.description}
              onChange={(e) => setPolicyEdit({ ...policyEdit, description: e.target.value })}
            />
          </div>
          {isAdmin && policyTemplates.length > 0 && (
            <div className="space-y-1.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-2.5 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  {tr('常用参考模板（点击填入，可继续按需微调）：', 'Reference Templates (click to fill, then customize):')}
                </span>
                {policyEdit.rules.trim() && (
                  <button
                    type="button"
                    onClick={() => setPolicyEdit((prev) => ({ ...prev, rules: '' }))}
                    className="text-[11px] text-slate-500 hover:text-rose-600 hover:underline dark:text-slate-400 dark:hover:text-rose-400"
                  >
                    {tr('清空规则', 'Clear Rules')}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {policyTemplates.map((tpl) => {
                  const activeTpl = policyEdit.rules.trim() === tpl.rules.trim();
                  const tplDesc = tr(tpl.description, tpl.description_en || tpl.description);
                  return (
                    <button
                      key={tpl.name}
                      type="button"
                      title={tplDesc}
                      onClick={() => void applyPolicyTemplate(tpl)}
                      className={`rounded-md border px-2 py-1 text-[11px] transition ${
                        activeTpl
                          ? 'border-indigo-500 bg-indigo-50 font-medium text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/20 dark:text-indigo-200'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-indigo-500 dark:hover:text-indigo-300'
                      }`}
                    >
                      {tr(tpl.label, tpl.label_en || tpl.label)}
                    </button>
                  );
                })}
              </div>
              {(() => {
                const matched = policyTemplates.find((tpl) => tpl.rules.trim() === policyEdit.rules.trim());
                if (!matched) return null;
                return (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {tr(matched.description, matched.description_en || matched.description)}
                  </p>
                );
              })()}
            </div>
          )}
          <CodeEditor value={policyEdit.rules} onChange={(v) => setPolicyEdit({ ...policyEdit, rules: v })} readOnly={!isAdmin} height="260px" />
          {isAdmin && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <Button
                variant="danger-outline"
                disabled={!policyEdit.name.trim() || !policies.some((p) => p.name === policyEdit.name.trim())}
                onClick={async () => {
                  const name = policyEdit.name.trim();
                  if (!name) return;
                  if (!(await askConfirm(tr(`确认删除 ACL Policy「${name}」吗？`, `Delete ACL Policy "${name}"?`), { title: tr('删除 Policy', 'Delete Policy'), confirmText: tr('确认删除', 'Delete'), danger: true }))) return;
                  void deleteACLPolicy(selectedId, name)
                    .then(() => {
                      setPolicyEdit({ name: '', description: '', rules: '' });
                      toast.success(tr('Policy 已删除', 'Policy deleted'));
                      return loadGovernance();
                    })
                    .catch((ex) => setErr(ex.message));
                }}
              >
                {tr('删除 Policy', 'Delete Policy')}
              </Button>
              <Button
                variant="primary"
                disabled={!policyEdit.name.trim()}
                onClick={() => {
                  const name = policyEdit.name.trim();
                  if (!name) return;
                  void putACLPolicy(selectedId, name, {
                    description: policyEdit.description.trim(),
                    rules: policyEdit.rules,
                  })
                    .then(() => {
                      setPolicyEdit((prev) => ({ ...prev, name, editingName: name }));
                      toast.success(tr('Policy 已保存', 'Policy saved'));
                      return loadGovernance();
                    })
                    .catch((ex) => setErr(ex.message));
                }}
              >
                {tr('保存 Policy', 'Save Policy')}
              </Button>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
