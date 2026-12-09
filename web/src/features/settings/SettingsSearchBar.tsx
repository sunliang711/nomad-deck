import { Search, X } from 'lucide-react';
import type { SettingsPageState } from './useSettingsPage';

/** Settings search with the active filter chip. */
export function SettingsSearchBar({ v }: { v: SettingsPageState }) {
  const { searchQuery, setSearchQuery, settings, proxy, tab, settingsFilter, tr } = v;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="relative flex-1 min-w-[240px] max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={tr('搜索设置项，例如 SMTP、时区、代理、快照', 'Search settings, e.g. SMTP, timezone, proxy, snapshot')}
          aria-label={tr('搜索设置项', 'Search settings')}
          className="w-full rounded-lg border border-[#dce3ee] bg-white py-2 pl-9 pr-8 text-xs text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            aria-label={tr('清空搜索', 'Clear search')}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {settingsFilter.active && (
        <span role="status" className="text-xs text-slate-500 dark:text-slate-400">
          {settingsFilter.totalMatches > 0
            ? tr(
                `找到 ${settingsFilter.totalMatches} 项设置，标签上的数字是各页命中数；清空搜索后显示全部。`,
                `Found ${settingsFilter.totalMatches} matching setting(s). Tab badges show hits per tab; clear search to show all.`,
              )
            : tr('没有匹配的设置项。', 'No matching settings found.')}
        </span>
      )}
    </div>
  );
}
