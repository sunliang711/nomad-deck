import {
  AlertTriangle,
} from 'lucide-react';
import {
  Button,
} from '../../components/ui';
import type { IntegrationsPageState } from './useIntegrationsPage';

/** Notice that drafts or drift need an apply. */
export function IntegrationApplyBanner({ v }: { v: IntegrationsPageState }) {
  const { applying, items, deletePending, applyPending, applyIntegration, isDrifted, driftReasons, isAdmin, tr } = v;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50/90 px-4 py-3 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100"
    >
      <div className="flex items-start gap-2 min-w-0">
        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-300" />
        <div className="space-y-1">
          <div>
            {isDrifted
              ? tr(
                  <>检测到 Vault/Nomad <strong>CA 证书或联动地址已变更（配置漂移）</strong>，请点击右侧「重新应用联动」同步最新 CA，否则新任务或节点认证会失败。</>,
                  <>Detected <strong>CA certificate or address drift</strong> between Vault and Nomad. Click &quot;Re-apply Integration&quot; to sync the updated CA and config.</>,
                )
              : tr(
                  <>当前联动或部分 Role 处于<strong>待应用（草稿/异常）</strong>状态，尚未下发到 Nomad 和 Vault 集群。请先点击「应用联动」，否则 Job 运行时无法获取密钥。</>,
                  <>This integration or some roles are <strong>pending apply</strong> and not yet synced to Nomad & Vault. Click &quot;Apply Integration&quot; before submitting jobs.</>,
                )}
          </div>
          {isDrifted && driftReasons.length > 0 && (
            <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-amber-900 dark:text-amber-200">
              {driftReasons.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {isAdmin && (
        <Button size="sm" variant="primary" loading={applying} disabled={applyPending || deletePending} onClick={() => void applyIntegration()}>
          {applyPending
            ? tr('正在应用…', 'Applying...')
            : isDrifted
              ? tr('重新应用联动', 'Re-apply Integration')
              : tr('立即应用联动', 'Apply Integration')}
        </Button>
      )}
    </div>
  );
}
