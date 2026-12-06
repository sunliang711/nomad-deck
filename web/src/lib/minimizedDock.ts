// 右下角停靠区由多类最小化窗口共享：每类占一个分区，按固定顺序自上而下排列，
// 互不重叠。Job 编排草稿保持最靠近右下角，主机终端排在它的上方。
export type DockSectionId = 'host-terminals' | 'job-composer';

export const DOCK_SECTION_ORDER: readonly DockSectionId[] = ['host-terminals', 'job-composer'];

/** 分区在停靠区中自上而下的位置，未登记的分区排在最后。 */
export function dockSectionIndex(id: DockSectionId): number {
  const index = DOCK_SECTION_ORDER.indexOf(id);
  return index < 0 ? DOCK_SECTION_ORDER.length : index;
}

/** 返回有内容的分区，按自上而下的顺序排列。 */
export function visibleDockSections(counts: Partial<Record<DockSectionId, number>>): DockSectionId[] {
  return (Object.keys(counts) as DockSectionId[])
    .filter((id) => (counts[id] || 0) > 0)
    .sort((a, b) => dockSectionIndex(a) - dockSectionIndex(b));
}
