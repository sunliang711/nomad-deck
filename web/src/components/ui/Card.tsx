import React from 'react';

export function Card({
  title,
  description,
  actions,
  children,
  className = '',
  bodyClassName = 'p-5',
}: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <div
      className={`rounded-2xl border border-[#e3e8f1] bg-white shadow-[0_2px_10px_rgba(15,23,42,0.03)] dark:border-slate-800/90 dark:bg-[#0f172a]/95 dark:shadow-[0_4px_20px_rgba(2,6,23,0.4)] ${className}`}
    >
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800/90">
          <div className="min-w-0">
            <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">{title}</div>
            {description && <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">{actions}</div>}
        </div>
      )}
      <div className={bodyClassName}>{children}</div>
    </div>
  );
}
