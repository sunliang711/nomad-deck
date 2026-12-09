import { Copy } from 'lucide-react';
import { setupCommandForKey } from './format';
import {
  Button,
  ErrorAlert,
  Input,
  Modal,
  SecretInput,
  Select,
  TermLabel,
} from '../../components/UI';
import type { InfraPageState } from './useInfraPage';

/** Add or edit a host, with optional key push and probe. */
export function HostEditModal({ v }: { v: InfraPageState }) {
  const { tr, keys, nodeModalErr, setNodeModalErr, formBusy, showNodeModal, editingNode, nodeForm, setNodeForm, oneTimePassword, setOneTimePassword, saveAndTest, setSaveAndTest, closeNodeModal, saveNode, copyText } = v;
  const selectedKey = keys.find((k) => k.id === nodeForm.ssh_key_id) || keys.find((k) => k.is_default) || keys[0];
  const selectedKeyCmd = setupCommandForKey(selectedKey);
  const submitLabel =
    oneTimePassword !== ''
      ? saveAndTest
        ? tr('保存、推送公钥并测试', 'Save, Push Key & Test')
        : tr('保存并推送公钥', 'Save & Push Key')
      : saveAndTest
        ? tr('保存并测试连接', 'Save & Test SSH')
        : tr('保存', 'Save');
  const authSetupSection = selectedKey && (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/40">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">{tr('SSH 公钥认证准备', 'SSH Public Key Setup')}</span>
        <span className="text-[11px] text-slate-500 dark:text-slate-400">{tr('支持一次性密码自动推送，或无密码手动配置', 'Auto-push via one-time password, or configure manually')}</span>
      </div>
      <SecretInput
        label={tr('一次性 SSH 密码（可选，用于自动推送公钥）', 'One-Time SSH Password (optional, auto-pushes public key)')}
        placeholder={tr('有密码可在此填写；无密码或已授权请留空', 'Enter if password login is enabled; leave blank otherwise')}
        autoComplete="new-password"
        resetKey={`${showNodeModal}:${editingNode?.id || 'new'}`}
        value={oneTimePassword}
        onChangeValue={setOneTimePassword}
        hint={tr('仅本次在内存中使用以写入目标主机 ~/.ssh/authorized_keys，不会保存或记入审计日志。', 'Used in memory once to append to ~/.ssh/authorized_keys; never persisted or logged.')}
      />
      <div className="space-y-2 rounded-lg border border-slate-200/90 bg-white px-3 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900/70">
        <p className="leading-5 text-slate-600 dark:text-slate-300">
          {oneTimePassword !== ''
            ? tr(`已填写一次性密码，保存时将自动推送密钥「${selectedKey.name}」的公钥。`, `One-time password provided — key "${selectedKey.name}" will be pushed on save.`)
            : tr(`机器没有密码或已禁用密码登录？请先在目标主机执行授权命令，或手动配置密钥「${selectedKey.name}」的公钥：`, `No password or password login disabled? Run the setup command on the host first or add "${selectedKey.name}" manually:`)}
        </p>
        <div className="flex flex-wrap gap-1.5">
          <Button type="button" size="sm" onClick={() => copyText(selectedKeyCmd, tr('已复制目标主机授权命令', 'Copied host setup command'))}>
            <Copy className="h-3 w-3" /> {tr('复制授权命令', 'Copy Setup Command')}
          </Button>
          <Button type="button" size="sm" onClick={() => copyText(selectedKey.public_key, tr('已复制公钥', 'Copied public key'))}>
            <Copy className="h-3 w-3" /> {tr('复制公钥', 'Copy Public Key')}
          </Button>
        </div>
        <details className="pt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
          <summary className="cursor-pointer select-none hover:text-slate-700 dark:hover:text-slate-200">
            {tr('查看手动授权命令', 'Show manual setup command')}
          </summary>
          <code className="mt-1.5 block select-all break-all rounded-lg bg-slate-900 p-2.5 font-mono text-[11px] leading-relaxed text-slate-100 dark:bg-slate-950">
            {selectedKeyCmd}
          </code>
        </details>
      </div>
    </div>
  );

  return (
    <Modal
      open={showNodeModal}
      title={editingNode ? tr('编辑主机', 'Edit Host') : tr('新增 Linux 主机', 'Add Linux Host')}
      busy={formBusy}
      onClose={closeNodeModal}
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" disabled={formBusy} onClick={closeNodeModal}>{tr('取消', 'Cancel')}</Button>
          <Button type="submit" form="node-form" variant="primary" loading={formBusy}>{submitLabel}</Button>
        </div>
      }
    >
      <form id="node-form" onSubmit={saveNode} className="space-y-3.5">
        <ErrorAlert message={nodeModalErr} onClose={() => setNodeModalErr('')} />
        <Input label={tr('主机名称', 'Host Name')} required placeholder={tr('例：node-1', 'e.g. node-1')} value={nodeForm.name} onChange={(e) => setNodeForm({ ...nodeForm, name: e.target.value })} />
        <div className="grid grid-cols-3 gap-2.5">
          <div className="col-span-2">
            <Input label={tr('主机地址 (IP/域名)', 'Host Address (IP / Domain)')} required placeholder={tr('例：10.0.1.10', 'e.g. 10.0.1.10')} value={nodeForm.host} onChange={(e) => setNodeForm({ ...nodeForm, host: e.target.value })} />
          </div>
          <Input
            label={tr('SSH 端口', 'SSH Port')}
            type="number"
            min={1}
            max={65535}
            required
            value={nodeForm.ssh_port}
            onChange={(e) => setNodeForm({ ...nodeForm, ssh_port: Number(e.target.value) })}
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label={
              <TermLabel
                term={tr('SSH 用户', 'SSH User')}
                tip={tr('请使用 root 或具有免密 sudo 权限的用户。', 'Use root or a user with passwordless sudo privileges.')}
              />
            }
            autoComplete="off"
            required
            placeholder={tr('例：root', 'e.g. root')}
            value={nodeForm.ssh_user}
            onChange={(e) => setNodeForm({ ...nodeForm, ssh_user: e.target.value })}
          />
          <Select label={tr('SSH 密钥', 'SSH Key')} value={nodeForm.ssh_key_id} onChange={(e) => setNodeForm({ ...nodeForm, ssh_key_id: e.target.value })}>
            {keys.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </Select>
        </div>
        {editingNode?.status === 'online' ? (
          <details className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
            <summary className="cursor-pointer select-none text-xs font-medium text-slate-700 dark:text-slate-300">
              {tr('重新推送或手动配置 SSH 公钥（可选）', 'Re-push or manually configure SSH public key (optional)')}
            </summary>
            <div className="mt-3">{authSetupSection}</div>
          </details>
        ) : (
          authSetupSection
        )}
        <div className="space-y-2 pt-0.5">
          {nodeForm.ssh_user.trim() !== 'root' ? (
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={nodeForm.use_sudo}
                onChange={(e) => setNodeForm({ ...nodeForm, use_sudo: e.target.checked })}
              />
              <span>{tr('使用免密 sudo（非 root 用户安装服务时需要）', 'Use passwordless sudo (required for non-root installation)')}</span>
            </label>
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400">{tr('当前使用 root 登录，将直接管理服务，无需 sudo 提权。', 'Connecting as root — services are managed directly without sudo.')}</p>
          )}
          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={saveAndTest}
              onChange={(e) => setSaveAndTest(e.target.checked)}
            />
            <span>{tr('保存后立即测试 SSH 连接并探测环境', 'Test SSH connection and probe host after saving')}</span>
          </label>
        </div>
        <Input label={tr('备注（可选）', 'Notes (optional)')} placeholder={tr('用途说明或机房位置', 'Role notes or rack location')} value={nodeForm.notes} onChange={(e) => setNodeForm({ ...nodeForm, notes: e.target.value })} />
      </form>
    </Modal>
  );
}
