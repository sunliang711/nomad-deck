import { Clock, Plus } from 'lucide-react';
import { Badge, Button } from '../../../components/ui';
import { ruleGroupDomId, slotDisplayName } from './rules';
import { slotColorClass } from './slotColors';
import type { HostFirewallState } from './useHostFirewall';

/** Per-chain 24h schedule overview: slot count, add button and a timeline that jumps to rule groups. */
export function FirewallSchedulePanel({ v }: { v: HostFirewallState }) {
  const { isAdmin, tr, activeChainTab, activeSlots, activeTimeline, addTimeSlot } = v;

  const slotIndex: Record<string, number> = {};
  activeSlots.forEach((s, i) => {
    slotIndex[s.id] = i;
  });

  const scrollToGroup = (slotId: string) => {
    document.getElementById(ruleGroupDomId(activeChainTab, slotId))?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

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
          <div className="space-y-1.5">
            <div className="flex h-6 w-full overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-200/70 dark:bg-slate-800">
              {activeTimeline.segments.map((seg, idx) => {
                const pct = ((seg.endMin - seg.startMin) / 1440) * 100;
                if (seg.kind === 'gap') {
                  return (
                    <div
                      key={`gap-${idx}`}
                      style={{ width: `${pct}%` }}
                      title={tr(
                        `${seg.start}-${seg.end} 默认拦截（自动生成，不能加规则）：拦截新连接，常驻规则仍生效`,
                        `${seg.start}-${seg.end} default block (auto-generated, no rules): drops new connections; permanent rules still apply`,
                      )}
                      className="flex items-center justify-center truncate bg-slate-200/90 px-1 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-400 border-r last:border-r-0 border-slate-300/60 dark:border-slate-700"
                    >
                      {pct >= 10 ? tr(`${seg.start}-${seg.end} 默认拦截`, `${seg.start}-${seg.end} Block`) : ''}
                    </div>
                  );
                }
                return (
                  <button
                    key={`slot-${seg.slot.id}-${idx}`}
                    type="button"
                    onClick={() => scrollToGroup(seg.slot.id)}
                    style={{ width: `${pct}%` }}
                    title={tr(`${slotDisplayName(seg.slot).title}（点击跳到该时段的规则）`, `${slotDisplayName(seg.slot).title} (click to jump to its rules)`)}
                    className={`flex items-center justify-center truncate px-1 text-[10px] font-medium transition border-r last:border-r-0 border-white/25 opacity-90 hover:opacity-100 ${slotColorClass(
                      slotIndex[seg.slot.id] ?? 0,
                    )}`}
                  >
                    {pct >= 8 ? `${seg.start}-${seg.end}` : ''}
                  </button>
                );
              })}
            </div>
            <div className="flex justify-between text-[10px] font-mono text-slate-400 dark:text-slate-500">
              <span>00:00</span>
              <span>06:00</span>
              <span>12:00</span>
              <span>18:00</span>
              <span>24:00</span>
            </div>
          </div>
        ))}
    </div>
  );
}
