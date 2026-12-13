import { Clock, Plus } from 'lucide-react';
import { Badge, Button } from '../../../components/ui';
import { FirewallScheduleTimeline } from './FirewallScheduleTimeline';
import type { HostFirewallState } from './useHostFirewall';

/** Per-chain 24h schedule overview: slot count, add button and the resizable timeline. */
export function FirewallSchedulePanel({ v }: { v: HostFirewallState }) {
  const { isAdmin, tr, activeChainTab, activeSlots, activeTimeline, addTimeSlot } = v;

  return (
    <div className="rounded-xl border border-slate-200/90 bg-slate-50/60 p-3.5 space-y-3 dark:border-slate-800 dark:bg-slate-900/40 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Clock className="h-4 w-4 text-indigo-500 shrink-0" />
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            {activeChainTab === 'input'
              ? tr('INPUT 每日 24 小时分时段策略', 'INPUT Daily 24h Schedule')
              : tr('FORWARD 每日 24 小时分时段策略', 'FORWARD Daily 24h Schedule')}
          </span>
          {activeSlots.length === 0 ? (
            <Badge tone="neutral">{tr('未切分时段（全天 24 小时执行常驻规则）', 'No slots (24/7 permanent rules)')}</Badge>
          ) : (
            <Badge tone="blue">{tr(`已切分 ${activeSlots.length} 个时段`, `${activeSlots.length} slot(s)`)}</Badge>
          )}
        </div>
        {isAdmin && (
          <Button size="sm" onClick={() => addTimeSlot(activeChainTab)}>
            <Plus className="h-3.5 w-3.5" />
            <span>{tr('添加时间段', 'Add Time Slot')}</span>
          </Button>
        )}
      </div>

      {activeSlots.length > 0 &&
        (activeTimeline.error ? (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            {activeTimeline.error}
          </div>
        ) : (
          <FirewallScheduleTimeline v={v} />
        ))}
    </div>
  );
}
