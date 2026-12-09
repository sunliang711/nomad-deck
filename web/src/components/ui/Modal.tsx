import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, MoveDiagonal } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { createBackdropClickGuard, handlesDialogKey, isTopDialog, registerDialog } from '../dialogLayers';
import { SidePanelQuickResizeButtons, SidePanelResizeHandle, type SidePanelWidthValue } from '../SidePanelResizeHandle';

export function Modal({
  open,
  keepMounted = false,
  title,
  onClose,
  onEscape,
  headerActions,
  children,
  wide = false,
  resizable = false,
  size,
  busy = false,
  dismissible = true,
  closeOnBackdrop = false,
  closeOnBackdropDoubleClick = true,
  backdropClassName = '',
  placement = 'center',
  footer,
}: {
  open: boolean;
  keepMounted?: boolean;
  title: React.ReactNode;
  onClose: () => void;
  onEscape?: () => void;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
  wide?: boolean;
  resizable?: boolean;
  size?: 'md' | 'lg' | 'xl' | 'workspace';
  busy?: boolean;
  dismissible?: boolean;
  closeOnBackdrop?: boolean;
  closeOnBackdropDoubleClick?: boolean;
  backdropClassName?: string;
  placement?: 'center' | 'right';
  footer?: React.ReactNode;
}) {
  if (!open && !keepMounted) return null;
  const resolvedSize = size || (wide ? 'xl' : 'lg');
  return (
    <ModalDialog
      active={open}
      title={title}
      onClose={onClose}
      onEscape={onEscape}
      headerActions={headerActions}
      resizable={resizable && placement === 'center'}
      size={resolvedSize}
      busy={busy}
      dismissible={dismissible}
      closeOnBackdrop={closeOnBackdrop}
      closeOnBackdropDoubleClick={closeOnBackdropDoubleClick}
      backdropClassName={backdropClassName}
      placement={placement}
      footer={footer}
    >
      {children}
    </ModalDialog>
  );
}

