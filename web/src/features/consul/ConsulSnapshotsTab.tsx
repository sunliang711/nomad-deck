import { createClusterSnapshot, deleteClusterSnapshot, downloadClusterSnapshot, restoreClusterSnapshot, uploadClusterSnapshot } from '../../api/clusters.ts';
import { Button, Card, SecretInput } from '../../components/ui';
import { fmtBytes, fmtTime } from '../../lib/api';
import type { ConsulPageState } from './useConsulPage';

export function ConsulSnapshotsTab({ c }: { c: ConsulPageState }) {
  const { selectedId, snapshots, setErr, snapPass, setSnapPass, snapFile, setSnapFile, setDlModal, setDlPw, setDlPass, setDlErr, toast, askConfirm, loadDetail, cluster, isAdmin, locale, tr, openTask } = c;
  return (
    <Card
      title={tr('Consul Raft 快照管理', 'Consul Raft Snapshots')}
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
        {snapshots.length === 0 && <p className="py-4 text-center text-slate-500">{tr('暂无 Raft 快照', 'No Raft snapshots')}</p>}
        {snapshots.map((sn) => (
          <div key={sn.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-2.5 dark:border-slate-800">
            <div>
              <span className="font-mono font-semibold">{sn.id}</span>
              <span className="ml-2 text-slate-500">
                {sn.product_version} · {fmtBytes(sn.size_bytes)} · {fmtTime(sn.created_at, locale)}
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
                        await downloadClusterSnapshot(selectedId, sn.id, { current_password: pw, passphrase }, `${cluster?.name || selectedId}-${sn.id}.ndsnap`);
                      },
                    });
                  }}
                >
                  {tr('下载', 'Download')}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    setDlPw('');
                    setDlPass('');
                    setDlErr('');
                    setDlModal({
                      title: tr(`从快照 ${sn.id} 在线恢复 Consul 状态`, `Restore Consul State from ${sn.id}`),
                      run: async (pw) => {
                        const r = await restoreClusterSnapshot(selectedId, sn.id, { current_password: pw });
                        if (r.task?.id) openTask(r.task.id, tr('恢复 Consul 快照', 'Restore Consul Snapshot'));
                      },
                    });
                  }}
                >
                  {tr('恢复', 'Restore')}
                </Button>
                <Button
                  size="sm"
                  onClick={async () => {
                    const ok = await askConfirm(tr(`删除快照 ${sn.id}？`, `Delete snapshot ${sn.id}?`), { title: tr('删除快照', 'Delete Snapshot'), danger: true });
                    if (!ok) return;
                    await deleteClusterSnapshot(selectedId, sn.id);
                    toast.success(tr('已删除快照', 'Snapshot deleted'));
                    await loadDetail();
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
