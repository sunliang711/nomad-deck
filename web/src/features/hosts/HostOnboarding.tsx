import { Copy, Plus } from 'lucide-react';
import { setupCommandForKey } from './format';
import { Button } from '../../components/UI';
import type { InfraPageState } from './useInfraPage';

/** First-host onboarding steps shown when no host is registered. */
export function HostOnboarding({ v }: { v: InfraPageState }) {
  const { isAdmin, tr, keys, openAddNode, copyText } = v;
  const defKey = keys.find((k) => k.is_default) || keys[0];
  const authCmd = setupCommandForKey(defKey);
  return (
    <div className="space-y-6 py-2">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{tr('接入你的第一台 Linux 主机', 'Enroll Your First Linux Host')}</h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {tr('控制面通过 SSH 管理集群。1 台主机即可单机体验，准备 3 台主机可组建高可用集群。', 'The control plane manages clusters via SSH. 1 host is enough for single-node testing; 3 hosts enable HA clusters.')}
          </p>
        </div>
        {isAdmin && (
          <Button variant="primary" onClick={openAddNode}>
            <Plus className="h-4 w-4" />
            <span>{tr('新增第一台主机', 'Add First Host')}</span>
          </Button>
        )}
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-2">
          <div className="font-semibold text-indigo-600 dark:text-indigo-300">{tr('1. 准备 SSH 授权', '1. Prepare SSH Auth')}</div>
          <p className="leading-5 text-slate-500 dark:text-slate-400">
            {defKey
              ? tr(`已就绪默认密钥「${defKey.name}」。有密码可在新增主机时选填一次性密码自动推送；无密码请复制下方授权命令到目标机执行。`, `Default key "${defKey.name}" is ready. Enter a one-time SSH password when adding a host to push it automatically, or run the command below manually.`)
              : tr('前往「SSH 密钥库」生成或导入私钥。', 'Go to the "SSH Keys" tab to generate or import a key.')}
          </p>
          {defKey && (
            <Button size="sm" onClick={() => copyText(authCmd, tr('已复制目标主机授权命令', 'Copied host setup command'))}>
              <Copy className="h-3 w-3" /> {tr('复制授权命令', 'Copy Setup Command')}
            </Button>
          )}
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-1.5">
          <div className="font-semibold text-indigo-600 dark:text-indigo-300">{tr('2. 登记主机地址', '2. Register Host')}</div>
          <p className="leading-5 text-slate-500 dark:text-slate-400">
            {tr('点击右上角「新增第一台主机」，填入主机名称、IP 或域名及 SSH 用户；有一次性密码也可一并填入推送公钥。', 'Click "Add First Host" and enter name, IP/hostname, and SSH user; optionally provide a one-time password to push the key.')}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-1.5">
          <div className="font-semibold text-indigo-600 dark:text-indigo-300">{tr('3. 自动探测与建群', '3. Auto Probe & Deploy')}</div>
          <p className="leading-5 text-slate-500 dark:text-slate-400">
            {tr('保存后将自动探测系统、内存与时间同步；确认「在线」后即可前往创建 Nomad 或 Vault 集群。', 'OS, memory, and clock sync are probed automatically. Once Online, proceed to create Nomad or Vault clusters.')}
          </p>
        </div>
      </div>
    </div>
  );
}
