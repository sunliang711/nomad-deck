import { useRef } from 'react';
import { Maximize2, RotateCcw } from 'lucide-react';
import { useI18n } from '../lib/i18n';

const minWidth = 320;
const keyboardStep = 32;

export type SidePanelWidthValue = number | 'full' | undefined;

export function SidePanelQuickResizeButtons({
  width,
  onChange,
  buttonClassName = 'p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 disabled:pointer-events-none transition',
}: {
  width: SidePanelWidthValue;
  onChange: (next: SidePanelWidthValue) => void;
  buttonClassName?: string;
}) {
  const { tr } = useI18n();
  const isFull = width === 'full';
  const isDefault = width === undefined;
  return (
    <>
      <button
        type="button"
        onClick={() => onChange('full')}
        disabled={isFull}
        aria-label={tr('拉伸到全屏', 'Expand to full screen')}
        title={tr('拉伸到最左（覆盖全屏）', 'Expand to full screen')}
        className={buttonClassName}
      >
        <Maximize2 className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={() => onChange(undefined)}
        disabled={isDefault}
        aria-label={tr('恢复初始大小', 'Restore default size')}
        title={tr('恢复初始大小', 'Restore default size')}
        className={buttonClassName}
      >
        <RotateCcw className="w-3.5 h-3.5" />
      </button>
    </>
  );
}

export function SidePanelResizeHandle({ onResize }: { onResize: (width: number) => void }) {
  const { tr } = useI18n();
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);

  const resize = (panel: HTMLElement, width: number) => {
    const backdrop = panel.parentElement;
    if (!backdrop) return;
    const { paddingLeft, paddingRight } = getComputedStyle(backdrop);
    const availableWidth = backdrop.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
    onResize(Math.min(availableWidth, Math.max(minWidth, Math.round(width))));
  };

  return (
    <button
      type="button"
      aria-label={tr('调整侧栏宽度（左右方向键）', 'Resize side panel (left and right arrow keys)')}
      title={tr('拖动调整宽度', 'Drag to resize width')}
      className="group absolute inset-y-0 left-0 z-10 grid w-2 cursor-col-resize touch-none select-none place-items-center hover:bg-indigo-500/15 active:bg-indigo-500/25 focus-visible:bg-indigo-500/15 focus-visible:outline-none"
      onPointerDown={(event) => {
        const handle = event.currentTarget;
        const panel = handle.parentElement;
        if (event.button !== 0 || drag.current || !panel) return;
        drag.current = { pointerId: event.pointerId, x: event.clientX, width: panel.getBoundingClientRect().width };
        handle.setPointerCapture(event.pointerId);
        handle.focus({ preventScroll: true });
        event.preventDefault();
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        const panel = event.currentTarget.parentElement;
        if (!start || start.pointerId !== event.pointerId || !panel) return;
        // The right edge stays anchored as the left edge follows the pointer.
        resize(panel, start.width + start.x - event.clientX);
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId === event.pointerId) drag.current = null;
      }}
      onKeyDown={(event) => {
        const panel = event.currentTarget.parentElement;
        if (!panel || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
        event.preventDefault();
        const delta = event.key === 'ArrowLeft' ? keyboardStep : -keyboardStep;
        resize(panel, panel.getBoundingClientRect().width + delta);
      }}
    >
      <span aria-hidden="true" className="pointer-events-none h-8 w-0.5 rounded-full bg-slate-300 group-hover:bg-indigo-500 group-active:bg-indigo-500 group-focus-visible:bg-indigo-500 dark:bg-slate-600" />
    </button>
  );
}
