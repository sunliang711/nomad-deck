import { Plus } from 'lucide-react';
import { disableVaultAuth } from '../../api/vault.ts';
import { Badge, Button, Card, EmptyState } from '../../components/UI';
import type { VaultPageState } from './useVaultPage';

/** Enabled auth methods. */
export function VaultAuthCard({ v }: { v: VaultPageState }) {
  const { selectedId, auths, setShowAuth, mounts, setErr, toast, askConfirm, loadManage, isAdmin, tr } = v;
  return (
    <Card
      title={tr('已启用的 Auth 认证方法', 'Enabled Auth Methods')}
      description={tr('管理 Vault 登录认证挂载（例如 Token、JWT、Userpass、AppRole）。与 Nomad 联动相关的 JWT 挂载由集群联动自动维护。', 'Manage Vault auth mounts (Token, JWT, Userpass, AppRole). JWT mounts for Nomad are managed by Integrations.')}
      actions={
        isAdmin && (
          <Button size="sm" variant="primary" onClick={() => setShowAuth(true)}>
            <Plus className="h-3.5 w-3.5" />
            <span>{tr('启用 Auth 方法', 'Enable Auth Method')}</span>
          </Button>
        )
      }
    >
      {auths.length === 0 ? (
        <EmptyState title={tr('暂无 Auth 方法', 'No Auth Methods')} description={tr('Vault 初始化完成后将自动加载已启用的认证挂载。', 'Enabled auth mounts load once Vault is initialized.')} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                <th className="py-2.5 pr-4">{tr('挂载路径', 'Mount Path')}</th>
                <th className="py-2.5 pr-4">{tr('类型', 'Type')}</th>
                <th className="py-2.5 pr-4">{tr('说明', 'Description')}</th>
                <th className="py-2.5 text-right">{tr('操作', 'Actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {auths.map((a, i) => (
                <tr key={a.path || i}>
                  <td className="py-3 pr-4 font-mono font-semibold text-slate-900 dark:text-slate-100">{a.path || '-'}</td>
                  <td className="py-3 pr-4">
                    <Badge tone={a.type === 'jwt' ? 'blue' : 'neutral'}>{a.type || '-'}</Badge>
                  </td>
                  <td className="py-3 pr-4 text-slate-500 dark:text-slate-400">{a.description || '—'}</td>
                  <td className="py-3 text-right">
                    {isAdmin && a.type !== 'token' ? (
                      <Button
                        size="sm"
                        variant="danger-outline"
                        onClick={async () => {
                          if (!(await askConfirm(tr(`确认停用 Auth 方法「${a.path}」吗？`, `Disable auth method "${a.path}"?`), { title: tr('停用 Auth 方法', 'Disable Auth Method'), confirmText: tr('确认停用', 'Disable'), danger: true }))) return;
                          void disableVaultAuth(selectedId, a.path)
                            .then(() => {
                              toast.success(tr(`已停用 ${a.path}`, `Disabled ${a.path}`));
                              return loadManage();
                            })
                            .catch((ex) => setErr(ex.message));
                        }}
                      >
                        {tr('停用', 'Disable')}
                      </Button>
                    ) : (
                      <span className="text-slate-400">{tr('内置', 'Built-in')}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
