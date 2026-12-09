import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { Boxes, CornerDownLeft, FileText, Layers, Search, Server, Settings } from 'lucide-react';
import { getCluster, listClusters } from '../api/clusters.ts';
import { listNodes } from '../api/nodes.ts';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import {
  buildEntitySearchEntries,
  buildEntitySubPageEntries,
  buildPageSearchEntries,
  buildSettingSearchEntries,
  buildSettingsTabQuickEntries,
  pushRecent,
  resolveRecent,
  searchEntries,
  searchKindLabel,
  type SearchEntry,
  type SearchKind,
  type SearchableCluster,
  type SearchableClusterMember,
  type SearchableNode,
} from '../lib/commandSearch';
import { allowNavigation } from './ConfirmDialog';
import { createBackdropClickGuard, isTopDialog, registerDialog } from './dialogLayers';

const RECENT_KEY = 'nomad-deck.command-search-recent';

function loadRecent(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function saveRecent(ids: string[]): void {
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(ids));
  } catch {
    // Ignore storage quota or private mode failures.
  }
}

function KindIcon({ kind, className }: { kind: SearchKind; className?: string }) {
  switch (kind) {
    case 'setting':
      return <Settings className={className} />;
    case 'page':
      return <FileText className={className} />;
    case 'cluster':
      return <Boxes className={className} />;
    case 'host':
      return <Server className={className} />;
    case 'subpage':
      return <Layers className={className} />;
  }
}

interface PaletteGroup {
  key: string;
  label: string;
  entries: SearchEntry[];
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { isAdmin } = useAuth();
  const { locale, tr } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [recentIds, setRecentIds] = useState<string[]>(loadRecent);
  const [nodes, setNodes] = useState<SearchableNode[]>([]);
  const [clusters, setClusters] = useState<SearchableCluster[]>([]);
  const [clusterMembers, setClusterMembers] = useState<SearchableClusterMember[]>([]);

  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const backdropGuardRef = useRef(createBackdropClickGuard());

  // 每次打开时重置搜索词并刷新主机/集群列表，及时识别新建、改名或删除的对象。
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    setRecentIds(loadRecent());
    backdropGuardRef.current.reset();

