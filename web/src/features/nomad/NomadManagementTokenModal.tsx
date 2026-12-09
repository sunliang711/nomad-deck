import { Button, MaskedSecret, Modal } from '../../components/UI';
import type { NomadPageState } from './useNomadPage';

/** Management (root) token. */
export function NomadManagementTokenModal({ v }: { v: NomadPageState }) {
  const { mgmtToken, setMgmtToken, cluster, tr } = v;
  return (
    <Modal
      open={Boolean(mgmtToken)}
      title="Nomad Management (Root) Token"
      onClose={() => setMgmtToken('')}
      footer={
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => setMgmtToken('')}>{tr('关闭', 'Close')}</Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs leading-relaxed text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          {tr('这是 Nomad 集群的最高权限管理密钥（Root Token），可用于登录 Nomad 原生 Web UI 或通过 CLI 管理集群。关闭弹窗后将清除页面内存中的明文，下次查看需重新验证密码。', 'This is the highest-privilege Root Token for this Nomad cluster. Closing this modal clears the plaintext from memory; next reveal requires password verification again.')}
        </div>
        <MaskedSecret value={mgmtToken} label="Management (Root) Token:" />
      </div>
    </Modal>
  );
}
