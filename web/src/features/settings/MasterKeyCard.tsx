import { RefreshCw, RotateCw } from 'lucide-react';
import { Button, Card, StatusBadge, TermLabel } from '../../components/ui';
import type { SettingsPageState } from './useSettingsPage';

/** Master key status and rotation (administrators). */
export function MasterKeyCard({ v }: { v: SettingsPageState }) {
  const { loading, masterKey, setShowRotatePw, tab, load, highlightClass, isAdmin, tr } = v;
  return (
    <>
              {tab === 'security' && isAdmin && masterKey && (
                <div data-setting-focus="security-master-key" className={highlightClass('security-master-key')}>
                <Card
                  title={
                    <TermLabel
                      term={tr('主密钥状态与在线轮换', 'Master Key Status & Rotation')}
                      tip={tr('控制面使用主密钥通过 AES-GCM 加密 SSH 私钥、Vault Unseal Key 和灾备密码；轮换会用新密钥重加密库内全部密文与快照签名。', 'The master key encrypts SSH private keys, Vault unseal keys, and backup secrets via AES-GCM; rotation re-encrypts all records and snapshot signatures.')}
                    />
                  }
                  actions={
                    <Button size="sm" onClick={() => void load()} loading={loading}>
                      {!loading && <RefreshCw className="h-3.5 w-3.5" />}
                      <span>{tr('刷新', 'Refresh')}</span>
                    </Button>
                  }
                >
                  <div className="space-y-3 text-xs">
                    <div className="flex justify-between items-center py-1 border-b border-slate-100 dark:border-slate-800">
                      <span className="text-slate-500">{tr('当前主密钥', 'Current Master Key')}</span>
                      <span className="font-mono font-medium">
                        {masterKey.primary_key_id} ({masterKey.primary_source})
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-1 border-b border-slate-100 dark:border-slate-800">
                      <span className="text-slate-500">{tr('待轮换新密钥', 'Pending Next Key')}</span>
                      <span className="font-mono">
                        {masterKey.next_key_id ? `${masterKey.next_key_id} (${masterKey.next_source})` : tr('未加载', 'Not loaded')}
                      </span>
                    </div>
                    {masterKey.journal && (
                      <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/70 dark:border-slate-800 p-3">
                        {tr('轮换进度：', 'Rotation progress: ')}<StatusBadge value={masterKey.journal.state} />{' '}
                        <span className="ml-2">
                          {tr(
                            `重加密记录 ${masterKey.journal.progress?.reencrypted_rows || 0} 条 · 快照 ${masterKey.journal.progress?.snapshots_done || 0}/${masterKey.journal.progress?.snapshots_total || 0}`,
                            `Re-encrypted ${masterKey.journal.progress?.reencrypted_rows || 0} row(s) · Snapshots ${masterKey.journal.progress?.snapshots_done || 0}/${masterKey.journal.progress?.snapshots_total || 0}`,
                          )}
                        </span>
                      </div>
                    )}
                    {masterKey.next_steps && <p className="text-slate-600 dark:text-slate-300 leading-relaxed">{masterKey.next_steps}</p>}
                    <Button
                      variant="primary"
                      disabled={!masterKey.rotation_ready || masterKey.running}
                      onClick={() => setShowRotatePw(true)}
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                      <span>{tr('发起主密钥轮换', 'Rotate Master Key')}</span>
                    </Button>
                  </div>
                </Card>
                </div>
              )}
    </>
  );
}
