import { Button, ErrorAlert, Input, Modal } from '../../components/UI';
import type { InfraPageState } from './useInfraPage';

/** Generate an Ed25519 key pair. */
export function GenerateKeyModal({ v }: { v: InfraPageState }) {
  const { tr, err, setErr, formBusy, showGenKey, setShowGenKey, keyName, setKeyName, generateKey } = v;
  return (
    <>
      <Modal open={showGenKey} title={tr('生成 Ed25519 SSH 密钥对', 'Generate Ed25519 SSH Key Pair')} busy={formBusy} onClose={() => setShowGenKey(false)}>
        <form onSubmit={generateKey} className="space-y-4">
          <ErrorAlert message={err} onClose={() => setErr('')} />
          <Input label={tr('密钥名称', 'Key Name')} required value={keyName} onChange={(e) => setKeyName(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button type="button" disabled={formBusy} onClick={() => setShowGenKey(false)}>{tr('取消', 'Cancel')}</Button>
            <Button type="submit" variant="primary" loading={formBusy}>{tr('生成', 'Generate')}</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
