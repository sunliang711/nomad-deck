import { Copy } from 'lucide-react';
import { setupCommandForKey } from './format';
import { Button, ErrorAlert, Modal, SecretInput } from '../../components/UI';
import type { InfraPageState } from './useInfraPage';

/** Push the public key to a host with a one-time SSH password. */
export function PushKeyModal({ v }: { v: InfraPageState }) {
  const { tr, keys, pushModalErr, setPushModalErr, formBusy, pushNode, pushPassword, setPushPassword, pushAndTest, setPushAndTest, closePushModal, doPushKey, copyText } = v;
  const pushTargetKey = keys.find((k) => k.id === pushNode?.ssh_key_id) || keys.find((k) => k.is_default) || keys[0];
  const pushTargetCmd = setupCommandForKey(pushTargetKey);
  return (
    <Modal open={Boolean(pushNode)} title={tr(`推送公钥到 ${pushNode?.name}`, `Push Public Key to ${pushNode?.name}`)} busy={formBusy} onClose={closePushModal}>
      <form onSubmit={doPushKey} className="space-y-4">
        <ErrorAlert message={pushModalErr} onClose={() => setPushModalErr('')} />
        <p className="text-xs leading-5 text-slate-500 dark:text-slate-400">
          {tr(
            <>使用一次性 SSH 密码将关联密钥{pushTargetKey ? `「${pushTargetKey.name}」` : ''}的公钥幂等写入目标主机 <code className="font-mono">~/.ssh/authorized_keys</code>，密码仅在内存使用，不入库、不记审计。</>,
            <>Use a one-time SSH password to idempotently add key {pushTargetKey ? `"${pushTargetKey.name}"` : ''} to <code className="font-mono">~/.ssh/authorized_keys</code>. The password is only kept in memory and never stored or audited.</>,
          )}
        </p>
        <SecretInput
          label={tr('目标主机一次性 SSH 密码', 'One-Time SSH Password')}
          required
          autoComplete="new-password"
          resetKey={pushNode?.id || ''}
          value={pushPassword}
          onChangeValue={setPushPassword}
        />
        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
          <input
            type="checkbox"
            checked={pushAndTest}
            onChange={(e) => setPushAndTest(e.target.checked)}
          />
          <span>{tr('推送成功后立即测试 SSH 连接并探测环境', 'Test SSH connection and probe host after pushing')}</span>
        </label>
        {pushTargetKey && (
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-950/40">
            <p className="text-slate-500 dark:text-slate-400">
              {tr('目标主机没有密码或禁用密码登录？可复制命令手动配置公钥：', 'No password or password login disabled? Copy the command to configure manually:')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              <Button type="button" size="sm" onClick={() => copyText(pushTargetCmd, tr('已复制目标主机授权命令', 'Copied host setup command'))}>
                <Copy className="h-3 w-3" /> {tr('复制授权命令', 'Copy Setup Command')}
              </Button>
              <Button type="button" size="sm" onClick={() => copyText(pushTargetKey.public_key, tr('已复制公钥', 'Copied public key'))}>
                <Copy className="h-3 w-3" /> {tr('复制公钥', 'Copy Public Key')}
              </Button>
            </div>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" disabled={formBusy} onClick={closePushModal}>{tr('取消', 'Cancel')}</Button>
          <Button type="submit" variant="primary" loading={formBusy}>{tr('推送公钥', 'Push Key')}</Button>
        </div>
      </form>
    </Modal>
  );
}
