import { timeSyncLabelOf } from './format';
import { Card, TermLabel } from '../../components/UI';
import { HostPreflightBanner } from './HostPreflightBanner';
import type { HostRecord, InfraPageState } from './useInfraPage';
import type { HostDetailView } from './detailView';

/** Preflight check details. */
export function HostPreflightTab({ v, dn, d }: { v: InfraPageState; dn: HostRecord; d: HostDetailView }) {
  const { locale, tr } = v;
  const { dp, missingTools, optWritable, swapEncrypted, isRootUser } = d;
  return (
    <>
                  <div className="space-y-4">
                    <HostPreflightBanner v={v} dn={dn} d={d} />
                    <Card title={tr('环境预检明细', 'Preflight Check Details')}>
                      <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3.5 text-xs">
                        <div>
                          <dt className="text-slate-500"><TermLabel term={tr('时间同步', 'Clock Sync')} tip={tr('Raft 一致性依赖各节点系统时间同步（chrony / systemd-timesyncd），偏差过大会导致选举抖动或 TLS 校验异常。', 'Raft consensus depends on synchronized clocks (chrony / systemd-timesyncd); large skew causes leader elections or TLS failures.')} /></dt>
                          <dd className={`mt-0.5 font-medium ${dn.time_sync === 'synced' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                            {timeSyncLabelOf(dn.time_sync, locale)} ({dn.clock_skew_ms ?? 0} ms)
                          </dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">{tr('提权权限（sudo）', 'Privilege (sudo)')}</dt>
                          <dd className="mt-0.5 text-slate-900 dark:text-slate-100">
                            {isRootUser ? tr('root 直连', 'Direct root') : dn.sudo_ready ? tr('免密 sudo 就绪', 'Passwordless sudo ready') : dn.use_sudo ? tr('未就绪（需 NOPASSWD）', 'Not ready (NOPASSWD needed)') : tr('未启用', 'Disabled')}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">{tr('SELinux 模式', 'SELinux Mode')}</dt>
                          <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">{dn.selinux_mode || '-'}</dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">
                            <TermLabel
                              term={tr('Swap 交换空间', 'Swap Memory')}
                              tip={tr('Vault 默认使用 disable_mlock，若启用未加密 Swap，内存中的密钥可能被换出到磁盘；仅部署 Nomad 可忽略。部署 Vault 建议执行 sudo swapoff -a 并注释 /etc/fstab 中的 swap 行，或改用 dm-crypt 加密 Swap。', 'Vault defaults to disable_mlock; unencrypted swap may page secrets to disk (ignored for Nomad-only nodes). Disable swap or use dm-crypt for Vault.')}
                            />
                          </dt>
                          <dd className="mt-0.5 text-slate-900 dark:text-slate-100">
                            {dn.status === 'unknown' ? '-' : dn.swap_enabled ? (swapEncrypted ? tr('已启用（已加密）', 'Enabled (encrypted)') : tr('已启用（未加密）', 'Enabled (unencrypted)')) : tr('已禁用', 'Disabled')}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">{tr('/opt/nomad-deck 目录', '/opt/nomad-deck Dir')}</dt>
                          <dd className="mt-0.5 text-slate-900 dark:text-slate-100">
                            {optWritable === null ? '-' : optWritable ? tr('可写', 'Writable') : tr('不可写', 'Not writable')}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">{tr('基础命令检查', 'Base Tools')}</dt>
                          <dd className="mt-0.5 text-slate-900 dark:text-slate-100">
                            {dp ? (missingTools.length === 0 ? tr('完整', 'Complete') : tr(`缺少：${missingTools.join('、')}`, `Missing: ${missingTools.join(', ')}`)) : '-'}
                          </dd>
                        </div>
                      </dl>
                    </Card>
                  </div>
    </>
  );
}
