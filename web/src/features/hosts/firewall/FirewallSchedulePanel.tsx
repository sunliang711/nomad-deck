import { useMemo } from 'react';
import { Clock, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, Input, Select } from '../../../components/ui';
import { TIME_ZONE_OPTIONS, formatTimeZoneOffset } from '../../../lib/timezones';
import { slotDisplayName } from './rules';
import type { HostFirewallState } from './useHostFirewall';

const SLOT_COLORS = [
  'bg-indigo-500 text-white',
  'bg-sky-500 text-white',
  'bg-emerald-500 text-white',
  'bg-violet-500 text-white',
  'bg-teal-500 text-white',
  'bg-blue-500 text-white',
];

/** Per-chain 24h daily schedule editor, visual timeline and scope filter bar. */
export function FirewallSchedulePanel({ v }: { v: HostFirewallState }) {
  const {
    isAdmin,
    tr,
    view,
    draft,
    setDraft,
    activeChainTab,
    chainRules,
    activeSlots,
    activeTimeline,
    scopeFilter,
    setScopeFilter,
    addTimeSlot,
    updateTimeSlot,
    removeTimeSlot,
    openAddRule,
  } = v;

  const permanentCount = chainRules.filter((r) => !r.slot_id).length;
  const slotRuleCounts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const r of chainRules) {
      if (r.slot_id) {
        m[r.slot_id] = (m[r.slot_id] || 0) + 1;
      }
    }
    return m;
  }, [chainRules]);

  const timeZoneOffsets = useMemo(() => {
    const out: Record<string, string> = {};
    for (const tz of TIME_ZONE_OPTIONS) {
      out[tz] = formatTimeZoneOffset(tz);
    }
    return out;
  }, []);

  const slotColorIndex = useMemo(() => {
    const m: Record<string, number> = {};
    activeSlots.forEach((s, i) => {
      m[s.id] = i;
    });
    return m;
  }, [activeSlots]);

  const hasAnySlots = draft.input_slots.length > 0 || draft.forward_slots.length > 0;
  const globalTZ = view?.effective_timezone && !draft.timezone ? view.effective_timezone : '';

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
            <Badge tone="blue">
              {tr(`已切分 ${activeSlots.length} 个时段`, `${activeSlots.length} slot(s)`)}
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(hasAnySlots || draft.timezone) && (
            <div className="w-56">
              <Select
                size="sm"
                searchable
                disabled={!isAdmin}
                value={draft.timezone}
                onChange={(e) => setDraft((prev) => ({ ...prev, timezone: e.target.value }))}
                aria-label={tr('防火墙分时段时区', 'Firewall schedule timezone')}
              >
                <option value="">
                  {globalTZ
                    ? tr(`继承全局定时任务时区 (${globalTZ})`, `Inherit global cron timezone (${globalTZ})`)
                    : tr('继承全局定时任务时区', 'Inherit global cron timezone')}
                </option>
                {TIME_ZONE_OPTIONS.map((tz) => (
                  <option key={tz} value={tz} data-suffix={timeZoneOffsets[tz]}>
                    {tz}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {isAdmin && (
            <Button size="sm" onClick={() => addTimeSlot(activeChainTab)}>
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('添加时间段', 'Add Time Slot')}</span>
            </Button>
          )}
        </div>
      </div>

      {activeSlots.length > 0 && (
        <>
          {activeTimeline.error ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
              {activeTimeline.error}
            </div>
          ) : (
            <div className="space-y-1.5">
              {/* 24h visual bar */}
              <div className="flex h-6 w-full overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-200/70 dark:bg-slate-800">
                {activeTimeline.segments.map((seg, idx) => {
                  const pct = ((seg.endMin - seg.startMin) / 1440) * 100;
                  if (seg.kind === 'gap') {
                    return (
                      <div
                        key={`gap-${idx}`}
                        style={{ width: `${pct}%` }}
                        title={tr(
                          `空白时段 ${seg.start}-${seg.end}：默认拦截所有新连接（保留常驻规则）`,
                          `Gap ${seg.start}-${seg.end}: default drop new connections (permanent rules kept)`,
                        )}
                        className="flex items-center justify-center truncate bg-slate-200/90 px-1 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-400 border-r last:border-r-0 border-slate-300/60 dark:border-slate-700"
                      >
                        {pct >= 10 ? tr(`${seg.start}-${seg.end} 默认拦截`, `${seg.start}-${seg.end} Block`) : ''}
                      </div>
                    );
                  }
                  const colorCls = SLOT_COLORS[(slotColorIndex[seg.slot.id] ?? 0) % SLOT_COLORS.length];
                  const selected = scopeFilter === seg.slot.id;
                  return (
                    <button
                      key={`slot-${seg.slot.id}-${idx}`}
                      type="button"
                      onClick={() => setScopeFilter(selected ? 'all' : seg.slot.id)}
                      style={{ width: `${pct}%` }}
                      title={slotDisplayName(seg.slot).title}
                      className={`flex items-center justify-center truncate px-1 text-[10px] font-medium transition border-r last:border-r-0 border-white/25 ${colorCls} ${
                        selected ? 'ring-2 ring-inset ring-white' : 'opacity-90 hover:opacity-100'
                      }`}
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
          )}

          {/* Slot list */}
          <div className="space-y-2">
            {activeSlots.map((sl, idx) => (
              <div
                key={sl.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 dark:border-slate-800 dark:bg-slate-950/50"
              >
                <span
                  className={`inline-block h-2.5 w-2.5 rounded-full shrink-0 ${
                    SLOT_COLORS[idx % SLOT_COLORS.length].split(' ')[0]
                  }`}
                />
                <div className="w-24">
                  <Input
                    disabled={!isAdmin}
                    value={sl.start}
                    onChange={(e) => updateTimeSlot(activeChainTab, sl.id, { start: e.target.value })}
                    placeholder={tr('例：08:00', 'e.g. 08:00')}
                    className="font-mono py-1.5 text-xs"
                    aria-label={tr('开始时间', 'Start time')}
                  />
                </div>
                <span className="text-slate-400">–</span>
                <div className="w-24">
                  <Input
                    disabled={!isAdmin}
                    value={sl.end}
                    onChange={(e) => updateTimeSlot(activeChainTab, sl.id, { end: e.target.value })}
                    placeholder={tr('例：21:00', 'e.g. 21:00')}
                    className="font-mono py-1.5 text-xs"
                    aria-label={tr('结束时间', 'End time')}
                  />
                </div>
                <div className="min-w-[140px] flex-1">
                  <Input
                    disabled={!isAdmin}
                    value={sl.label || ''}
                    maxLength={80}
                    onChange={(e) => updateTimeSlot(activeChainTab, sl.id, { label: e.target.value })}
                    placeholder={tr('例：白天营业时段（可选）', 'e.g. Daytime window (optional)')}
                    className="py-1.5 text-xs"
                    aria-label={tr('时间段备注', 'Slot label')}
                  />
                </div>
                <Badge tone="neutral">
                  {tr(`${slotRuleCounts[sl.id] || 0} 条规则`, `${slotRuleCounts[sl.id] || 0} rules`)}
                </Badge>
                {isAdmin && (
                  <div className="flex items-center gap-1 ml-auto">
                    <Button size="sm" onClick={() => openAddRule(activeChainTab, sl.id)}>
                      <Plus className="h-3 w-3" />
                      <span>{tr('加规则', 'Add Rule')}</span>
                    </Button>
                    <button
                      type="button"
                      onClick={() => void removeTimeSlot(activeChainTab, sl.id)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                      title={tr('删除时间段', 'Delete Time Slot')}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            ))}

            {/* Auto-generated default-block gap summary */}
            {!activeTimeline.error && activeTimeline.gaps.length > 0 && (
              <div className="rounded-lg border border-dashed border-slate-300 bg-slate-100/70 px-3 py-2 text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-800/40 dark:text-slate-300">
                <span className="font-medium text-slate-700 dark:text-slate-200">
                  {tr('自动生成默认拦截空白时段：', 'Auto-generated default-block gaps: ')}
                </span>
                <span className="font-mono">
                  {activeTimeline.gaps.map((g) => `${g.start}–${g.end}`).join('、')}
                </span>
                <span>
                  {activeChainTab === 'forward'
                    ? tr(
                        '（未显式指定规则，默认拦截新转发连接；常驻规则及已开启的容器出网/同网桥开关全天依然有效）',
                        ' (blocks new forwarded connections by default; permanent rules and enabled container outbound / same-bridge options stay active 24/7)',
                      )
                    : tr(
                        '（未显式指定规则，默认拦截新入站连接；已配置的常驻规则与已建立老连接依然有效）',
                        ' (blocks new inbound connections by default; permanent rules and established connections remain active)',
                      )}
                </span>
              </div>
            )}
          </div>

          {/* Scope filter pills */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-200/70 dark:border-slate-800">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 mr-1">
              {tr('规则筛选：', 'Filter: ')}
            </span>
            <button
              type="button"
              onClick={() => setScopeFilter('all')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
                scopeFilter === 'all'
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100 dark:bg-slate-950 dark:text-slate-300 dark:border-slate-800'
              }`}
            >
              {tr(`全部 (${chainRules.length})`, `All (${chainRules.length})`)}
            </button>
            <button
              type="button"
              onClick={() => setScopeFilter('permanent')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
                scopeFilter === 'permanent'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100 dark:bg-slate-950 dark:text-slate-300 dark:border-slate-800'
              }`}
            >
              {tr(`常驻全天 (${permanentCount})`, `Permanent 24h (${permanentCount})`)}
            </button>
            {activeSlots.map((sl) => (
              <button
                key={sl.id}
                type="button"
                onClick={() => setScopeFilter(sl.id)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition font-mono ${
                  scopeFilter === sl.id
                    ? 'bg-indigo-600 text-white'
                    : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100 dark:bg-slate-950 dark:text-slate-300 dark:border-slate-800'
                }`}
                title={slotDisplayName(sl).title}
              >
                {slotDisplayName(sl).text} ({slotRuleCounts[sl.id] || 0})
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
