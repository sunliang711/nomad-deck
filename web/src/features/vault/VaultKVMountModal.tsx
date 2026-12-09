import { enableKVMount } from '../../api/vault.ts';
import { Button, Input, Modal } from '../../components/UI';
import type { VaultPageState } from './useVaultPage';

/** Enable a KV v2 mount. */
export function VaultKVMountModal({ v }: { v: VaultPageState }) {
  const { selectedId, setKvMount, showKVMount, setShowKVMount, kvMountForm, setKvMountForm, setErr, toast, loadManage, tr } = v;
  return (
    <Modal open={showKVMount} title={tr('启用 KV v2 挂载', 'Enable KV v2 Mount')} onClose={() => setShowKVMount(false)}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void enableKVMount(selectedId, kvMountForm)
            .then(async () => {
              await loadManage();
              setKvMount(kvMountForm.path.trim().replace(/^\/+|\/+$/g, ''));
              setShowKVMount(false);
              toast.success(tr('KV v2 挂载已启用', 'KV v2 mount enabled'));
            })
            .catch((ex) => setErr(ex.message));
        }}
      >
        <Input label={tr('挂载路径', 'Mount Path')} required value={kvMountForm.path} onChange={(e) => setKvMountForm({ ...kvMountForm, path: e.target.value })} />
        <Input label={tr('挂载描述', 'Description')} value={kvMountForm.description} onChange={(e) => setKvMountForm({ ...kvMountForm, description: e.target.value })} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={() => setShowKVMount(false)}>{tr('取消', 'Cancel')}</Button>
          <Button type="submit" variant="primary">{tr('启用挂载', 'Enable Mount')}</Button>
        </div>
      </form>
    </Modal>
  );
}
