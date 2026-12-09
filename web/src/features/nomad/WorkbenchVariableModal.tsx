import { putNomadVariable } from '../../api/nomad.ts';
import { Button, Input, Modal } from '../../components/UI';
import { CodeEditor } from '../../components/CodeEditor';
import type { NomadWorkbenchState } from './useNomadWorkbench';

/** Edit a Nomad variable. */
export function WorkbenchVariableModal({ w }: { w: NomadWorkbenchState }) {
  const { namespace, variables, varEdit, setVarEdit, setErr, toast, loadInfraViews, clusterId, tr } = w;
  return (
    <Modal open={Boolean(varEdit)} title={tr('编辑 Nomad Variable', 'Edit Nomad Variable')} onClose={() => setVarEdit(null)} wide>
      {varEdit && (
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Input
              label="Namespace"
              value={varEdit.namespace}
              onChange={(e) => setVarEdit({ ...varEdit, namespace: e.target.value })}
            />
            <Input label="Path" value={varEdit.path} onChange={(e) => setVarEdit({ ...varEdit, path: e.target.value })} />
          </div>
          <CodeEditor value={varEdit.items} onChange={(v) => setVarEdit({ ...varEdit, items: v })} height="220px" />
          <Button
            variant="primary"
            onClick={() => {
              try {
                const items = JSON.parse(varEdit.items);
                void putNomadVariable(clusterId, varEdit.path, varEdit.namespace || 'default', {
                  items,
                  cas: varEdit.modifyIndex,
                })
                  .then(() => {
                    setVarEdit(null);
                    toast.success(tr('Variable 已保存', 'Variable saved'));
                    return loadInfraViews('variables');
                  })
                  .catch((ex) => setErr(ex.message));
              } catch {
                setErr(tr('Items 必须是合法 JSON', 'Items must be valid JSON'));
              }
            }}
          >
            {tr('保存 (CAS)', 'Save (CAS)')}
          </Button>
        </div>
      )}
    </Modal>
  );
}
