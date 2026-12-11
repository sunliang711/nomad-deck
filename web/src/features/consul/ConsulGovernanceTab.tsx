import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import {
  createConsulToken,
  deleteConsulIntention,
  deleteConsulPolicy,
  deleteConsulRole,
  deleteConsulToken,
  getConsulPolicy,
  listConsulIntentions,
  listConsulPolicies,
  listConsulRoles,
  listConsulTokens,
  putConsulIntention,
  putConsulPolicy,
  putConsulRole,
  type ConsulACLPolicy,
  type ConsulACLRole,
  type ConsulACLToken,
  type ConsulIntention,
} from '../../api/consul.ts';
import { CodeEditor } from '../../components/CodeEditor';
import { Badge, Button, Card, EmptyState, ErrorAlert, Input, MaskedSecret, Modal, SectionTabs, Select } from '../../components/ui';
import type { ConsulPageState } from './useConsulPage';

export function ConsulGovernanceTab({ c }: { c: ConsulPageState }) {
  const { selectedId, cluster, isAdmin, askConfirm, toast, tr } = c;
  const [sub, setSub] = useState<'intentions' | 'policies' | 'roles' | 'tokens'>('intentions');
  const [intentions, setIntentions] = useState<ConsulIntention[]>([]);
  const [policies, setPolicies] = useState<ConsulACLPolicy[]>([]);
  const [roles, setRoles] = useState<ConsulACLRole[]>([]);
  const [tokens, setTokens] = useState<ConsulACLToken[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const [intentForm, setIntentForm] = useState<{ source: string; dest: string; action: 'allow' | 'deny'; desc: string }>({
    source: '',
    dest: '',
    action: 'allow',
    desc: '',
  });
  const [policyForm, setPolicyForm] = useState({ name: '', desc: '', rules: 'key_prefix "apps/" {\n  policy = "read"\n}' });
  const [roleForm, setRoleForm] = useState({ name: '', desc: '', policiesText: '' });
  const [tokenForm, setTokenForm] = useState({ desc: '', policiesText: '', rolesText: '' });
  const [createdToken, setCreatedToken] = useState('');

  const reload = useCallback(async () => {
    if (!selectedId || cluster?.init_state !== 'initialized') return;
    setBusy(true);
    setErr('');
    try {
      const [ir, pr, rr, trRes] = await Promise.all([
        listConsulIntentions(selectedId).catch(() => ({ intentions: [] })),
        listConsulPolicies(selectedId).catch(() => ({ policies: [] })),
        listConsulRoles(selectedId).catch(() => ({ roles: [] })),
        listConsulTokens(selectedId).catch(() => ({ tokens: [] })),
      ]);
      setIntentions(ir.intentions || []);
      setPolicies(pr.policies || []);
      setRoles(rr.roles || []);
      setTokens(trRes.tokens || []);
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : tr('加载 Consul 治理配置失败', 'Failed to load Consul governance data'));
    } finally {
      setBusy(false);
    }
  }, [selectedId, cluster?.init_state, tr]);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (cluster?.init_state !== 'initialized') {
    return (
      <Card>
        <EmptyState title={tr('集群尚未部署完成', 'Cluster Not Initialized')} description={tr('部署并初始化 Consul 集群后即可管理 Connect Intentions 与 ACL。', 'Deploy and initialize Consul first.')} />
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTabs
          variant="underline"
          tabs={[
            { id: 'intentions', label: tr('Connect Intentions (服务网格授权)', 'Connect Intentions'), badge: intentions.length },
            { id: 'policies', label: 'ACL Policies', badge: policies.length },
            { id: 'roles', label: 'ACL Roles', badge: roles.length },
            { id: 'tokens', label: 'ACL Tokens', badge: tokens.length },
          ]}
          active={sub}
          onChange={(id) => setSub(id as typeof sub)}
        />
        <Button size="sm" loading={busy} onClick={() => void reload()}>
          <RefreshCw className="h-3.5 w-3.5" />
          <span>{tr('刷新', 'Refresh')}</span>
        </Button>
      </div>

      <ErrorAlert message={err} onClose={() => setErr('')} />

      {sub === 'intentions' && (
        <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
          <Card title={tr('Connect 服务间访问控制（Intentions）', 'Service Intentions')}>
            <div className="space-y-2 text-xs">
              {intentions.length === 0 && <p className="py-4 text-center text-slate-500">{tr('暂无 Intention 规则（ACL default_policy=deny 下默认阻止未显式放行的 Connect 服务通信）', 'No Intentions defined (default deny under ACL default_policy=deny)')}</p>}
              {intentions.map((it) => (
                <div key={`${it.SourceName}->${it.DestinationName}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 font-mono font-semibold">
                      <span>{it.SourceName}</span>
                      <span className="text-slate-400">→</span>
                      <span>{it.DestinationName}</span>
                      <Badge tone={it.Action === 'allow' ? 'green' : 'red'}>{it.Action}</Badge>
                    </div>
                    {it.Description && <div className="text-[11px] text-slate-500">{it.Description}</div>}
                  </div>
                  {isAdmin && (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async () => {
                        const ok = await askConfirm(tr(`删除 ${it.SourceName} → ${it.DestinationName} Intention？`, `Delete Intention ${it.SourceName} -> ${it.DestinationName}?`), { title: tr('删除 Intention', 'Delete Intention'), danger: true });
                        if (!ok) return;
                        await deleteConsulIntention(selectedId, it.SourceName, it.DestinationName);
                        toast.success(tr('已删除 Intention', 'Intention deleted'));
                        await reload();
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </Card>

          {isAdmin && (
            <Card title={tr('新建 / 更新 Intention', 'Create / Update Intention')}>
              <form
                className="space-y-3 text-xs"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setErr('');
                  try {
                    await putConsulIntention(selectedId, {
                      SourceName: intentForm.source.trim(),
                      DestinationName: intentForm.dest.trim(),
                      Action: intentForm.action,
                      Description: intentForm.desc.trim(),
                    });
                    toast.success(tr('Intention 已保存', 'Intention saved'));
                    setIntentForm({ source: '', dest: '', action: 'allow', desc: '' });
                    await reload();
                  } catch (ex: unknown) {
                    setErr(ex instanceof Error ? ex.message : tr('保存 Intention 失败', 'Failed to save Intention'));
                  }
                }}
              >
                <Input label={tr('源服务名（或 *）', 'Source Service (or *)')} required placeholder={tr('例：demo-frontend', 'e.g. demo-frontend')} value={intentForm.source} onChange={(e) => setIntentForm({ ...intentForm, source: e.target.value })} />
                <Input label={tr('目标服务名（或 *）', 'Destination Service (or *)')} required placeholder={tr('例：demo-backend', 'e.g. demo-backend')} value={intentForm.dest} onChange={(e) => setIntentForm({ ...intentForm, dest: e.target.value })} />
                <Select label={tr('动作', 'Action')} value={intentForm.action} onChange={(e) => setIntentForm({ ...intentForm, action: e.target.value as 'allow' | 'deny' })}>
                  <option value="allow">allow · {tr('允许通过 mTLS 调用', 'Allow Connect traffic')}</option>
                  <option value="deny">deny · {tr('显式拒绝', 'Explicitly deny')}</option>
                </Select>
                <Input label={tr('说明（可选）', 'Description (optional)')} value={intentForm.desc} onChange={(e) => setIntentForm({ ...intentForm, desc: e.target.value })} />
                <Button type="submit" variant="primary" className="w-full">{tr('保存 Intention 规则', 'Save Intention')}</Button>
              </form>
            </Card>
          )}
        </div>
      )}

      {sub === 'policies' && (
        <div className="grid gap-4 lg:grid-cols-[1fr_420px]">
          <Card title="ACL Policies">
            <div className="space-y-1.5 text-xs">
              {policies.map((p) => (
                <div key={p.Name} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 p-2.5 dark:border-slate-700">
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await getConsulPolicy(selectedId, p.Name);
                      setPolicyForm({ name: res.policy.Name, desc: res.policy.Description || '', rules: res.policy.Rules || '' });
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="font-mono font-semibold text-indigo-600 dark:text-indigo-300">{p.Name}</div>
                    {p.Description && <div className="text-[11px] text-slate-500 truncate">{p.Description}</div>}
                  </button>
                  {isAdmin && p.Name !== 'global-management' && (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async () => {
                        const ok = await askConfirm(tr(`删除 ACL Policy「${p.Name}」？`, `Delete Policy "${p.Name}"?`), { title: tr('删除 Policy', 'Delete Policy'), danger: true });
                        if (!ok) return;
                        await deleteConsulPolicy(selectedId, p.Name);
                        toast.success(tr('已删除 Policy', 'Policy deleted'));
                        await reload();
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </Card>

          {isAdmin && (
            <Card title={tr('创建 / 编辑 Policy', 'Create / Edit Policy')}>
              <form
                className="space-y-3 text-xs"
                onSubmit={async (e) => {
                  e.preventDefault();
                  await putConsulPolicy(selectedId, policyForm.name.trim(), { description: policyForm.desc.trim(), rules: policyForm.rules });
                  toast.success(tr('Policy 已保存', 'Policy saved'));
                  await reload();
                }}
              >
                <Input label={tr('Policy 名称', 'Policy Name')} required placeholder={tr('例：app-read', 'e.g. app-read')} value={policyForm.name} onChange={(e) => setPolicyForm({ ...policyForm, name: e.target.value })} />
                <Input label={tr('描述（可选）', 'Description (optional)')} value={policyForm.desc} onChange={(e) => setPolicyForm({ ...policyForm, desc: e.target.value })} />
                <CodeEditor value={policyForm.rules} onChange={(rules: string) => setPolicyForm({ ...policyForm, rules })} height="180px" />
                <Button type="submit" variant="primary" className="w-full">{tr('保存 Policy', 'Save Policy')}</Button>
              </form>
            </Card>
          )}
        </div>
      )}

      {sub === 'roles' && (
        <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
          <Card title="ACL Roles">
            <div className="space-y-2 text-xs">
              {roles.length === 0 && <p className="py-4 text-center text-slate-500">{tr('暂无 ACL Role', 'No ACL roles')}</p>}
              {roles.map((r) => (
                <div key={r.ID || r.Name} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 p-2.5 dark:border-slate-700">
                  <div>
                    <div className="font-mono font-semibold">{r.Name}</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {(r.Policies || []).map((p) => (
                        <Badge key={p.Name || p.ID}>{p.Name || p.ID}</Badge>
                      ))}
                    </div>
                  </div>
                  {isAdmin && r.ID && (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async () => {
                        await deleteConsulRole(selectedId, r.ID!);
                        toast.success(tr('已删除 Role', 'Role deleted'));
                        await reload();
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </Card>
          {isAdmin && (
            <Card title={tr('新建 Role', 'Create Role')}>
              <form
                className="space-y-3 text-xs"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const pols = roleForm.policiesText.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean).map((Name) => ({ Name }));
                  await putConsulRole(selectedId, undefined, { Name: roleForm.name.trim(), Description: roleForm.desc.trim(), Policies: pols });
                  toast.success(tr('Role 已创建', 'Role created'));
                  setRoleForm({ name: '', desc: '', policiesText: '' });
                  await reload();
                }}
              >
                <Input label={tr('Role 名称', 'Role Name')} required value={roleForm.name} onChange={(e) => setRoleForm({ ...roleForm, name: e.target.value })} />
                <Input label={tr('关联 Policies（逗号分隔）', 'Policies (comma separated)')} placeholder={tr('例：app-read', 'e.g. app-read')} value={roleForm.policiesText} onChange={(e) => setRoleForm({ ...roleForm, policiesText: e.target.value })} />
                <Input label={tr('描述（可选）', 'Description (optional)')} value={roleForm.desc} onChange={(e) => setRoleForm({ ...roleForm, desc: e.target.value })} />
                <Button type="submit" variant="primary" className="w-full">{tr('创建 Role', 'Create Role')}</Button>
              </form>
            </Card>
          )}
        </div>
      )}

      {sub === 'tokens' && (
        <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
          <Card title="ACL Tokens">
            <div className="space-y-2 text-xs">
              {tokens.map((t) => (
                <div key={t.AccessorID} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 p-2.5 dark:border-slate-700">
                  <div className="min-w-0">
                    <div className="font-mono text-[11px] font-semibold truncate">{t.AccessorID}</div>
                    <div className="text-[11px] text-slate-500">{t.Description || '-'}</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {(t.Policies || []).map((p) => (
                        <Badge key={p.Name || p.ID}>{p.Name || p.ID}</Badge>
                      ))}
                      {(t.Roles || []).map((r) => (
                        <Badge key={r.Name || r.ID} tone="blue">{r.Name || r.ID}</Badge>
                      ))}
                    </div>
                  </div>
                  {isAdmin && t.AccessorID && t.AccessorID !== '00000000-0000-0000-0000-000000000002' && (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async () => {
                        await deleteConsulToken(selectedId, t.AccessorID!);
                        toast.success(tr('Token 已吊销', 'Token deleted'));
                        await reload();
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </Card>

          {isAdmin && (
            <Card title={tr('签发新 Token', 'Create Token')}>
              <form
                className="space-y-3 text-xs"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const pols = tokenForm.policiesText.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean).map((Name) => ({ Name }));
                  const rls = tokenForm.rolesText.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean).map((Name) => ({ Name }));
                  const res = await createConsulToken(selectedId, { Description: tokenForm.desc.trim(), Policies: pols, Roles: rls });
                  setCreatedToken(res.token.SecretID || '');
                  setTokenForm({ desc: '', policiesText: '', rolesText: '' });
                  await reload();
                }}
              >
                <Input label={tr('描述', 'Description')} required placeholder={tr('例：ci-readonly', 'e.g. ci-readonly')} value={tokenForm.desc} onChange={(e) => setTokenForm({ ...tokenForm, desc: e.target.value })} />
                <Input label={tr('Policies（逗号分隔）', 'Policies (comma separated)')} value={tokenForm.policiesText} onChange={(e) => setTokenForm({ ...tokenForm, policiesText: e.target.value })} />
                <Input label={tr('Roles（逗号分隔）', 'Roles (comma separated)')} value={tokenForm.rolesText} onChange={(e) => setTokenForm({ ...tokenForm, rolesText: e.target.value })} />
                <Button type="submit" variant="primary" className="w-full">{tr('签发 Token', 'Issue Token')}</Button>
              </form>
            </Card>
          )}
        </div>
      )}

      <Modal open={Boolean(createdToken)} title={tr('Consul ACL Token（仅显示一次）', 'Consul ACL Token (Shown Once)')} onClose={() => setCreatedToken('')}>
        <div className="space-y-4 text-xs">
          <MaskedSecret value={createdToken} label="SecretID:" />
          <div className="flex justify-end">
            <Button variant="primary" onClick={() => setCreatedToken('')}>{tr('已复制，关闭', 'Done')}</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
