import React from 'react';

export function SectionBox({
  hidden,
  icon,
  title,
  description,
  actions,
  children,
}: {
  hidden?: boolean;
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: string;
  actions?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div hidden={hidden} className="rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900/80">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          {icon && <span className="text-indigo-500 dark:text-indigo-400 shrink-0">{icon}</span>}
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">{title}</div>
            {description && <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{description}</p>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-1.5 shrink-0">{actions}</div>}
      </div>
      {children && <div className="p-4 space-y-3">{children}</div>}
    </div>
  );
}