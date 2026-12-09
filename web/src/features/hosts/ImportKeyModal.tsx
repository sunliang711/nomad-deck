import { CodeEditor } from '../../components/CodeEditor';
import { Button, ErrorAlert, Input, Modal } from '../../components/ui';
import type { InfraPageState } from './useInfraPage';

/** Import an existing private key. */
export function ImportKeyModal({ v }: { v: InfraPageState }) {
  const { tr, err, setErr, formBusy, showImportKey, setShowImportKey, keyName, setKeyName, privPEM, setPrivPEM, importKey } = v;
  return (
    <>
      <Modal open={showImportKey} title={tr('导入现有 SSH 私钥', 'Import Existing SSH Private Key')} busy={formBusy} onClose={() => setShowImportKey(false)}>
        <form onSubmit={importKey} className="space-y-4">
          <ErrorAlert message={err} onClose={() => setErr('')} />
          <Input label={tr('密钥名称', 'Key Name')} required value={keyName} onChange={(e) => setKeyName(e.target.value)} />
          <div className="space-y-1">
            <label htmlFor="ssh-private-key" className="block text-xs font-medium">{tr('私钥 PEM/OpenSSH 原文（无口令）', 'Private Key PEM/OpenSSH (no passphrase)')}</label>
            <CodeEditor
              label={tr('私钥 PEM/OpenSSH 原文（无口令）', 'Private Key PEM/OpenSSH (no passphrase)')}
              value={privPEM}
              onChange={setPrivPEM}
              textarea={{
                id: 'ssh-private-key',
                required: true,
                rows: 6,
                className: 'w-full rounded-md border border-slate-300 bg-white p-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950',
              }}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" disabled={formBusy} onClick={() => setShowImportKey(false)}>{tr('取消', 'Cancel')}</Button>
            <Button type="submit" variant="primary" loading={formBusy}>{tr('导入', 'Import')}</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
