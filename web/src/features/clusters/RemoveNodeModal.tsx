import { AlertTriangle } from 'lucide-react';
import { Button, Modal } from '../../components/ui';
import type { ClusterOpsState } from './useClusterOps';

/** Remove a member, optionally forced. */
export function RemoveNodeModal({ o }: { o: ClusterOpsState }) {
  const { cluster, onRemoveNode, busyKey, removeTarget, setRemoveTarget, forceRemove, setForceRemove, runBusy, isVault, isNomad, productName, tr } = o;
  return (
    <Modal
      open={Boolean(removeTarget)}
      title={tr(`缩容移除节点：${removeTarget?.name || ''}`, `Remove Node: ${removeTarget?.name || ''}`)}
      busy={Boolean(removeTarget && busyKey === `remove:${removeTarget.node_id}`)}
      onClose={() => setRemoveTarget(null)}
    >
      {removeTarget && (
        <div className="space-y-4 text-xs">
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-rose-900 dark:border-rose-900/70 dark:bg-rose-950/60 dark:text-rose-200 space-y-1.5">
            <div className="flex items-center gap-2 font-semibold">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{tr(`确认将节点「${removeTarget.name}」从 ${productName} 集群中移出`, `Remove node "${removeTarget.name}" from ${productName} cluster?`)}</span>
            </div>
            <p className="leading-5 opacity-90">
              {tr(
                `正常缩容会先执行仲裁门禁${isNomad ? '（Client 会先疏散并 Purge）' : ''}、从 Raft 成员移除，再通过 SSH 停服并擦除节点数据。`,
                `Normal removal checks quorum safety${isNomad ? ' (draining & purging Client allocations first)' : ''}, leaves Raft, and wipes node data over SSH.`,
              )}
            </p>
          </div>

          {(removeTarget.service_status === 'unreachable' || removeTarget.reachable === false) && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/50 dark:text-amber-200">
              {tr('检测到节点当前处于失联或不可达状态。若虚拟机已删除或无法通过 SSH 连接，请勾选下方「强制移出」。', 'Node is currently unreachable. Enable "Force Remove" below if the VM is gone or SSH is unavailable.')}
            </div>
          )}

          <label className="flex items-start gap-2.5 rounded-xl border border-amber-200/90 bg-amber-50/60 p-3 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200 cursor-pointer">
            <input
              type="checkbox"
              checked={forceRemove}
              onChange={(e) => setForceRemove(e.target.checked)}
              className="mt-0.5 shrink-0"
            />
            <span>
              <span className="font-medium">{tr('强制移出（跳过失联节点的 SSH 清理）', 'Force Remove (skip SSH cleanup on unreachable node)')}</span>
              <span className="mt-0.5 block text-[11px] leading-4 opacity-85">
                {tr(
                  `仅跳过无法连接主机时的 SSH 停服、数据擦除及失联 Client 疏散等待；如集群已初始化，仍会尝试通过存活节点将该成员从 Raft${!isVault ? '、Gossip 及 Client 列表' : ''}中清理（需存活节点仍满足仲裁多数派）。`,
                  `Skips SSH stop/wipe and drain wait on the unreachable host while still removing the peer from Raft${!isVault ? ', Gossip, and Client lists' : ''} via surviving nodes (requires quorum).`,
                )}
              </span>
            </span>
          </label>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" disabled={busyKey === `remove:${removeTarget.node_id}`} onClick={() => setRemoveTarget(null)}>
              {tr('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={busyKey === `remove:${removeTarget.node_id}`}
              onClick={async () => {
                const target = removeTarget;
                const force = forceRemove;
                setRemoveTarget(null);
                await runBusy(`remove:${target.node_id}`, () => onRemoveNode(target, force));
              }}
            >
              {forceRemove ? tr('确认强制移出', 'Confirm Force Remove') : tr('确认缩容', 'Confirm Remove')}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
