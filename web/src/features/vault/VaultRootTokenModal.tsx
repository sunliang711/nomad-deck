import { revokeVaultToken } from '../../api/vault.ts';
import { Button, MaskedSecret, Modal } from '../../components/ui';
import type { VaultPageState } from './useVaultPage';

/** Temporary root token with revoke. */
export function VaultRootTokenModal({ v }: { v: VaultPageState }) {
  const { selectedId, rootToken, setRootToken, revokingRootToken, setRevokingRootToken, toast, isAdmin, tr } = v;
  return (
    <Modal
      open={Boolean(rootToken)}
      title={tr('Vault 临时 Root Token', 'Vault Temporary Root Token')}
      busy={revokingRootToken}
      onClose={() => setRootToken('')}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {isAdmin && (
            <Button
              type="button"
              variant="danger"
              loading={revokingRootToken}
              onClick={async () => {
                setRevokingRootToken(true);
                try {
                  await revokeVaultToken(selectedId, rootToken);
                  setRootToken('');
                  toast.success(tr('临时 Root Token 已向 Vault 吊销', 'Temporary Root Token revoked in Vault'));
                } catch (ex: any) {
                  toast.error(ex?.message || tr('吊销 Root Token 失败', 'Failed to revoke Root Token'));
                } finally {
                  setRevokingRootToken(false);
                }
              }}
            >
              {tr('吊销 Root Token', 'Revoke Root Token')}
            </Button>
          )}
          <Button type="button" variant="primary" disabled={revokingRootToken} onClick={() => setRootToken('')}>
            {tr('关闭', 'Close')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs leading-relaxed text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          {tr('此 Token 通过托管 Unseal Key 动态重建，控制面不落盘保存。可用于登录 Vault 原生 Web UI 或执行高危恢复操作；使用完毕后请及时点击「吊销 Root Token」作废。', 'Dynamically reconstructed from custodied Unseal Keys (never stored on disk). Click "Revoke Root Token" as soon as you finish.')}
        </div>
        <MaskedSecret value={rootToken} label={tr('临时 Root Token：', 'Temporary Root Token:')} />
      </div>
    </Modal>
  );
}
