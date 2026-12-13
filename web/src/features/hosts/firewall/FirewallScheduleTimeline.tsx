import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { SLOT_DRAG_STEP_MIN, parseTimeMinutes, resizeSlotEdge, ruleGroupDomId, slotDisplayName } from './rules';
import { slotColorClass } from './slotColors';
import type { HostFirewallState } from './useHostFirewall';

type Edge = 'start' | 'end';

interface Handle {
  slotId: string;
  edge: Edge;
  min: number;
  time: string;
}

/**
 * 24h timeline of one chain's slots. Clicking a slot scrolls to its rule group; admins
 * resize a slot by dragging its start or end edge (or focusing the edge and using the
 * arrow keys, Shift for one hour).
 */
export function FirewallScheduleTimeline({ v }: { v: HostFirewallState }) {
  const { isAdmin, tr, activeChainTab, activeSlots, activeTimeline, updateTimeSlot } = v;
  const barRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<{ slotId: string; edge: Edge } | null>(null);

  const slotIndex: Record<string, number> = {};
  activeSlots.forEach((s, i) => {
    slotIndex[s.id] = i;
  });

  // Draggable edges: a segment's left edge is the slot start and its right edge the slot
  // end only where they really are; the 00:00/24:00 seam of an overnight slot is not one.
  // Each handle sits just inside its slot, so two adjacent slots keep separate handles.
  const handles: Handle[] = [];
  for (const seg of activeTimeline.segments) {
    if (seg.kind !== 'slot') continue;
    const s = parseTimeMinutes(seg.slot.start, false);
    const e = parseTimeMinutes(seg.slot.end, true);
    if (seg.startMin === s) handles.push({ slotId: seg.slot.id, edge: 'start', min: seg.startMin, time: seg.slot.start });
    if (seg.endMin === e) handles.push({ slotId: seg.slot.id, edge: 'end', min: seg.endMin, time: seg.slot.end });
  }

  const moveEdge = (slotId: string, edge: Edge, targetMin: number) => {
    const next = resizeSlotEdge(activeSlots, slotId, edge, targetMin);
    if (next) updateTimeSlot(activeChainTab, slotId, next);
  };

  const minuteAt = (clientX: number) => {
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return ((clientX - rect.left) / rect.width) * 1440;
  };

  const onPointerDown = (h: Handle) => (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging({ slotId: h.slotId, edge: h.edge });
  };
  const onPointerMove = (h: Handle) => (e: PointerEvent<HTMLDivElement>) => {
    if (dragging?.slotId !== h.slotId || dragging.edge !== h.edge) return;
    moveEdge(h.slotId, h.edge, minuteAt(e.clientX));
  };
  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    setDragging(null);
  };
  const onKeyDown = (h: Handle) => (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const delta = (e.shiftKey ? 60 : SLOT_DRAG_STEP_MIN) * (e.key === 'ArrowLeft' ? -1 : 1);
    moveEdge(h.slotId, h.edge, h.min + delta);
  };

  const scrollToGroup = (slotId: string) => {
    document.getElementById(ruleGroupDomId(activeChainTab, slotId))?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <div className="space-y-1.5">
      <div ref={barRef} className="relative">
        <div className="flex h-8 w-full overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-200/70 dark:bg-slate-800">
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
                className={`flex items-center justify-center truncate px-2 text-[10px] font-medium transition border-r last:border-r-0 border-white/25 opacity-90 hover:opacity-100 ${slotColorClass(
                  slotIndex[seg.slot.id] ?? 0,
                )}`}
              >
                {pct >= 8 ? `${seg.start}-${seg.end}` : ''}
              </button>
            );
          })}
        </div>

        {isAdmin &&
          handles.map((h) => {
            const active = dragging?.slotId === h.slotId && dragging.edge === h.edge;
            return (
              <div
                key={`${h.slotId}-${h.edge}`}
                role="slider"
                tabIndex={0}
                aria-label={h.edge === 'start' ? tr(`调整开始时间 ${h.time}`, `Adjust start ${h.time}`) : tr(`调整结束时间 ${h.time}`, `Adjust end ${h.time}`)}
                aria-valuemin={0}
                aria-valuemax={1440}
                aria-valuenow={h.min}
                aria-valuetext={h.time}
                title={tr('拖动调整时间（15 分钟一格），或用左右方向键；按住 Shift 每次 1 小时', 'Drag to adjust (15-minute steps), or use arrow keys; Shift for one hour')}
                onPointerDown={onPointerDown(h)}
                onPointerMove={onPointerMove(h)}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onKeyDown={onKeyDown(h)}
                style={{ left: `${(h.min / 1440) * 100}%` }}
                className={`group absolute top-0 z-10 flex h-8 w-3 cursor-col-resize touch-none items-center outline-none ${
                  h.edge === 'start' ? 'justify-start pl-0.5' : '-translate-x-full justify-end pr-0.5'
                }`}
              >
                <span
                  className={`h-5 w-1 rounded-full bg-white shadow ring-1 ring-slate-900/20 transition-opacity ${
                    active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'
                  }`}
                />
                {active && (
                  <span className={`pointer-events-none absolute -top-6 whitespace-nowrap ${h.edge === 'start' ? 'left-0 -translate-x-1/2' : 'right-0 translate-x-1/2'} rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-white shadow dark:bg-slate-100 dark:text-slate-900`}>
                    {h.time}
                  </span>
                )}
              </div>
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
  );
}
