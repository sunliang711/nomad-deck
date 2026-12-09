import { deleteACLRole, putACLRole } from '../../api/nomad.ts';
import { Button, ErrorAlert, Input, Modal } from '../../components/UI';
import type { NomadPageState } from './useNomadPage';

/** Create or edit an ACL role. */
export function NomadRoleModal({ v }: { v: NomadPageState }) {
  const { selectedId, policies, roleEdit, setRoleEdit, err, setErr, tab, loadGovernance, tr } = v;
  return (
    <Modal open={Boolean(roleEdit)} title={tr('管理 ACL Role', 'Manage ACL Role')} onClose={() => setRoleEdit(null)}>
      {roleEdit && (
        <form className="space-y-3" onSubmit={(e) => {
          e.preventDefault();
          const body = { name: roleEdit.name, description: roleEdit.description, policies: roleEdit.policies };
          const request = putACLRole(selectedId, roleEdit.id || undefined, body);
          void request.then(() => { setRoleEdit(null); return loadGovernance(); }).catch((ex) => setErr(ex.message));
        }}>
          <ErrorAlert message={err} onClose={() => setErr('')} />
          <Input label={tr('Role 名称', 'Role Name')} required value={roleEdit.name} onChange={(e) => setRoleEdit({ ...roleEdit, name: e.target.value })} />
          <Input label={tr('描述', 'Description')} value={roleEdit.description} onChange={(e) => setRoleEdit({ ...roleEdit, description: e.target.value })} />
          <div className="space-y-1 text-xs">
            <div>{tr('关联 Policies', 'Linked Policies')}</div>
            {policies.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 p-2.5 text-slate-400 dark:border-slate-700">
                {tr('暂无可选 Policy，可先在「ACL Policies」页签创建后再关联。', 'No policies available yet. Create one under the "ACL Policies" tab first.')}
              </div>
            ) : (
              policies.map((p) => <label key={p.name} className="flex items-center gap-2"><input type="checkbox" checked={roleEdit.policies.includes(p.name)} onChange={(e) => setRoleEdit({ ...roleEdit, policies: e.target.checked ? [...roleEdit.policies, p.name] : roleEdit.policies.filter((name) => name !== p.name) })} />{p.name}</label>)
            )}
          </div>
          <div className="flex justify-end gap-2">
            {roleEdit.id && <Button type="button" variant="danger" onClick={() => void deleteACLRole(selectedId, roleEdit.id).then(() => { setRoleEdit(null); return loadGovernance(); }).catch((ex) => setErr(ex.message))}>{tr('删除 Role', 'Delete Role')}</Button>}
            <Button type="submit" variant="primary">{tr('保存 Role', 'Save Role')}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
