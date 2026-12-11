import { useRef, useState } from 'react';
import { exportNodeCredentials } from '../api/clusters.ts';
import { useI18n } from '../lib/i18n';
import { useOpsDrawer } from '../lib/opsDrawer';
import { Button, ErrorAlert, Modal, SecretInput } from './ui';

export function NodeCredentialsModal({ cluster, product, onClose }: {
  cluster: { id: string; name: string };
  product: 'nomad' | 'vault' | 'consul';
  onClose: () => void;
}) {
  const { tr } = useI18n();
  const { openTask } = useOpsDrawer();
  const [currentPassword, setCurrentPassword] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const path = `/opt/nomad-deck/${product}/recovery/emergency-credentials.tar.gz`;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting.current) return;
    setError('');
    if (Array.from(passphrase).length < 6 || new TextEncoder().encode(passphrase).length > 511 || /[\x00\r\n]/.test(passphrase)) {
      setError(tr('加密密码至少 6 个字符，不超过 511 字节，且不能包含换行或空字符', 'Use at least 6 characters, at most 511 bytes, without line breaks or null characters'));
      return;
    }
    if (passphrase !== confirmation) {
      setError(tr('两次输入的加密密码不一致', 'The encryption passwords do not match'));
      return;
    }
    submitting.current = true;
    setBusy(true);
    try {
      const result = await exportNodeCredentials(cluster.id, {
        current_password: currentPassword,
        passphrase,
      });
      setCurrentPassword('');
      setPassphrase('');
      setConfirmation('');
      onClose();
      openTask(result.task.id);
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : tr('生成应急凭据包失败', 'Failed to generate emergency credentials'));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal open title={tr('生成节点应急凭据', 'Generate Node Emergency Credentials')} size="md" onClose={onClose} busy={busy}>
      <form className="space-y-4" onSubmit={(event) => void submit(event)}>
        <div className="space-y-2 text-xs leading-5 text-slate-600 dark:text-slate-300">
          <p className="font-medium text-slate-900 dark:text-slate-100">{cluster.name}</p>
          <p>{product === 'vault'
            ? tr('为本次导出独立签发无过期时间的 Root Token，连同当前解封分片和 CA 一起加密，写入所有已安装的 Vault 节点。', 'Issue a separate non-expiring Root Token and encrypt it with the current unseal shares and CA for all installed Vault nodes.')
            : product === 'consul'
              ? tr('将最高权限 Management Token、Gossip Key 及 TLS 证书材料加密，写入所有已安装的 Consul Server 节点。', 'Encrypt the Management Token, Gossip Key and TLS material for every installed Consul Server node.')
              : tr('将最高权限 Management Token 及连接所需的 TLS 材料加密，写入所有已安装的 Server 节点（含 Server+Client）。', 'Encrypt the highest-privilege Management Token and required TLS material for every installed Server node, including Server+Client nodes.')}</p>
          <p>{tr('包内 README.md 提供完整的 OpenSSL 解密和 CLI 使用命令。每次执行覆盖节点上的旧包；加密密码仅用于本次生成，不予保存。', 'README.md in the package includes OpenSSL decryption and CLI commands. Each run replaces the previous package; the encryption password is used only for this export and is not saved.')}</p>
          <code className="block break-all rounded-lg bg-slate-100 px-3 py-2 text-[11px] dark:bg-slate-800">{path}</code>
        </div>
        <ErrorAlert message={error} />
        <SecretInput label={tr('当前管理员密码', 'Current Admin Password')} required value={currentPassword} onChangeValue={setCurrentPassword} disabled={busy} autoComplete="current-password" />
        <SecretInput label={tr('加密密码（至少 6 个字符）', 'Encryption Password (At Least 6 Characters)')} required value={passphrase} onChangeValue={setPassphrase} disabled={busy} autoComplete="new-password" />
        <SecretInput label={tr('确认加密密码', 'Confirm Encryption Password')} required value={confirmation} onChangeValue={setConfirmation} disabled={busy} autoComplete="new-password" />
        <div className="flex justify-end gap-2">
          <Button type="button" disabled={busy} onClick={onClose}>{tr('取消', 'Cancel')}</Button>
          <Button type="submit" variant="primary" loading={busy}>{tr('生成并覆盖节点包', 'Generate and Replace Node Packages')}</Button>
        </div>
      </form>
    </Modal>
  );
}
