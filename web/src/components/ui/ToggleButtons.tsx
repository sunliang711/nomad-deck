import { Languages, Moon, Sun } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { useTheme } from '../../lib/theme';

export function LocaleToggleButton() {
  const { locale, toggleLocale, tr } = useI18n();
  const label = tr('Switch to English', '切换为中文');
  return (
    <button
      type="button"
      onClick={toggleLocale}
      title={label}
      aria-label={label}
      data-testid="locale-toggle"
      className="inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white transition"
    >
      <Languages className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
      <span>{locale === 'zh' ? '中文' : 'EN'}</span>
    </button>
  );
}

export function ThemeToggleButton() {
  const { theme, toggle } = useTheme();
  const { tr } = useI18n();
  const label =
    theme === 'dark'
      ? tr('切换到浅色主题', 'Switch to light theme')
      : tr('切换到深色主题', 'Switch to dark theme');
  return (
    <button
      type="button"
      onClick={toggle}
      title={label}
      aria-label={label}
      className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-600 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white transition"
    >
      {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
    </button>
  );
}
