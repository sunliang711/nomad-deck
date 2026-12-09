import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { createBackdropClickGuard, handlesDialogKey, isTopDialog, registerDialog } from './dialogLayers';
import {
  SidePanelQuickResizeButtons,
  SidePanelResizeHandle,
  type SidePanelWidthValue,
} from './SidePanelResizeHandle';

interface DrawerProps {
  title: React.ReactNode;
  subtitle?: string;
  onClose: () => void;
  busy?: boolean;
  closeOnBackdrop?: boolean;
  closeOnBackdropDoubleClick?: boolean;
  width?: 'md' | 'lg' | 'xl' | '2xl';
  headerExtra?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  bodyClassName?: string;
}

const widthClasses: Record<NonNullable<DrawerProps['width']>, string> = {
  md: 'max-w-[460px]',
  lg: 'max-w-[540px]',
  xl: 'max-w-[680px]',
  '2xl': 'max-w-[780px]',
};

export function Drawer({
  title,
  subtitle,
  onClose,
  busy = false,
  closeOnBackdrop = false,
  closeOnBackdropDoubleClick = true,
  width = 'md',
  headerExtra,
  footer,
  children,
  bodyClassName = 'px-6 py-5 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200',
}: DrawerProps) {
  const { tr } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const [resizedWidth, setResizedWidth] = useState<SidePanelWidthValue>();
  const backdropGuard = useMemo(() => createBackdropClickGuard(), []);
  const close = useRef(onClose);
  const blocked = useRef(false);
  close.current = onClose;
  blocked.current = busy;

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const unregister = registerDialog(el);
    const focusable = () =>
      Array.from(
        el.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
        ),
      ).filter((node) => node.getClientRects().length > 0);

    (focusable()[0] || el)?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopDialog(el)) return;
      if (event.key === 'Escape' && !blocked.current && !handlesDialogKey(event.target, event.key)) {
        event.preventDefault();
        event.stopPropagation();
        close.current();
      }
      if (event.key === 'Tab' && !handlesDialogKey(event.target, event.key)) {
        const elements = focusable();
        const first = elements[0];
        const last = elements[elements.length - 1];
        if (!first) {
          event.preventDefault();
          el.focus();
        } else if (event.shiftKey && (document.activeElement === first || document.activeElement === el)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      unregister();
    };
  }, []);

  return createPortal(
    <div
      className="drawer-backdrop"
      onPointerDown={(event) => backdropGuard.onPointerDown(event)}
      onPointerUp={(event) => backdropGuard.onPointerUp(event)}
      onPointerCancel={() => backdropGuard.reset()}
      onClick={(event) => {
        if (backdropGuard.shouldCloseOnClick(event, closeOnBackdrop && !busy && isTopDialog(root.current))) onClose();
      }}
      onDoubleClick={(event) => {
        if (
          backdropGuard.shouldCloseOnDoubleClick(
            event,
            closeOnBackdropDoubleClick && !busy && isTopDialog(root.current),
          )
        ) {
          onClose();
        }
      }}
    >
      <div
        ref={root}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : tr('详情抽屉', 'Details drawer')}
        aria-busy={busy}
        tabIndex={-1}
        style={{ maxWidth: resizedWidth === 'full' ? '100%' : resizedWidth }}
        className={`drawer-panel relative ${widthClasses[width]}`}
      >
        <div className="px-6 py-4 border-b border-slate-200/80 dark:border-slate-800 flex items-start justify-between gap-3 shrink-0 bg-white dark:bg-slate-900">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate flex items-center gap-2">
              {title}
            </h2>
            {subtitle && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">{subtitle}</p>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {headerExtra}
            <SidePanelQuickResizeButtons width={resizedWidth} onChange={setResizedWidth} />
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              aria-label={tr('关闭抽屉', 'Close drawer')}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
        <div className={`flex-1 overflow-y-auto overscroll-contain ${bodyClassName}`}>{children}</div>
        {footer && (
          <div className="px-6 py-3.5 border-t border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex items-center justify-end gap-2 shrink-0">
            {footer}
          </div>
        )}
        <SidePanelResizeHandle onResize={setResizedWidth} />
      </div>
    </div>,
    document.body,
  );
}