function ModalDialog({
  active,
  title,
  onClose,
  onEscape,
  headerActions,
  children,
  resizable,
  size,
  busy,
  dismissible,
  closeOnBackdrop,
  closeOnBackdropDoubleClick,
  backdropClassName,
  placement,
  footer,
}: {
  active: boolean;
  title: React.ReactNode;
  onClose: () => void;
  onEscape?: () => void;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
  resizable: boolean;
  size: 'md' | 'lg' | 'xl' | 'workspace';
  busy: boolean;
  dismissible: boolean;
  closeOnBackdrop: boolean;
  closeOnBackdropDoubleClick: boolean;
  backdropClassName: string;
  placement: 'center' | 'right';
  footer?: React.ReactNode;
}) {
  const { tr } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>();
  const [resizedWidth, setResizedWidth] = useState<SidePanelWidthValue>();
  const resizeDrag = useRef<{ pointerId: number; x: number; y: number; width: number; height: number } | null>(null);
  const backdropGuard = useMemo(() => createBackdropClickGuard(), []);
  const escapeRef = useRef(onEscape || onClose);
  const blockedRef = useRef(false);
  escapeRef.current = onEscape || onClose;
  blockedRef.current = busy || !dismissible;

  useEffect(() => {
    if (!active) return;
    const el = root.current;
    if (!el) return;
    const unregister = registerDialog(el);
    const focusable = () =>
      Array.from(
        el.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
        ),
      ).filter((node) => node.getClientRects().length > 0);

    const first =
      el.querySelector<HTMLElement>('[data-autofocus]') ||
      el.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [data-vim-editor] [contenteditable="true"]');
    (first || focusable()[0] || el)?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopDialog(el)) return;
      if (event.key === 'Escape' && !blockedRef.current && !handlesDialogKey(event.target, event.key)) {
        event.preventDefault();
        event.stopPropagation();
        escapeRef.current();
      }
      if (event.key === 'Tab' && !handlesDialogKey(event.target, event.key)) {
        const elements = focusable();
        const firstEl = elements[0];
        const lastEl = elements[elements.length - 1];
        if (!firstEl) {
          event.preventDefault();
          el.focus();
        } else if (event.shiftKey && (document.activeElement === firstEl || document.activeElement === el)) {
          event.preventDefault();
          lastEl.focus();
        } else if (!event.shiftKey && document.activeElement === lastEl) {
          event.preventDefault();
          firstEl.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      unregister();
    };
  }, [active]);

  const maxW = size === 'workspace' ? 'max-w-[1600px] h-[calc(100dvh-40px)]' : size === 'md' ? 'max-w-md' : size === 'xl' ? 'max-w-4xl' : 'max-w-xl';
  const widthClass = resizable && dimensions ? 'max-w-full' : maxW;
  const heightClass = resizable ? 'max-h-full min-h-[min(16rem,100%)] min-w-[min(24rem,100%)]' : 'max-h-[calc(100dvh-40px)]';

  return createPortal(
    <div
      style={active ? undefined : { display: 'none' }}
      aria-hidden={active ? undefined : true}
      className={`modal-backdrop ${placement === 'right' ? 'justify-end p-0' : ''} ${backdropClassName}`.trim()}
      onPointerDown={(e) => backdropGuard.onPointerDown(e)}
      onPointerUp={(e) => backdropGuard.onPointerUp(e)}
      onPointerCancel={() => backdropGuard.reset()}
      onClick={(e) => {
        if (backdropGuard.shouldCloseOnClick(e, closeOnBackdrop && !busy && dismissible && isTopDialog(root.current))) {
          onClose();
        }
      }}
      onDoubleClick={(e) => {
        if (
          backdropGuard.shouldCloseOnDoubleClick(
            e,
            closeOnBackdropDoubleClick && !busy && dismissible && isTopDialog(root.current),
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
        aria-label={typeof title === 'string' ? title : tr('对话窗口', 'Dialog')}
        aria-busy={busy}
        tabIndex={-1}
        style={
          placement === 'right'
            ? { maxWidth: resizedWidth === 'full' ? '100%' : resizedWidth }
            : resizable
              ? dimensions
              : undefined
        }
        className={`modal-container ${widthClass} ${
          placement === 'right'
            ? resizedWidth === 'full'
              ? 'h-dvh rounded-none'
              : 'h-dvh rounded-none sm:rounded-l-2xl'
            : heightClass
        } flex flex-col overflow-hidden border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900`}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200/80 px-6 py-4 shrink-0 dark:border-slate-800">
          <h3 className="font-semibold text-base text-slate-900 dark:text-slate-100 truncate">{title}</h3>
          <div className="flex shrink-0 items-center gap-1">
            {headerActions}
            {placement === 'right' && (
              <SidePanelQuickResizeButtons width={resizedWidth} onChange={setResizedWidth} />
            )}
            {dismissible && (
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                aria-label={tr('关闭弹窗', 'Close modal')}
                className="modal-close shrink-0 disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
        <div className={`flex-1 overflow-y-auto overscroll-contain p-6${resizable ? ' flex min-h-0 flex-col' : ''}`}>{children}</div>
        {footer && <div className="shrink-0 border-t border-slate-200 bg-white px-6 py-4 dark:border-slate-800 dark:bg-slate-900">{footer}</div>}
        {placement === 'right' && <SidePanelResizeHandle onResize={setResizedWidth} />}
        {resizable && (
          <button
            type="button"
            aria-label={tr('调整窗口大小（方向键）', 'Resize window (arrow keys)')}
            title={tr('拖动调整宽度和高度', 'Drag to resize width and height')}
            className="absolute bottom-1 right-1 grid h-6 w-6 cursor-nwse-resize touch-none place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-indigo-500 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            onPointerDown={(event) => {
              if (event.button !== 0 || resizeDrag.current || !root.current) return;
              const { width, height } = root.current.getBoundingClientRect();
              resizeDrag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, width, height };
              event.currentTarget.setPointerCapture(event.pointerId);
              event.preventDefault();
            }}
            onPointerMove={(event) => {
              const drag = resizeDrag.current;
              if (!drag || drag.pointerId !== event.pointerId) return;
              // A centered window grows on both sides so its corner follows the pointer.
              setDimensions({
                width: Math.max(0, drag.width + 2 * (event.clientX - drag.x)),
                height: Math.max(0, drag.height + 2 * (event.clientY - drag.y)),
              });
            }}
            onLostPointerCapture={() => { resizeDrag.current = null; }}
            onKeyDown={(event) => {
              if (!root.current) return;
              const step = 32;
              const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
              const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
              if (!dx && !dy) return;
              event.preventDefault();
              const { width, height } = root.current.getBoundingClientRect();
              setDimensions({ width: Math.max(0, width + dx), height: Math.max(0, height + dy) });
            }}
          >
            <MoveDiagonal aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
