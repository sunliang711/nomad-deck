import { createACLToken } from '../../api/nomad.ts';
import { Button, ErrorAlert, Input, Modal, Select } from '../../components/ui';
import type { NomadPageState } from './useNomadPage';

/** Issue a client token. */
export function NomadTokenModal({ v }: { v: NomadPageState }) {
  const { selectedId, tokenModal, setTokenModal, policies, roles, setRevealedToken, err, setErr, toast, tab, loadGovernance, tr } = v;
  return (
    <Modal open={Boolean(tokenModal)} title={tr('签发 Nomad Client Token', 'Issue Nomad Client Token')} onClose={() => setTokenModal(null)}>
      {tokenModal && (
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            if (!tokenModal.name.trim() || (tokenModal.policies.length === 0 && tokenModal.roles.length === 0)) return;
            setErr('');
            void createACLToken(selectedId, {
              name: tokenModal.name.trim(),
              policies: tokenModal.policies,
              roles: tokenModal.roles,
              ...(tokenModal.ttl.trim() ? { ttl: tokenModal.ttl.trim() } : {}),
            })
              .then((r) => {
                setTokenModal(null);
                const issued = r.token;
                if (issued?.secret_id) {
                  setRevealedToken({
                    accessor_id: issued.accessor_id || '',
                    name: issued.name || tokenModal.name.trim(),
                    type: issued.type || 'client',
                    policies: issued.policies || tokenModal.policies,
                    roles: issued.roles || tokenModal.roles,
                    expiration_time: issued.expiration_time,
                    secret_id: issued.secret_id,
                    newlyIssued: true,
                  });
                }
                toast.success(tr('已签发 Client Token', 'Client Token issued'));
                return loadGovernance();
              })
              .catch((ex) => setErr(ex.message));
          }}
        >
          <ErrorAlert message={err} onClose={() => setErr('')} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label={tr('Token 名称', 'Token Name')}
              required
              placeholder={tr('例：ci-deployer', 'e.g. ci-deployer')}
              value={tokenModal.name}
              onChange={(e) => setTokenModal({ ...tokenModal, name: e.target.value })}
            />
            <Input
              label={tr('有效期（可选）', 'TTL (optional)')}
              placeholder={tr('默认：永不过期（例：24h / 720h）', 'Default: no expiry (e.g. 24h / 720h)')}
              value={tokenModal.ttl}
              onChange={(e) => setTokenModal({ ...tokenModal, ttl: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <div className="font-medium text-slate-700 dark:text-slate-300">{tr('关联 ACL Policies', 'Linked ACL Policies')}</div>
            {policies.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 p-2.5 text-slate-400 dark:border-slate-700">
                {tr('暂无可选 Policy，可先在「ACL Policies」页签创建后再关联。', 'No policies available yet. Create one under the "ACL Policies" tab first.')}
              </div>
            ) : (
              <div className="space-y-1 max-h-36 overflow-auto rounded-lg border border-slate-200 p-2.5 dark:border-slate-700">
                {policies.map((p) => (
                  <label key={p.name} className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={tokenModal.policies.includes(p.name)}
                      onChange={(e) =>
                        setTokenModal({
                          ...tokenModal,
                          policies: e.target.checked
                            ? [...tokenModal.policies, p.name]
                            : tokenModal.policies.filter((name) => name !== p.name),
                        })
                      }
                    />
                    <span className="min-w-0">
                      <span className="font-mono">{p.name}</span>
                      {p.description && <span className="ml-1.5 text-[11px] text-slate-400">· {p.description}</span>}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <div className="font-medium text-slate-700 dark:text-slate-300">{tr('关联 ACL Roles', 'Linked ACL Roles')}</div>
            {roles.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 p-2.5 text-slate-400 dark:border-slate-700">
                {tr('暂无可选 Role，可先在右侧「ACL Roles」卡片创建。', 'No roles available yet. Create one in the "ACL Roles" card first.')}
              </div>
            ) : (
              <div className="space-y-1 max-h-36 overflow-auto rounded-lg border border-slate-200 p-2.5 dark:border-slate-700">
                {roles.map((role) => (
                  <label key={role.id || role.name} className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={tokenModal.roles.includes(role.name)}
                      onChange={(e) =>
                        setTokenModal({
                          ...tokenModal,
                          roles: e.target.checked
                            ? [...tokenModal.roles, role.name]
                            : tokenModal.roles.filter((name) => name !== role.name),
                        })
                      }
                    />
                    <span className="min-w-0">
                      <span className="font-mono">{role.name}</span>
                      {Array.isArray(role.policies) && role.policies.length > 0 && (
                        <span className="ml-1.5 text-[11px] text-slate-400">({role.policies.join(', ')})</span>
                      )}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>
          {tokenModal.policies.length === 0 && tokenModal.roles.length === 0 && (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">
              {tr('请至少勾选一个 ACL Policy 或 ACL Role。', 'Select at least one ACL Policy or ACL Role.')}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" onClick={() => setTokenModal(null)}>
              {tr('取消', 'Cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={!tokenModal.name.trim() || (tokenModal.policies.length === 0 && tokenModal.roles.length === 0)}
            >
              {tr('确认签发', 'Issue')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
