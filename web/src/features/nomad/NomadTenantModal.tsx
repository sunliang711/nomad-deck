import { deleteNomadTenant, putNomadTenant } from '../../api/nomad.ts';
import { Button, ErrorAlert, Input, Modal } from '../../components/ui';
import type { NomadPageState } from './useNomadPage';

/** Create or edit a namespace or node pool. */
export function NomadTenantModal({ v }: { v: NomadPageState }) {
  const { selectedId, namespaces, pools, governanceEdit, setGovernanceEdit, err, setErr, loadGovernance, tr } = v;
  return (
    <Modal open={Boolean(governanceEdit)} title={governanceEdit?.kind === 'namespaces' ? tr('管理 Namespace', 'Manage Namespace') : tr('管理 Node Pool', 'Manage Node Pool')} onClose={() => setGovernanceEdit(null)}>
      {governanceEdit && (
        <form className="space-y-3" onSubmit={(e) => {
          e.preventDefault();
          const body = { name: governanceEdit.name, description: governanceEdit.description, meta: governanceEdit.meta };
          const request = putNomadTenant(selectedId, governanceEdit.kind, governanceEdit.creating ? undefined : governanceEdit.name, body);
          void request.then(() => { setGovernanceEdit(null); return loadGovernance(); }).catch((ex) => setErr(ex.message));
        }}>
          <ErrorAlert message={err} onClose={() => setErr('')} />
          <Input label={tr('名称', 'Name')} required disabled={!governanceEdit.creating} value={governanceEdit.name} onChange={(e) => setGovernanceEdit({ ...governanceEdit, name: e.target.value })} />
          <Input label={tr('描述', 'Description')} value={governanceEdit.description} onChange={(e) => setGovernanceEdit({ ...governanceEdit, description: e.target.value })} />
          <div className="flex justify-end gap-2">
            {!governanceEdit.creating && <Button type="button" variant="danger" disabled={governanceEdit.name === 'default' || (governanceEdit.kind === 'node-pools' && governanceEdit.name === 'all')} onClick={() => void deleteNomadTenant(selectedId, governanceEdit.kind, governanceEdit.name).then(() => { setGovernanceEdit(null); return loadGovernance(); }).catch((ex) => setErr(ex.message))}>{tr('删除对象', 'Delete')}</Button>}
            <Button type="submit" variant="primary">{tr('保存对象', 'Save')}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
