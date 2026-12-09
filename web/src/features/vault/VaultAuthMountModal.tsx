import { enableVaultAuth } from '../../api/vault.ts';
import { Button, ErrorAlert, Input, Modal } from '../../components/UI';
import type { VaultPageState } from './useVaultPage';

/** Enable an auth method. */
export function VaultAuthMountModal({ v }: { v: VaultPageState }) {
  const { selectedId, showAuth, setShowAuth, authForm, setAuthForm, err, setErr, loadManage, tr } = v;
  return (
    <Modal open={showAuth} title={tr('启用 Vault Auth 方法', 'Enable Vault Auth Method')} onClose={() => setShowAuth(false)}>
      <form className="space-y-3" onSubmit={(e) => {
        e.preventDefault();
        void enableVaultAuth(selectedId, authForm).then(() => { setShowAuth(false); return loadManage(); }).catch((ex) => setErr(ex.message));
      }}>
        <ErrorAlert message={err} onClose={() => setErr('')} />
        <Input label={tr('Auth 挂载路径', 'Auth Mount Path')} required value={authForm.path} onChange={(e) => setAuthForm({ ...authForm, path: e.target.value })} />
        <Input label={tr('Auth 类型', 'Auth Type')} required value={authForm.type} onChange={(e) => setAuthForm({ ...authForm, type: e.target.value })} />
        <Input label={tr('描述', 'Description')} value={authForm.description} onChange={(e) => setAuthForm({ ...authForm, description: e.target.value })} />
        <Button type="submit" variant="primary">{tr('启用 Auth', 'Enable Auth')}</Button>
      </form>
    </Modal>
  );
}
