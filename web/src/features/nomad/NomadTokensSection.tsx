import { KeyRound, Plus } from 'lucide-react';
import { revokeACLToken } from '../../api/nomad.ts';
import { Badge, Button, Card, EmptyState } from '../../components/ui';
import type { NomadPageState } from './useNomadPage';

/** ACL tokens and roles. */
export function NomadTokensSection({ v }: { v: NomadPageState }) {
  const { selectedId, setTokenModal, policies, tokens, roles, setRoleEdit, setRevealedToken, setErr, toast, askConfirm, loadGovernance, handleRevealAclToken, isAdmin, tr } = v;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card
        title={`ACL Tokens (${tokens.length})`}
        description={tr('签发、查看与吊销 Nomad API 访问令牌', 'Issue, reveal, and revoke Nomad API access tokens')}
        actions={
          isAdmin && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                setErr('');
                setTokenModal({ name: '', policies: [], roles: [], ttl: '' });
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('签发 Client Token', 'Issue Client Token')}</span>
            </Button>
          )
        }
      >
        {tokens.length === 0 ? (
          <EmptyState title={tr('暂无 ACL Token', 'No ACL Tokens')} />
        ) : (
          <div className="space-y-2 text-xs">
            {tokens.map((tk) => (
              <div
                key={tk.accessor_id}
                className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/50 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/30"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">{tk.name || 'unnamed'}</span>
                    {tk.type && <Badge tone={tk.type === 'management' ? 'amber' : 'neutral'}>{tk.type}</Badge>}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                    Accessor: {(tk.accessor_id || '').slice(0, 12)}
                    {Array.isArray(tk.policies) && tk.policies.length > 0 ? ` · ${tk.policies.join(', ')}` : ''}
                    {Array.isArray(tk.roles) && tk.roles.length > 0 ? ` · Roles: ${tk.roles.join(', ')}` : ''}
                  </div>
                </div>
                {isAdmin && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      onClick={() => handleRevealAclToken(tk)}
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>{tr('查看 Secret', 'Reveal Secret')}</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="danger-outline"
                      onClick={async () => {
                        if (!(await askConfirm(tr(`确认吊销 ACL Token「${tk.name}」吗？`, `Revoke ACL Token "${tk.name}"?`), { title: tr('吊销 Token', 'Revoke Token'), confirmText: tr('确认吊销', 'Revoke'), danger: true }))) return;
                        void revokeACLToken(selectedId, tk.accessor_id)
                          .then(() => {
                            setRevealedToken((prev) => (prev?.accessor_id === tk.accessor_id ? null : prev));
                            toast.success(tr('Token 已吊销', 'Token revoked'));
                            return loadGovernance();
                          })
                          .catch((ex) => setErr(ex.message));
                      }}
                    >
                      {tr('吊销', 'Revoke')}
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card
        title={`ACL Roles (${roles.length})`}
        description={tr('将多个 ACL Policy 聚合为可复用角色', 'Bundle multiple ACL Policies into reusable roles')}
        actions={
          isAdmin && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                setErr('');
                setRoleEdit({ id: '', name: '', description: '', policies: [] });
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('新建 ACL Role', 'New ACL Role')}</span>
            </Button>
          )
        }
      >
        {roles.length === 0 ? (
          <EmptyState title={tr('暂无 ACL Role', 'No ACL Roles')} description={tr('可创建 Role 绑定一组 Policy，便于向团队或自动化工具统一授权。', 'Create roles that bind a set of policies for streamlined team or automation access.')} />
        ) : (
          <div className="space-y-2 text-xs">
            {roles.map((role) => (
              <div
                key={role.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/50 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/30"
              >
                <div className="min-w-0">
                  <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">{role.name}</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {(role.policies || []).length > 0 ? (
                      role.policies.map((p: string) => <Badge key={p} tone="blue">{p}</Badge>)
                    ) : (
                      <span className="text-[11px] text-slate-400">{tr('未关联 Policy', 'No linked policies')}</span>
                    )}
                  </div>
                </div>
                {isAdmin && (
                  <Button
                    size="sm"
                    onClick={() =>
                      setRoleEdit({
                        id: role.id,
                        name: role.name,
                        description: role.description || '',
                        policies: role.policies || [],
                      })
                    }
                  >
                    {tr('编辑', 'Edit')}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
