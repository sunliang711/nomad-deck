import { Button, ErrorAlert, Input, Modal } from '../../components/ui';
import type { ClusterOpsState } from './useClusterOps';

/** Rename the cluster. */
export function RenameClusterModal({ o }: { o: ClusterOpsState }) {
  const { cluster, renameOpen, setRenameOpen, renameValue, setRenameValue, renameBusy, renameErr, setRenameErr, submitRename, isVault, isNotDeployed, tr } = o;
  return (
    <Modal
      open={renameOpen}
      title={tr('重命名集群', 'Rename Cluster')}
      onClose={() => { if (!renameBusy) setRenameOpen(false); }}
      busy={renameBusy}
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" disabled={renameBusy} onClick={() => setRenameOpen(false)}>
            {tr('取消', 'Cancel')}
          </Button>
          <Button
            type="submit"
            form="cluster-rename-form"
            variant="primary"
            loading={renameBusy}
            disabled={!renameValue.trim() || renameValue.trim() === cluster?.name}
          >
            {tr('保存名称', 'Save Name')}
          </Button>
        </div>
      }
    >
      <form id="cluster-rename-form" className="space-y-3" onSubmit={(e) => void submitRename(e)}>
        <ErrorAlert message={renameErr} onClose={() => setRenameErr('')} />
        <Input
          label={tr('新集群名称', 'New Cluster Name')}
          value={renameValue}
          disabled={renameBusy}
          autoFocus
          maxLength={63}
          onChange={(e) => {
            setRenameValue(e.target.value);
            if (renameErr) setRenameErr('');
          }}
          hint={tr('字母或数字开头，仅允许字母、数字、.、_、-，长度 1–63', 'Start with a letter or digit; letters, digits, ., _, - allowed (1–63 chars)')}
        />
        {isVault && !isNotDeployed && (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
            {tr(
              '本次仅更新控制面中的集群名称，不会重启 Vault 节点；Vault 原生界面中的 cluster_name 仅在下次重新下发配置（如续期证书、轮换 CA 或迁移集群通信地址）时同步。',
              'Updates the control-plane display name only without restarting Vault nodes; cluster_name in the Vault UI only syncs when node configs are regenerated (such as cert renewal, CA rotation, or cluster address migration).',
            )}
          </p>
        )}
      </form>
    </Modal>
  );
}
