import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Eye,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
} from 'lucide-react';
import { fmtTime } from '../../../lib/api';
import { Badge, Button, Card } from '../../../components/ui';
import { backendLabel, slotDisplayName } from './rules';
import { FirewallPortGuard } from './FirewallPortGuard';
import type { HostFirewallState } from './useHostFirewall';

/** Display name of a chain's active slot, looked up in the saved slots so long labels are shortened. */
function activeSlotName(
  st: { active_slot_id?: string; active_label?: string },
  slots: { id: string; start: string; end: string; label?: string }[] | undefined,
): { text: string; title: string } {
  const slot = slots?.find((s) => s.id === st.active_slot_id);
  if (slot) return slotDisplayName(slot);
  const fallback = st.active_label || '';
  return { text: fallback, title: fallback };
}

/** Status, management conflicts, port guards and host environment summary. */
export function FirewallStatusCard({ v }: { v: HostFirewallState }) {
  const { isAdmin, locale, tr, view, inspecting, syncing, disabling, previewing, runInspect, conflicts, hasConflict, doPreview, doSync, doDisable, anyEnabledInSaved } = v;
  const statusBadge = () => {
    const st = view?.status || 'disabled';
    if (st === 'active') {
      return (
        <Badge tone="green">
          <ShieldCheck className="h-3.5 w-3.5" />
          {tr('已生效', 'Active')}
        </Badge>
      );
    }
    if (st === 'degraded') {
      return (
        <Badge tone="amber">
          <AlertTriangle className="h-3.5 w-3.5" />
          {tr('已生效（DNS 降级缓存）', 'Active (DNS Fallback)')}
        </Badge>
      );
    }
    if (st === 'blocked_custom_firewall') {
      return (
        <Badge tone="red">
          <ShieldAlert className="h-3.5 w-3.5" />
          {tr('已有自定义防火墙（已拒绝）', 'Custom Firewall Blocked')}
        </Badge>
      );
    }
    if (st === 'error') {
      return (
        <Badge tone="red">
          <ShieldAlert className="h-3.5 w-3.5" />
          {tr('同步异常', 'Sync Error')}
        </Badge>
      );
    }
    return (
      <Badge tone="neutral">
        <ShieldOff className="h-3.5 w-3.5" />
        {tr('未启用', 'Disabled')}
      </Badge>
    );
  };

  return (
    <>
      {/* Card 1: Status & Environment */}
      <Card
        title={
          <div className="flex flex-wrap items-center gap-2">
            <Shield className="h-4 w-4 text-indigo-500" />
            <span>{tr('防火墙状态与主机环境', 'Firewall Status & Host Environment')}</span>
            {statusBadge()}
            {view?.active_backend && (
              <Badge tone="blue">{backendLabel(view.active_backend, tr)}</Badge>
            )}
            {view?.inspect?.docker_only && !hasConflict && (
              <Badge tone="green">{tr('仅含 Docker / Nomad CNI 规则（允许接管）', 'Docker / Nomad CNI Rules Only (Eligible)')}</Badge>
            )}
          </div>
        }
        actions={
          isAdmin && (
            <>
              <Button size="sm" loading={inspecting} onClick={() => void runInspect({ silent: false, resetDraft: false })}>
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{tr('环境检测', 'Inspect Host')}</span>
              </Button>
              <Button size="sm" loading={previewing} onClick={() => void doPreview()}>
                <Eye className="h-3.5 w-3.5" />
                <span>{tr('预览规则', 'Preview Rules')}</span>
              </Button>
              {Boolean(view?.config?.input_enabled || view?.config?.forward_enabled) && !hasConflict && (
                <Button size="sm" loading={syncing} onClick={() => void doSync()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{tr('立即同步', 'Sync Now')}</span>
                </Button>
              )}
              {anyEnabledInSaved && (
                <Button size="sm" variant="danger-outline" loading={disabling} onClick={() => void doDisable()}>
                  <ShieldOff className="h-3.5 w-3.5" />
                  <span>{tr('停用并清理', 'Disable & Clean')}</span>
                </Button>
              )}
            </>
          )
        }
      >
        <div className="space-y-3.5 text-xs">
          {/* Custom Firewall Conflict Refusal Banner */}
          {hasConflict && (
            <div className="rounded-xl border border-rose-200 bg-rose-50/90 p-3.5 space-y-2 dark:border-rose-500/35 dark:bg-rose-500/10">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-rose-800 dark:text-rose-200">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  <span>
                    {tr(
                      '检测到目标主机已有非 Docker / Nomad CNI 自定义防火墙，已拒绝配置和下发规则',
                      'Existing non-Docker / non-CNI custom firewall detected; configuration and rollout refused',
                    )}
                  </span>
                </div>
                {isAdmin && (
                  <Button size="sm" loading={inspecting} onClick={() => void runInspect({ silent: false, resetDraft: false })}>
                    {tr('清理后重新检测', 'Re-check Host')}
                  </Button>
                )}
              </div>
              <p className="text-rose-700 dark:text-rose-300 leading-5">
                {tr(
                  '为避免与主机原有防火墙策略冲突，NomadDeck 仅接管空白防火墙或仅包含 Docker / Nomad CNI 自动生成规则的主机。请先在目标主机停用/清理以下冲突项后再重新检测：',
                  'To avoid conflicting with existing firewall policies, NomadDeck only manages hosts with no custom firewall (Docker and Nomad CNI auto-generated rules are excluded). Remove or disable the following items first:',
                )}
              </p>
              <ul className="list-disc pl-5 space-y-1 font-mono text-[11px] text-rose-900 dark:text-rose-200">
                {conflicts.map((c, idx) => (
                  <li key={idx}>
                    <span className="font-semibold">[{c.source}]</span> {c.summary}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {view?.last_error && !hasConflict && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              {view.last_error}
            </div>
          )}

          {view?.schedule_warnings && view.schedule_warnings.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200 space-y-1">
              {view.schedule_warnings.map((w, i) => (
                <div key={i} className="flex items-start gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Live schedule status summary when slots are configured */}
          {(view?.input_schedule?.has_slots || view?.forward_schedule?.has_slots) && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-indigo-200/80 bg-indigo-50/50 px-3.5 py-2 text-xs text-slate-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-slate-200">
              <span className="font-semibold text-indigo-700 dark:text-indigo-300">
                {tr(`分时段运行态（${view.effective_timezone || 'UTC'}）：`, `Schedule Runtime (${view.effective_timezone || 'UTC'}):`)}
              </span>
              {view.input_schedule?.has_slots && (
                <Badge tone={view.input_schedule.default_block ? 'amber' : 'blue'}>
                  INPUT:{' '}
                  {view.input_schedule.default_block
                    ? tr(`默认拦截空白时段（下次切换 ${view.input_schedule.next_switch_at || '-'}）`, `Default block gap (next: ${view.input_schedule.next_switch_at || '-'})`)
                    : (() => {
                        const name = activeSlotName(view.input_schedule, view.config?.input_slots);
                        return (
                          <span title={name.title}>
                            {tr(`命中 ${name.text}（下次切换 ${view.input_schedule.next_switch_at || '-'}）`, `Active ${name.text} (next: ${view.input_schedule.next_switch_at || '-'})`)}
                          </span>
                        );
                      })()}
                </Badge>
              )}
              {view.forward_schedule?.has_slots && (
                <Badge tone={view.forward_schedule.default_block ? 'amber' : 'blue'}>
                  FORWARD:{' '}
                  {view.forward_schedule.default_block
                    ? tr(`默认拦截空白时段（下次切换 ${view.forward_schedule.next_switch_at || '-'}）`, `Default block gap (next: ${view.forward_schedule.next_switch_at || '-'})`)
                    : (() => {
                        const name = activeSlotName(view.forward_schedule, view.config?.forward_slots);
                        return (
                          <span title={name.title}>
                            {tr(`命中 ${name.text}（下次切换 ${view.forward_schedule.next_switch_at || '-'}）`, `Active ${name.text} (next: ${view.forward_schedule.next_switch_at || '-'})`)}
                          </span>
                        );
                      })()}
                </Badge>
              )}
            </div>
          )}

          {/* Control-plane SSH & Web lockout guard bar */}
          <FirewallPortGuard v={v} />

          {/* Summary metadata grid */}
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-1">
            <div>
              <dt className="text-slate-500 dark:text-slate-400">{tr('主机可用后端', 'Available Backends')}</dt>
              <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">
                {view?.inspect
                  ? (view.inspect.supported_backends || []).length > 0
                    ? (view.inspect.supported_backends || []).map((b) => backendLabel(b, tr)).join(' / ')
                    : tr('未检测到可用后端', 'None detected')
                  : tr('待检测', 'Pending inspect')}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">{tr('远端托管运行态', 'Remote Runtime')}</dt>
              <dd className="mt-0.5 text-slate-900 dark:text-slate-100">
                {view?.inspect?.runtime_backend ? (
                  <span className="font-mono">
                    {backendLabel(view.inspect.runtime_backend, tr)} ·{' '}
                    {[
                      view.inspect.runtime_input ? 'INPUT' : '',
                      view.inspect.runtime_forward ? 'FORWARD' : '',
                    ]
                      .filter(Boolean)
                      .join(' + ') || '-'}
                  </span>
                ) : (
                  <span className="text-slate-500">{tr('未挂载规则', 'No active rules')}</span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">{tr('最近检测 / 生效', 'Last Sync / Applied')}</dt>
              <dd className="mt-0.5 text-slate-900 dark:text-slate-100">
                {view?.last_sync_at ? fmtTime(view.last_sync_at, locale) : '-'}
                {view?.last_applied_at ? ` / ${fmtTime(view.last_applied_at, locale)}` : ''}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">{tr('域名定期同步与重启恢复', 'Domain Sync & Recovery')}</dt>
              <dd className="mt-0.5 text-slate-700 dark:text-slate-300">
                {tr('由全局内置任务驱动 · ', 'Driven by global cron · ')}
                <Link to="/cron" className="text-indigo-600 hover:underline dark:text-indigo-400">
                  {tr('查看定时任务 →', 'Open Cron →')}
                </Link>
              </dd>
            </div>
          </dl>
        </div>
      </Card>
    </>
  );
}
