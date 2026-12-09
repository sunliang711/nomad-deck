import { Lock, Unlock } from 'lucide-react';
import { initVault, unsealVault, sealVault, updateVaultCustody, rekeyVault, recoverVaultAdminToken, downloadVaultCustodyBackup } from '../../api/vault.ts';
import { Badge, Button, Card, EmptyState, Switch, TermLabel, statusTone } from '../../components/ui';
import { fmtTime } from '../../lib/api';
import type { VaultPageState } from './useVaultPage';

/** Init & key custody tab: custody state, unsealing, rekey and emergency credentials. */
export function VaultCustodyTab({ v }: { v: VaultPageState }) {
  const { selectedId, status, gens, setErr, setPwAction, setDlModal, setDlPw, setDlPass, setDlErr, toast, askConfirm, loadDetail, cluster, custody, handleIssueRootToken, isAdmin, locale, tr, openTask } = v;
  const isInitialized = (status?.init_state || cluster.init_state) === 'initialized';
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <Card title={tr('托管状态与日常解封', 'Custody Status & Unsealing')}>
        <div className="space-y-5 text-xs">
          <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-3 rounded-xl border border-slate-200/80 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-950/40">
            <dt className="text-slate-500">
              <TermLabel term={tr('当前代际', 'Generation')} tip={tr('每次执行 Rekey 会生成新的密钥代际（Generation），旧代际历史仅保留审计轨迹。', 'Each Rekey produces a new key generation; prior generations remain for audit trail only.')} />
            </dt>
            <dd className="font-mono font-semibold text-slate-900 dark:text-slate-100">
              {custody.seal_generation ? `#${custody.seal_generation}` : tr('尚未初始化', 'Not initialized')}
            </dd>
            <dt className="text-slate-500">
              <TermLabel term={tr('自动解封', 'Auto-Unseal')} tip={tr('开启后控制面在巡检发现 Vault 节点被密封时自动下发托管分片完成 Unseal。', 'When enabled, the control plane automatically submits custodied unseal shares when a Vault node seals.')} />
            </dt>
            <dd className="flex items-center gap-2.5">
              {isAdmin ? (
                <Switch
                  checked={Boolean(custody.auto_unseal_by_deck)}
                  label={tr('自动解封开关', 'Auto-Unseal Toggle')}
                  onChange={(next) =>
                    void updateVaultCustody(selectedId, { auto_unseal_by_deck: next })
                      .then(() => {
                        toast.success(next ? tr('已开启自动解封', 'Auto-unseal enabled') : tr('已关闭自动解封', 'Auto-unseal disabled'));
                        return loadDetail();
                      })
                      .catch((ex) => setErr(ex.message))
                  }
                />
              ) : null}
              <Badge tone={custody.auto_unseal_by_deck ? 'green' : 'amber'}>
                {custody.auto_unseal_by_deck ? tr('已开启', 'Enabled') : tr('已关闭', 'Disabled')}
              </Badge>
            </dd>
            <dt className="text-slate-500">
              <TermLabel term={tr('运维 Token 到期', 'Admin Token Expiry')} tip={tr('控制面持有的定期续期管理员 Token（非永久 Root Token），用于日常策略/KV 管理。', 'Renewable operational admin token held by the control plane for day-to-day policy/KV operations.')} />
            </dt>
            <dd className="text-slate-700 dark:text-slate-200">{fmtTime(custody.admin_token_expires_at, locale)}</dd>
          </dl>

          {custody.unseal_suppressed_reason && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/50 dark:text-amber-200">
              <span>{tr('抑制原因：', 'Suppressed: ')}{custody.unseal_suppressed_reason}</span>
              {isAdmin && (
                <Button
                  size="sm"
                  onClick={() =>
                    setPwAction({
                      title: tr('解除自动解封抑制', 'Clear Auto-Unseal Suppression'),
                      run: async (pw) => {
                        await updateVaultCustody(selectedId, { clear_suppression: true, current_password: pw });
                        await loadDetail();
                      },
                    })
                  }
                >
                  {tr('解除抑制', 'Clear Suppression')}
                </Button>
              )}
            </div>
          )}

          {isAdmin && (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="font-semibold text-slate-800 dark:text-slate-100">{tr('初始化与密封控制', 'Initialization & Seal Controls')}</div>
                <div className="flex flex-wrap gap-2">
                  {!isInitialized && (
                    <Button
                      variant="primary"
                      onClick={() =>
                        void initVault(selectedId, { key_shares: 5, key_threshold: 3 })
                          .then((r) => r.task?.id && openTask(r.task.id, tr('初始化 Vault 托管', 'Initialize Vault Custody')))
                          .catch((ex) => setErr(ex.message))
                      }
                    >
                      {tr('一键初始化托管', 'Initialize & Custody')}
                    </Button>
                  )}
                  <Button
                    disabled={!isInitialized}
                    onClick={() =>
                      void unsealVault(selectedId, {})
                        .then((r) => r.task?.id && openTask(r.task.id, tr('解封 Vault 集群', 'Unseal Vault Cluster')))
                        .catch((ex) => setErr(ex.message))
                    }
                  >
                    <Unlock className="h-3.5 w-3.5" /> {tr('全集群解封', 'Unseal Cluster')}
                  </Button>
                  <Button
                    variant="danger-outline"
                    disabled={!isInitialized}
                    onClick={async () => {
                      if (!(await askConfirm(tr('确定要安全封存整个 Vault 集群吗？封存后将暂停对外提供密钥读写服务。', 'Seal the entire Vault cluster? Secret reads/writes will stop until unsealed.'), { title: tr('封存 Vault 集群', 'Seal Vault Cluster'), confirmText: tr('确认封存', 'Seal'), danger: true }))) return;
                      void sealVault(selectedId, {})
                        .then((r) => r.task?.id && openTask(r.task.id, tr('封存 Vault 集群', 'Seal Vault Cluster')))
                        .catch((ex) => setErr(ex.message));
                    }}
                  >
                    <Lock className="h-3.5 w-3.5" /> {tr('安全封存', 'Seal Cluster')}
                  </Button>
                </div>
              </div>

              <div className="border-t border-slate-200 pt-3.5 space-y-2 dark:border-slate-800">
                <div className="font-semibold text-slate-800 dark:text-slate-100">{tr('密钥轮换与应急凭据', 'Key Rotation & Emergency Credentials')}</div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={!isInitialized}
                    onClick={() =>
                      setPwAction({
                        title: tr('确认执行 Vault Rekey 密钥轮换', 'Confirm Vault Rekey'),
                        run: async (pw) => {
                          const r = await rekeyVault(selectedId, { current_password: pw });
                          if (r.task?.id) openTask(r.task.id, 'Vault Rekey');
                        },
                      })
                    }
                  >
                    {tr('Rekey 轮换', 'Rekey Cluster')}
                  </Button>
                  <Button
                    disabled={!isInitialized}
                    onClick={() =>
                      setPwAction({
                        title: tr('确认应急重签 Vault 运维 Token', 'Recover Vault Admin Token'),
                        run: async (pw) => {
                          const r = await recoverVaultAdminToken(selectedId, pw);
                          if (r.task?.id) openTask(r.task.id, tr('重签 Vault 运维 Token', 'Recover Vault Admin Token'));
                        },
                      })
                    }
                  >
                    {tr('应急重签运维 Token', 'Recover Admin Token')}
                  </Button>
                  <Button
                    disabled={!isInitialized}
                    onClick={handleIssueRootToken}
                  >
                    {tr('签发临时 Root Token', 'Issue Root Token')}
                  </Button>
                  <Button
                    disabled={!isInitialized}
                    onClick={() => {
                      setDlPw('');
                      setDlPass('');
                      setDlErr('');
                      setDlModal({
                        title: tr('导出 Vault 离线紧急备份 (.ndvkb)', 'Export Vault Offline Recovery Backup (.ndvkb)'),
                        run: async (pw, passphrase) => {
                          await downloadVaultCustodyBackup(selectedId, { current_password: pw, passphrase }, `${cluster.name}.ndvkb`);
                        },
                      });
                    }}
                  >
                    {tr('导出离线备份', 'Export Offline Backup')}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      </Card>

      <Card title={tr('Unseal Key 代际历史', 'Unseal Key Generations')}>
        {gens.length === 0 ? (
          <EmptyState title={tr('暂无密钥代际', 'No Key Generations')} description={tr('完成首次初始化后，这里会记录每次生成或 Rekey 的密钥代际与门限。', 'Key generations and Shamir thresholds from initialization and rekeys appear here.')} />
        ) : (
          <div className="space-y-2 text-xs">
            {gens.map((g) => (
              <div key={g.generation} className="flex items-center justify-between rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                <span className="font-medium text-slate-800 dark:text-slate-100">
                  {tr(`代际 #${g.generation}（门限 ${g.key_threshold} / 共 ${g.key_shares} 份）`, `Generation #${g.generation} (Threshold ${g.key_threshold} / ${g.key_shares} shares)`)}
                </span>
                <Badge tone={statusTone(g.state)}>{g.state === 'active' ? tr('当前生效', 'Active') : g.state}</Badge>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
