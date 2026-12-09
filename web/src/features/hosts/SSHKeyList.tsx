import { Copy, KeyRound } from 'lucide-react';
import { deleteSSHKey, setDefaultSSHKey } from '../../api/sshKeys.ts';
import { fmtTime } from '../../lib/api';
import { setupCommandForKey } from './format';
import { Badge, Button, Card, EmptyState } from '../../components/ui';
import type { InfraPageState } from './useInfraPage';

/** SSH key library tab. */
export function SSHKeyList({ v }: { v: InfraPageState }) {
  const { isAdmin, locale, tr, toast, askConfirm, keys, setErr, setShowGenKey, setShowImportKey, load, copyText } = v;
  return (
    <>
        <Card>
          {keys.length === 0 ? (
            <EmptyState icon={<KeyRound className="h-6 w-6" />} title={tr('先准备一把 SSH 密钥', 'Set Up an SSH Key First')} description={tr('已有免密登录私钥可直接导入；也可以生成新密钥，再向主机推送公钥。', 'Import an existing private key or generate a new Ed25519 key pair to push to hosts.')} action={isAdmin && <div className="flex flex-wrap gap-2 justify-center"><Button onClick={() => { setErr(''); setShowImportKey(true); }}>{tr('导入已有私钥', 'Import Private Key')}</Button><Button variant="primary" onClick={() => { setErr(''); setShowGenKey(true); }}>{tr('生成新密钥', 'Generate Key')}</Button></div>} />
          ) : (
            <div className="space-y-3">
              {keys.map((k) => (
                <div
                  key={k.id}
                  className="flex flex-col gap-3 rounded-md border border-slate-200 p-3 text-xs sm:flex-row sm:flex-wrap sm:items-center sm:justify-between dark:border-slate-800"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <KeyRound className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                      <span className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">{k.name}</span>
                      <Badge>{k.algorithm}</Badge>
                      {k.is_default && <Badge tone="green">{tr('默认', 'Default')}</Badge>}
                    </div>
                    <div className="font-mono text-slate-500 [overflow-wrap:anywhere]">
                      {tr('指纹：', 'Fingerprint: ')}{k.fingerprint} · {tr('创建于 ', 'Created ')}{fmtTime(k.created_at, locale)}
                    </div>
                    <div className="truncate font-mono text-[11px] text-slate-500">{k.public_key}</div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Button
                      size="sm"
                      onClick={() => copyText(k.public_key, tr('已复制公钥', 'Copied public key'))}
                    >
                      <Copy className="h-3 w-3" /> {tr('复制公钥', 'Copy Public Key')}
                    </Button>
                    <Button
                      size="sm"
                      onClick={() =>
                        copyText(
                          setupCommandForKey(k),
                          tr('已复制目标机配置命令', 'Copied host setup command'),
                        )
                      }
                    >
                      {tr('复制授权命令', 'Copy Setup Command')}
                    </Button>
                    {isAdmin && !k.is_default && (
                      <Button
                        size="sm"
                        onClick={() =>
                          void setDefaultSSHKey(k.id)
                            .then(() => load())
                            .catch((ex) => setErr(ex.message))
                        }
                      >
                        {tr('设为默认', 'Set Default')}
                      </Button>
                    )}
                    {isAdmin && (
                      <Button
                        size="sm"
                        variant="danger-outline"
                        onClick={async () => {
                          if (
                            !(await askConfirm(tr(`确定要删除 SSH 密钥「${k.name}」吗？`, `Delete SSH key "${k.name}"?`), {
                              title: tr('删除 SSH 密钥', 'Delete SSH Key'),
                              confirmText: tr('确认删除', 'Delete'),
                              danger: true,
                            }))
                          ) {
                            return;
                          }
                          void deleteSSHKey(k.id)
                            .then(() => {
                              toast.success(tr(`已删除 SSH 密钥 ${k.name}`, `Deleted SSH key ${k.name}`));
                              return load();
                            })
                            .catch((ex) => toast.error(ex.message));
                        }}
                      >
                        {tr('删除', 'Delete')}
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
    </>
  );
}
