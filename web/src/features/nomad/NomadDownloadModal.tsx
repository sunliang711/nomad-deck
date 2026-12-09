import { Button, ErrorAlert, Modal, SecretInput } from '../../components/ui';
import type { NomadPageState } from './useNomadPage';

/** Password and passphrase prompt for archive downloads. */
export function NomadDownloadModal({ v }: { v: NomadPageState }) {
  const { dlModal, setDlModal, dlPw, setDlPw, dlPass, setDlPass, dlBusy, setDlBusy, dlErr, setDlErr, tr } = v;
  return (
    <Modal open={Boolean(dlModal)} title={dlModal?.title || ''} onClose={() => setDlModal(null)}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!dlModal) return;
          if (dlPass && dlPass.length < 6) {
            setDlErr(tr('归档加密口令至少 6 位（或留空不加密）', 'Archive passphrase must be at least 6 characters (or blank for unencrypted)'));
            return;
          }
          setDlBusy(true);
          setDlErr('');
          try {
            await dlModal.run(dlPw, dlPass);
            setDlModal(null);
          } catch (ex: any) {
            setDlErr(ex?.message || tr('操作失败', 'Operation failed'));
          } finally {
            setDlBusy(false);
          }
        }}
        className="space-y-3 text-xs"
      >
        <ErrorAlert message={dlErr} />
        <SecretInput label={tr('当前管理员登录密码', 'Current Admin Password')} required value={dlPw} onChangeValue={setDlPw} />
        <SecretInput label={tr('归档加密口令（可选，填写则至少 6 位）', 'Archive Encryption Passphrase (optional, min 6 chars)')} value={dlPass} onChangeValue={setDlPass} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={() => setDlModal(null)}>{tr('取消', 'Cancel')}</Button>
          <Button type="submit" variant="primary" disabled={dlBusy}>{dlBusy ? tr('导出中...', 'Exporting...') : tr('确认导出', 'Export')}</Button>
        </div>
      </form>
    </Modal>
  );
}
