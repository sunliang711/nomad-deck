import { Copy } from 'lucide-react';
import { Badge, Button, Card, TermLabel } from '../../components/UI';
import type { HostRecord, InfraPageState } from './useInfraPage';
import type { HostDetailView } from './detailView';

/** SSH key, host key fingerprint and machine identity. */
export function HostIdentityTab({ v, dn, d }: { v: InfraPageState; dn: HostRecord; d: HostDetailView }) {
  const { isAdmin, isEn, tr, detailClonePeers, resettingMidId, resetNodeMachineID, copyText } = v;
  const { dp, sshKeyObj, aliases } = d;
  return (
    <>
                  <Card title={tr('SSH 连接与节点身份', 'SSH Connection & Host Identity')}>
                    <dl className="space-y-3.5 text-xs">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <dt className="text-slate-500">{tr('SSH 密钥', 'SSH Key')}</dt>
                          <dd className="mt-0.5 text-slate-900 dark:text-slate-100">{sshKeyObj?.name || dn.ssh_key_id || '-'}</dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">{tr('主机公钥指纹（TOFU）', 'Host Key Fingerprint (TOFU)')}</dt>
                          <dd className="mt-0.5 font-mono break-all text-slate-800 dark:text-slate-200">
                            {dn.host_key_fingerprint || tr('尚未记录（首次连接时自动信任并固定）', 'Not recorded yet (pinned automatically on first connect)')}
                          </dd>
                        </div>
                      </div>
                      <div>
                        <dt className="text-slate-500"><TermLabel term={tr('节点 ID（/etc/machine-id）', 'Machine ID (/etc/machine-id)')} tip={tr('/etc/machine-id；控制面结合硬件 UUID、网卡 MAC 与主机指纹区分克隆虚拟机与重复登记。', '/etc/machine-id; combined with hardware UUID, MAC addresses, and host key to detect cloned VMs.')} /></dt>
                        <dd className="mt-0.5 flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono break-all text-slate-800 dark:text-slate-200">{dn.machine_id || '-'}</span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {dn.machine_id && (
                              <Button size="sm" onClick={() => copyText(dn.machine_id, tr('已复制节点 ID', 'Copied machine-id'))}>
                                <Copy className="h-3 w-3" /> {tr('复制', 'Copy')}
                              </Button>
                            )}
                            {isAdmin && !dn.is_control_plane_host && (
                              <Button
                                size="sm"
                                loading={resettingMidId === dn.id}
                                onClick={() => void resetNodeMachineID(dn, detailClonePeers)}
                              >
                                {tr('重新生成', 'Regenerate')}
                              </Button>
                            )}
                          </div>
                        </dd>
                      </div>
                      {(dp?.product_uuid || (Array.isArray(dp?.mac_addrs) && dp.mac_addrs.length > 0)) && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <dt className="text-slate-500">{tr('硬件 UUID', 'Hardware UUID')}</dt>
                            <dd className="mt-0.5 font-mono break-all text-slate-800 dark:text-slate-200">
                              {dp?.product_uuid || '-'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">{tr('网卡 MAC', 'MAC Addresses')}</dt>
                            <dd className="mt-0.5 font-mono break-all text-slate-800 dark:text-slate-200">
                              {Array.isArray(dp?.mac_addrs) && dp.mac_addrs.length > 0 ? dp.mac_addrs.join(isEn ? ', ' : '、') : '-'}
                            </dd>
                          </div>
                        </div>
                      )}
                      <div>
                        <dt className="text-slate-500">{tr('地址别名', 'Address Aliases')}</dt>
                        <dd className="mt-1 flex flex-wrap gap-1.5">
                          {aliases.length > 0 ? aliases.map((a) => <Badge key={a}>{a}</Badge>) : <span className="text-slate-500">-</span>}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">{tr('备注', 'Notes')}</dt>
                        <dd className="mt-0.5 whitespace-pre-wrap text-slate-800 dark:text-slate-200">{dn.notes || '-'}</dd>
                      </div>
                    </dl>
                  </Card>
    </>
  );
}
