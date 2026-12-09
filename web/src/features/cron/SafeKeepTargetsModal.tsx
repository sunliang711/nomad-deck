import { Link } from 'react-router-dom';
import { revealBackupSecret } from '../../api/backup.ts';
import { BundleSelectionFields } from '../../components/BundleSelection';
import { Button, Input, Modal, SecretInput, Select, TermLabel } from '../../components/ui';
import { defaultSafeKeepTarget } from './cronConstants';
import type { CronPageState } from './useCronPage';

/** SafeKeep disaster recovery targets and encryption. */
export function SafeKeepTargetsModal({ v }: { v: CronPageState }) {
  const { backupCfg, runs, showDrModal, setShowDrModal, bkPass, setBkPass, setBkPassTouched, bkSelection, setBkSelection, skForm, setSkForm, skTest, safekeepTargets, safeKeepSyncTip, safeKeepAsyncTip, safeKeepModeTip, testSafeKeepTarget, saveDrConfig, tr } = v;
  return (
    <Modal open={showDrModal} title={tr('SafeKeep 灾备目标与加密配置', 'SafeKeep DR Targets & Encryption')} onClose={() => setShowDrModal(false)} wide>
      <div className="space-y-4 text-xs">
        <div className="flex items-center justify-between gap-2 text-slate-500 dark:text-slate-400">
          <span>{tr('配置控制面与 Raft 快照异地灾备的 SafeKeep 网关（是否定时执行由对应定时任务开关控制）。', 'Configure SafeKeep gateways for offsite DR of control-plane and Raft snapshots (scheduled runs are controlled by the cron job toggle).')}</span>
          <Link to="/migration-backup" className="text-indigo-600 hover:underline dark:text-indigo-400 shrink-0">
            {tr('前往环境迁移页', 'Open Migration & Backup')}
          </Link>
        </div>
        <SecretInput
          label={tr('灾备加密口令（可选，填写则至少 6 位）', 'DR Encryption Passphrase (optional, min 6 chars)')}
          value={bkPass}
          hasStoredValue={Boolean(backupCfg?.passphrase_set)}
          resetKey={showDrModal ? 'open' : 'closed'}
          onChangeValue={(v) => {
            setBkPass(v);
            setBkPassTouched(true);
          }}
          onRevealStored={async () => {
            const r = await revealBackupSecret({ kind: 'passphrase' });
            return r.secret || '';
          }}
        />

        {showDrModal && <BundleSelectionFields value={bkSelection} onChange={setBkSelection} />}

        {safekeepTargets.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {safekeepTargets.map((t: any) => (
              <Button
                key={t.id}
                size="sm"
                variant={skForm.id === t.id ? 'primary' : 'secondary'}
                onClick={() => setSkForm({ ...defaultSafeKeepTarget, ...t, safekeep_api_key: '' })}
              >
                {t.name}
              </Button>
            ))}
            <Button size="sm" onClick={() => setSkForm({ ...defaultSafeKeepTarget })}>
              {tr('+ 新建 SafeKeep 目标', '+ New SafeKeep Target')}
            </Button>
          </div>
        )}

        <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-800">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label={tr('目标名称', 'Target Name')}
              placeholder={tr('例：SafeKeep-DR', 'e.g. SafeKeep-DR')}
              value={skForm.name}
              onChange={(e) => setSkForm({ ...skForm, name: e.target.value })}
            />
            <Input
              label={tr('SafeKeep 服务地址', 'SafeKeep Endpoint URL')}
              placeholder={tr('例：https://safekeep.example.com:8080', 'e.g. https://safekeep.example.com:8080')}
              value={skForm.safekeep_url}
              onChange={(e) => setSkForm({ ...skForm, safekeep_url: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <SecretInput
              label="SafeKeep X-API-Key"
              value={skForm.safekeep_api_key || ''}
              hasStoredValue={Boolean(skForm.safekeep_api_key_set)}
              resetKey={skForm.id || 'new'}
              onChangeValue={(v) => setSkForm({ ...skForm, safekeep_api_key: v })}
              onRevealStored={
                skForm.id && skForm.safekeep_api_key_set
                  ? async () => {
                      const r = await revealBackupSecret({
                        kind: 'target_secret',
                        target_id: skForm.id,
                      });
                      return r.secret || '';
                    }
                  : undefined
              }
            />
            <Input
              label={tr('远端子路径 (X-Backup-Path)', 'Remote Subpath (X-Backup-Path)')}
              value={skForm.safekeep_subpath || ''}
              onChange={(e) => setSkForm({ ...skForm, safekeep_subpath: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Input
              label={tr('上游目标 (X-Backup-Targets)', 'Upstream Targets (X-Backup-Targets)')}
              placeholder={tr('默认：SafeKeep 默认', 'Default: SafeKeep default')}
              value={skForm.safekeep_targets || ''}
              onChange={(e) => setSkForm({ ...skForm, safekeep_targets: e.target.value })}
            />
            <Select
              label={<TermLabel term={tr('模式 (X-Backup-Mode)', 'Mode (X-Backup-Mode)')} tip={safeKeepModeTip} />}
              value={skForm.safekeep_mode || 'sync'}
              onChange={(e) => setSkForm({ ...skForm, safekeep_mode: e.target.value })}
            >
              <option value="sync" title={safeKeepSyncTip}>sync</option>
              <option value="async" title={safeKeepAsyncTip}>async</option>
            </Select>
            <label className="flex items-center gap-1.5 pt-5">
              <input
                type="checkbox"
                checked={Boolean(skForm.safekeep_insecure_tls)}
                onChange={(e) => setSkForm({ ...skForm, safekeep_insecure_tls: e.target.checked })}
              />
              <span>{tr('跳过 TLS 校验', 'Skip TLS verify')}</span>
            </label>
          </div>
          {skTest && (
            <div className="rounded-lg bg-slate-100 p-2.5 dark:bg-slate-950">
              {tr('测试结果：', 'Test Result: ')}<b>{skTest.ok ? tr('连通正常', 'Reachable') : tr('失败', 'Failed')}</b>（{skTest.latency_ms} ms）
              {skTest.error && <span className="ml-2 text-rose-600">{skTest.error}</span>}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" onClick={() => setShowDrModal(false)}>{tr('取消', 'Cancel')}</Button>
          <Button type="button" onClick={() => void testSafeKeepTarget()}>{tr('测试 SafeKeep 连通性', 'Test Connection')}</Button>
          <Button type="button" variant="primary" disabled={!bkSelection.items.length} onClick={saveDrConfig}>{tr('保存配置', 'Save')}</Button>
        </div>
      </div>
    </Modal>
  );
}
