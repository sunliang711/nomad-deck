import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DOCK_SECTION_ORDER, type DockSectionId } from '../lib/minimizedDock';

type Slots = Partial<Record<DockSectionId, HTMLElement>>;

const DockContext = createContext<Slots>({});

/**
 * 右下角共享停靠区：各类最小化窗口渲染到自己的分区里，
 * 分区按固定顺序上下排列，整体超出视口高度时滚动，彼此不会重叠。
 */
export function MinimizedDockProvider({ children }: { children: ReactNode }) {
  const [slots, setSlots] = useState<Slots>({});
  // 每个分区的 ref 回调保持稳定，避免每次渲染都先解绑再绑定。
  const slotRefs = useMemo(() => Object.fromEntries(DOCK_SECTION_ORDER.map((id) => [id, (node: HTMLElement | null) => {
    setSlots((previous) => {
      if ((previous[id] || null) === node) return previous;
      const next = { ...previous };
      if (node) next[id] = node;
      else delete next[id];
      return next;
    });
  }])) as Record<DockSectionId, (node: HTMLElement | null) => void>, []);

  return (
    <DockContext.Provider value={slots}>
      {children}
      <div
        data-minimized-dock=""
        className="pointer-events-none fixed bottom-5 right-3 z-40 flex max-h-[calc(100dvh-100px)] w-56 max-w-[calc(100vw-24px)] flex-col gap-2 overflow-y-auto sm:right-5"
      >
        {DOCK_SECTION_ORDER.map((id) => (
          <div key={id} ref={slotRefs[id]} data-dock-section={id} className="pointer-events-auto empty:hidden" />
        ))}
      </div>
    </DockContext.Provider>
  );
}

/** 把内容放进停靠区的指定分区。 */
export function DockSection({ id, children }: { id: DockSectionId; children: ReactNode }) {
  const slot = useContext(DockContext)[id];
  return slot ? createPortal(children, slot) : null;
}

export const dockPanelClass =
  'flex flex-col gap-2 rounded-2xl border border-slate-200/90 bg-white/95 p-2 shadow-xl backdrop-blur dark:border-slate-700 dark:bg-slate-900/95';
