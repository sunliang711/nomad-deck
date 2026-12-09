import { createClusterSnapshot, uploadClusterSnapshot, downloadClusterSnapshot, restoreClusterSnapshot, deleteClusterSnapshot } from '../../api/clusters.ts';
import { Button, Card, SecretInput } from '../../components/ui';
import { fmtBytes, fmtTime } from '../../lib/api';
import type { VaultPageState } from './useVaultPage';

/** Raft snapshots tab: create, upload, download, restore and delete. */
export function VaultSnapshotsTab({ v }: { v: VaultPageState }) {
  const { selectedId, snapshots, setErr, snapPass, setSnapPass, snapFile, setSnapFile, setPwAction, setDlModal, setDlPw, setDlPass, setDlErr, toast, askConfirm, loadDetail, cluster, isAdmin, locale, tr, openTask } = v;
  return (
    <Card
      title={tr('Raft 快照管理', 'Raft Snapshots')}
      actions={
        isAdmin && (
          <Button size="sm" variant="primary" onClick={() => void createClusterSnapshot(selectedId).then((r) => r.task?.id && openTask(r.task.id)).catch((ex) => setErr(ex.message))}>
            {tr('创建快照', 'Create Snapshot')}
          </Button>
        )
      }
    >
      {isAdmin && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!snapFile) return;
            void uploadClusterSnapshot(selectedId, snapFile, snapPass)
              .then(() => { setSnapPass(''); setSnapFile(null); return loadDetail(); })
              .catch((ex) => setErr(ex.message));
          }}
          className="mb-4 flex flex-wrap items-end gap-2 border-b border-slate-200 pb-3 text-xs dark:border-slate-800"
        >
          <SecretInput label={tr('归档口令（未加密可留空）', 'Archive Passphrase (leave blank if unencrypted)')} value={snapPass} onChangeValue={setSnapPass} />
          <input type="file" onChange={(e) => setSnapFile(e.target.files?.[0] || null)} />
          <Button type="submit">{tr('上传登记归档', 'Upload & Register')}</Button>
        </form>
      )}
      <div className="space-y-2 text-xs">
        {snapshots.map((sn) => (
          <div key={sn.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-2.5 dark:border-slate-800">
            <div>
              <span className="font-mono font-semibold">{sn.id}</span>
              <span className="ml-2 text-slate-500">
                {sn.product_version} · {tr('代际', 'Gen')} {sn.seal_generation ?? '-'} · {fmtBytes(sn.size_bytes)} · {fmtTime(sn.created_at, locale)}
              </span>
            </div>
            {isAdmin && (
              <div className="flex gap-1">
                <Button
                  size="sm"
                  onClick={() => {
                    setDlPw('');
                    setDlPass('');
                    setDlErr('');
                    setDlModal({
                      title: tr(`下载快照 ${sn.id}`, `Download Snapshot ${sn.id}`),
                      run: async (pw, passphrase) => {
                        await downloadClusterSnapshot(selectedId, sn.id, {
                          current_password: pw,
                          passphrase,
                        }, `${cluster.name}-${sn.id}.ndsnap`);
                      },
                    });
                  }}
                >
                  {tr('下载', 'Download')}
                </Button>
                <Button
                  size="sm"
                  variant="danger-outline"
                  onClick={() =>
                    setPwAction({
                      title: tr(`恢复 Raft 快照 ${sn.id}`, `Restore Raft Snapshot ${sn.id}`),
                      run: async (pw) => {
                        const res = await restoreClusterSnapshot(selectedId, sn.id, { current_password: pw });
                        if (res.task?.id) openTask(res.task.id, tr('恢复 Vault 快照', 'Restore Vault Snapshot'));
                      },
                    })
                  }
                >
                  {tr('恢复', 'Restore')}
                </Button>
                <Button
                  size="sm"
                  variant="danger-outline"
                  onClick={async () => {
                    if (!(await askConfirm(tr(`确定要删除快照 ${sn.id} 吗？`, `Delete snapshot ${sn.id}?`), { title: tr('删除 Raft 快照', 'Delete Raft Snapshot'), confirmText: tr('确认删除', 'Delete'), danger: true }))) return;
                    void deleteClusterSnapshot(selectedId, sn.id)
                      .then(() => {
                        toast.success(tr('快照已删除', 'Snapshot deleted'));
                        return loadDetail();
                      })
                      .catch((ex) => setErr(ex.message));
                  }}
                >
                  {tr('删除', 'Delete')}
                </Button>
              </div>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}
