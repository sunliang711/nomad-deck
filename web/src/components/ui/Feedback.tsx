import React from 'react';
import { X, AlertCircle, Inbox, Loader2 } from 'lucide-react';
import { useI18n } from '../../lib/i18n';

export function ErrorAlert({ message, onClose }: { message: string; onClose?: () => void }) {
  const { tr } = useI18n();
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex items-start justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200"
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
        <span className="break-words">{message}</span>
      </div>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label={tr('关闭错误提示', 'Dismiss error')}
          className="rounded-lg p-1 hover:bg-rose-100 dark:hover:bg-rose-900/60"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

export function EmptyState({
  text,
  title,
  description,
  action,
  icon,
}: {
  text?: string;
  title?: string;
  description?: string;
  action?: React.ReactNode;
  icon?: React.ReactNode;
}) {
  const { tr } = useI18n();
  const heading = title || text || tr('暂无数据', 'No Data');
  return (
    <div className="empty-state">
      <div className="empty-icon">{icon || <Inbox className="h-6 w-6" />}</div>
      <div className="text-sm font-semibold text-slate-800 dark:text-slate-100">{heading}</div>
      {description && <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm leading-6">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function LoadingState({ label }: { label?: string }) {
  const { tr } = useI18n();
  return (
    <div role="status" className="flex items-center justify-center gap-2 p-10 text-sm text-slate-500 dark:text-slate-400">
      <Loader2 className="h-4 w-4 animate-spin text-indigo-500 dark:text-indigo-400" />
      <span>{label || tr('正在加载...', 'Loading...')}</span>
    </div>
  );
}