    let cancelled = false;
    void Promise.allSettled([listNodes(), listClusters()]).then(([nRes, cRes]) => {
      if (cancelled) return;
      if (nRes.status === 'fulfilled' && Array.isArray(nRes.value?.nodes)) {
        setNodes(nRes.value.nodes);
      }
      if (cRes.status === 'fulfilled' && Array.isArray(cRes.value?.clusters)) {
        const list = cRes.value.clusters as SearchableCluster[];
        setClusters(list);
        if (isAdmin) {
          const nomadClusters = list.filter((c) => c?.id && c.type === 'nomad');
          if (nomadClusters.length === 0) {
            setClusterMembers([]);
          } else {
            void Promise.allSettled(
              nomadClusters.map((c) => getCluster(c.id)),
            ).then((details) => {
              if (cancelled) return;
              const nextMembers: SearchableClusterMember[] = [];
              details.forEach((item, idx) => {
                if (item.status !== 'fulfilled' || !Array.isArray(item.value?.nodes)) return;
                const cluster = nomadClusters[idx];
                const tlsEnabled = Boolean(item.value?.cluster?.tls_enabled ?? cluster.tls_enabled);
                for (const m of item.value.nodes) {
                  if (!m?.node_id || !m?.name) continue;
                  nextMembers.push({
                    cluster_id: cluster.id,
                    cluster_name: cluster.name,
                    cluster_tls_enabled: tlsEnabled,
                    node_id: m.node_id,
                    name: m.name,
                    host: m.host,
                    role: m.role,
                  });
                }
              });
              setClusterMembers(nextMembers);
            });
          }
        } else {
          setClusterMembers([]);
        }
      }
    });

    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
    };
  }, [open, isAdmin]);

  // 接入全局弹窗层级栈，统一处理背景滚动锁定、焦点恢复与 Esc 关闭。
  // 只随 open 登记一次：重新登记会先注销，注销时焦点会被还给打开前的元素，输入框随之失焦。
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const root = dialogRef.current;
    if (!root) return;
    const unregister = registerDialog(root);
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopDialog(root)) return;
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      unregister();
    };
  }, [open]);

  const settingEntries = useMemo(() => buildSettingSearchEntries(locale, isAdmin), [locale, isAdmin]);
  const quickSettingsEntries = useMemo(() => buildSettingsTabQuickEntries(locale, isAdmin), [locale, isAdmin]);
  const pageEntries = useMemo(() => buildPageSearchEntries(locale, isAdmin), [locale, isAdmin]);
  const primaryPageEntries = useMemo(() => buildPageSearchEntries(locale, isAdmin, true), [locale, isAdmin]);
  const entityEntries = useMemo(() => buildEntitySearchEntries(nodes, clusters, locale), [nodes, clusters, locale]);
  const subPageEntries = useMemo(
    () => buildEntitySubPageEntries(nodes, clusters, locale, isAdmin, clusterMembers),
    [nodes, clusters, locale, isAdmin, clusterMembers],
  );

  const allEntries = useMemo(
    () => [...settingEntries, ...pageEntries, ...entityEntries, ...subPageEntries],
    [settingEntries, pageEntries, entityEntries, subPageEntries],
  );

  // 未输入时显示最近访问、系统设置分类与常用页面；输入后按相关度分组展示匹配结果。
  const groups = useMemo<PaletteGroup[]>(() => {
    if (query.trim()) {
      return searchEntries(allEntries, query, locale).map((group) => ({
        key: group.kind,
        label: group.label,
        entries: group.entries,
      }));
    }
    const recentEntries = resolveRecent(recentIds, allEntries);
    const recentIdSet = new Set(recentEntries.map((item) => item.id));
    const result: PaletteGroup[] = [];
    if (recentEntries.length > 0) {
      result.push({
        key: 'recent',
        label: tr('最近访问', 'Recent'),
        entries: recentEntries,
      });
    }
    const settingsQuick = quickSettingsEntries.filter((item) => !recentIdSet.has(item.id));
    if (settingsQuick.length > 0) {
      result.push({
        key: 'settings-quick',
        label: tr('系统设置', 'Settings'),
        entries: settingsQuick,
      });
    }
    const pagesQuick = primaryPageEntries.filter((item) => !recentIdSet.has(item.id));
    if (pagesQuick.length > 0) {
      result.push({
        key: 'pages',
        label: tr('页面', 'Pages'),
        entries: pagesQuick,
      });
    }
    return result;
  }, [query, allEntries, locale, recentIds, quickSettingsEntries, primaryPageEntries, tr]);

  const flat = useMemo(() => groups.flatMap((group) => group.entries), [groups]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (activeIndex >= flat.length && flat.length > 0) {
      setActiveIndex(0);
    }
  }, [activeIndex, flat.length]);

  const move = (delta: number) => {
    const count = flat.length;
    if (!count) return;
    const next = (activeIndex + delta + count) % count;
    setActiveIndex(next);
    window.requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>(`[data-index="${next}"]`)?.scrollIntoView({ block: 'nearest' });
    });
  };

  const openEntry = async (entry: SearchEntry | undefined) => {
    if (!entry) return;
    const nextRecent = pushRecent(recentIds, entry.id);
    setRecentIds(nextRecent);
    saveRecent(nextRecent);
    onClose();

    const targetPathname = entry.to.split('?')[0] || '/';
    if (targetPathname !== location.pathname) {
      if (!(await allowNavigation())) return;
      navigate(entry.to);
      window.scrollTo({ top: 0 });
      return;
    }
    navigate(entry.to);
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const ctrlOnly = event.ctrlKey && !event.metaKey && !event.altKey;
    if (event.key === 'ArrowDown' || (ctrlOnly && event.key.toLowerCase() === 'n')) {
      event.preventDefault();
      move(1);
    } else if (event.key === 'ArrowUp' || (ctrlOnly && event.key.toLowerCase() === 'p')) {
      event.preventDefault();
      move(-1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      void openEntry(flat[activeIndex]);
    }
  };

  if (!open) return null;

  let runningIndex = 0;

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-[60] flex items-start justify-center bg-slate-950/45 backdrop-blur-[2px] px-4 pt-[10vh] sm:pt-[12vh]"
      onPointerDown={(e) => backdropGuardRef.current.onPointerDown(e)}
      onPointerUp={(e) => backdropGuardRef.current.onPointerUp(e)}
      onClick={(e) => {
        if (backdropGuardRef.current.shouldCloseOnClick(e, true)) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={tr('搜索设置与页面', 'Search settings and pages')}
        className="w-full max-w-[640px] max-h-[min(560px,76vh)] flex flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white text-slate-900 shadow-[0_20px_60px_rgba(15,23,42,0.28)] dark:border-slate-700/90 dark:bg-slate-900 dark:text-slate-100 dark:shadow-[0_24px_64px_rgba(2,6,23,0.72)]"
      >
        <div className="flex items-center gap-2.5 border-b border-slate-200/80 px-4 dark:border-slate-800">
          <Search className="h-[18px] w-[18px] shrink-0 text-slate-400 dark:text-slate-500" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder={tr('搜索设置项、页面、集群、主机或详情页签...', 'Search settings, pages, clusters, hosts, or tabs...')}
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-list"
            aria-activedescendant={flat.length > 0 ? `command-palette-option-${activeIndex}` : undefined}
            className="h-[52px] flex-1 min-w-0 !border-0 !bg-transparent !shadow-none !outline-none text-[15px] text-slate-900 placeholder:text-slate-400 dark:text-slate-100 dark:placeholder:text-slate-500"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              className="rounded-md px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              {tr('清空', 'Clear')}
            </button>
          )}
          <kbd className="shrink-0 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] leading-4 text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
            esc
          </kbd>
        </div>

        <div
          id="command-palette-list"
          ref={listRef}
          role="listbox"
          aria-label={tr('搜索结果', 'Search results')}
          className="flex-1 overflow-y-auto px-2 py-1.5"
        >
          {groups.map((group) => (
            <div key={group.key} className="mb-1 last:mb-0">
              <div
                role="presentation"
                className="px-2.5 pt-2.5 pb-1 text-[11px] font-medium tracking-wider text-slate-400 dark:text-slate-500"
              >
                {group.label}
              </div>
              {group.entries.map((entry) => {
                const idx = runningIndex++;
                const isActive = idx === activeIndex;
                return (
                  <div
                    key={entry.id}
                    id={`command-palette-option-${idx}`}
                    role="option"
                    aria-selected={isActive}
                    data-index={idx}
                    onMouseMove={() => {
                      if (activeIndex !== idx) setActiveIndex(idx);
                    }}
                    onClick={() => void openEntry(entry)}
                    className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 cursor-pointer transition-colors ${
                      isActive
                        ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200'
                        : 'text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <KindIcon
                      kind={entry.kind}
                      className={`h-4 w-4 shrink-0 ${
                        isActive ? 'text-indigo-600 dark:text-indigo-300' : 'text-slate-400 dark:text-slate-500'
                      }`}
                    />
                    <span className="max-w-[58%] shrink-0 truncate text-[13.5px] font-medium">
                      {entry.title}
                    </span>
                    {entry.subtitle && (
                      <span
                        className={`min-w-0 flex-1 truncate text-xs ${
                          isActive ? 'text-indigo-600/80 dark:text-indigo-300/80' : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {entry.subtitle}
                      </span>
                    )}
                    {group.key === 'recent' && (
                      <span className="ml-auto shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                        {searchKindLabel(entry.kind, locale)}
                      </span>
                    )}
                    <CornerDownLeft
                      aria-hidden="true"
                      className={`h-3.5 w-3.5 shrink-0 ${group.key === 'recent' ? '' : 'ml-auto'} ${
                        isActive ? 'opacity-80' : 'opacity-0'
                      }`}
                    />
                  </div>
                );
              })}
            </div>
          ))}

          {flat.length === 0 && (
            <div className="px-3 py-8 text-center text-xs text-slate-400 dark:text-slate-500">
              {tr('没有匹配的设置项、页面、集群、主机或详情页签', 'No matching settings, pages, clusters, hosts, or tabs')}
            </div>
          )}
        </div>

        <div
          aria-hidden="true"
          className="hidden sm:flex items-center gap-4 border-t border-slate-200/80 px-4 py-2 text-[11px] text-slate-400 dark:border-slate-800 dark:text-slate-500"
        >
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-slate-200 bg-slate-50 px-1 font-mono text-[10px] leading-4 dark:border-slate-700 dark:bg-slate-800">↑</kbd>
            <kbd className="rounded border border-slate-200 bg-slate-50 px-1 font-mono text-[10px] leading-4 dark:border-slate-700 dark:bg-slate-800">↓</kbd>
            <span>{tr('选择', 'Navigate')}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-slate-200 bg-slate-50 px-1 font-mono text-[10px] leading-4 dark:border-slate-700 dark:bg-slate-800">↵</kbd>
            <span>{tr('打开', 'Open')}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-slate-200 bg-slate-50 px-1 font-mono text-[10px] leading-4 dark:border-slate-700 dark:bg-slate-800">esc</kbd>
            <span>{tr('关闭', 'Close')}</span>
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
