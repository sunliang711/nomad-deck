import React, { useEffect, useRef } from 'react';
import { useI18n } from '../../lib/i18n';
import { InfoTip } from './InfoTip';

export function SectionTabs({
  tabs,
  active,
  onChange,
  variant = 'pill',
}: {
  tabs: Array<{ id: string; label: React.ReactNode; tip?: string; title?: string; badge?: string | number }>;
  active: string;
  onChange: (id: string) => void;
  variant?: 'pill' | 'underline';
}) {
  const { tr } = useI18n();
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = navRef.current;
    const selected = nav?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!nav || !selected) return;
    const rect = selected.getBoundingClientRect();
    const container = nav.getBoundingClientRect();
    if (rect.left < container.left) nav.scrollLeft -= container.left - rect.left;
    else if (rect.right > container.right) nav.scrollLeft += rect.right - container.right;
  }, [active]);
  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? tabs.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    onChange(tabs[next].id);
    buttons[next]?.focus();
  };

  if (variant === 'underline') {
    return (
      <nav
        ref={navRef}
        role="tablist"
        aria-label={tr('页面分区', 'Page sections')}
        onKeyDown={handleKeyDown}
        className="nd-section-tabs max-w-full overflow-x-auto inline-flex items-center gap-1 border-b border-slate-200/80 dark:border-slate-800"
      >
        {tabs.map((t) => {
          const isActive = active === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              title={t.title || t.tip}
              onClick={() => onChange(t.id)}
              className={`relative inline-flex shrink-0 items-center gap-1.5 px-3 py-2.5 text-xs sm:text-[13px] whitespace-nowrap transition ${
                isActive
                  ? 'font-semibold text-indigo-600 dark:text-indigo-300'
                  : 'font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              <span>{t.label}</span>
              {t.badge !== undefined && (
                <span
                  className={`inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-full font-medium leading-none ${
                    isActive
                      ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/25 dark:text-indigo-200'
                      : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                  }`}
                >
                  {t.badge}
                </span>
              )}
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-indigo-600 dark:bg-indigo-400"
                />
              )}
            </button>
          );
        })}
      </nav>
    );
  }

  return (
    <nav
      ref={navRef}
      role="tablist"
      aria-label={tr('页面分区', 'Page sections')}
      onKeyDown={handleKeyDown}
      className="nd-section-tabs max-w-full overflow-x-auto bg-white dark:bg-slate-900/95 rounded-xl border border-[#e3e8f1] dark:border-slate-800 p-1 inline-flex items-center gap-1 shadow-[0_2px_8px_rgba(15,23,42,0.02)]"
    >
      {tabs.map((t) => {
        const isActive = active === t.id;
        return (
          <div
            key={t.id}
            className={`inline-flex shrink-0 items-center rounded-[9px] transition border ${
              isActive
                ? 'bg-indigo-50/90 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-200 border-indigo-200/80 dark:border-indigo-500/35 shadow-[0_1px_2px_rgba(79,70,229,0.08)]'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/80 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              title={t.title}
              onClick={() => onChange(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-[9px] py-1.5 text-xs sm:text-[13px] whitespace-nowrap ${
                t.tip ? 'pl-3 pr-1' : 'px-3'
              } ${isActive ? 'font-semibold' : 'font-medium'}`}
            >
              <span>{t.label}</span>
              {t.badge !== undefined && (
                <span
                  className={`inline-flex items-center text-[11px] px-1.5 py-0.5 rounded-md font-medium leading-none ${
                    isActive
                      ? 'bg-indigo-100 dark:bg-indigo-500/30 text-indigo-700 dark:text-indigo-100'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {t.badge}
                </span>
              )}
            </button>
            {t.tip && (
              <span className="pr-2 flex items-center">
                <InfoTip text={t.tip} />
              </span>
            )}
          </div>
        );
      })}
    </nav>
  );
}
