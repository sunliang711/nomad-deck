import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowUpCircle,
  Bell,
  Boxes,
  ChevronRight,
  Clock,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Search,
  Server,
  Settings,
  Shield,
  SquarePlay,
  Users,
  X,
  createLucideIcon,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { trText, type Locale, getLocale } from '../lib/locale';
import { useOpsDrawer } from '../lib/opsDrawer';
import { isCommandSearchShortcut } from '../lib/commandSearch';
import { allowNavigation } from './ConfirmDialog';
import { CommandPalette } from './CommandPalette';
import { useToast } from './Toast';
import { NotificationDrawer } from './NotificationDrawer';
import { LocaleToggleButton, ThemeToggleButton } from './ui';
import { listNotifications } from '../api/notifications.ts';

function DockerIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M2 12h14.2c1.1 0 1.9-.7 2.4-1.8.4-.9 1.5-1.3 2.5-.7.4 1.1 0 2.2-.8 2.9.9.1 1.5.5 1.7 1-.9 1.1-2.2 1.5-3.5 1.3C17.3 17.4 14.3 19 10.2 19 5.3 19 2 16.5 2 12Z" />
      <path d="M4.5 12V8.5h3.5V5h7v7" />
      <path d="M8 8.5h7" />
      <path d="M8 8.5V12" />
      <path d="M11.5 5v7" />
      <circle cx="6.2" cy="15.2" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

const MigrationIcon = createLucideIcon('Migration', [
  ['rect', { x: '2', y: '3', width: '20', height: '5', rx: '1', key: 'lid' }],
  ['path', { d: 'M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8', key: 'box' }],
  ['path', { d: 'M8 14.5h8', key: 'arrow-shaft' }],
  ['path', { d: 'm12.5 11 3.5 3.5-3.5 3.5', key: 'arrowhead' }],
]);

const navItems = [
  { to: '/', label: '总览仪表盘', labelEn: 'Dashboard', icon: LayoutDashboard, group: 'workspace' },
  { to: '/infra', label: '基础设施', labelEn: 'Infrastructure', icon: Server, group: 'workspace' },
  { to: '/docker', label: '容器运行时', labelEn: 'Docker Runtime', icon: DockerIcon, group: 'workspace' },
  { to: '/nomad', label: 'Nomad 集群', labelEn: 'Nomad Clusters', icon: Boxes, group: 'workspace' },
  { to: '/vault', label: 'Vault 集群', labelEn: 'Vault Clusters', icon: Shield, group: 'workspace' },
  { to: '/consul', label: 'Consul 集群', labelEn: 'Consul Clusters', icon: Network, group: 'workspace' },
  { to: '/integrations', label: '集群联动', labelEn: 'Integrations', icon: Link2, group: 'workspace' },
  { to: '/jobs', label: 'Job 中心', labelEn: 'Job Center', icon: SquarePlay, group: 'workspace' },
  { to: '/cron', label: '定时任务', labelEn: 'Cron Jobs', icon: Clock, group: 'admin' },
  { to: '/audit', label: '审计日志', labelEn: 'Audit Logs', icon: ScrollText, group: 'admin' },
  { to: '/migration-backup', label: '环境迁移', labelEn: 'Migration', icon: MigrationIcon, group: 'admin' },
  { to: '/settings', label: '系统设置', labelEn: 'Settings', icon: Settings, group: 'admin' },
  { to: '/accounts', label: '账号与会话', labelEn: 'Accounts & Sessions', icon: Users, group: 'admin' },
  { to: '/version', label: '版本与升级', labelEn: 'Version & Upgrade', icon: ArrowUpCircle, group: 'admin' },
];

export function navLabelForPath(path: string, locale: Locale = getLocale()): string {
  const item = navItems.find((n) => (n.to === '/' ? path === '/' : path.startsWith(n.to)));
  if (!item) return trText('控制面', 'Control Plane', locale);
  return locale === 'en' ? item.labelEn : item.label;
}

const SIDEBAR_COLLAPSED_KEY = 'nomad-deck.sidebar-collapsed';

function readSidebarCollapsed(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function Layout({ children }: { children: React.ReactNode }) {
  const { user, isAdmin, version, logout, sessionExpired } = useAuth();
  const { isEn, tr } = useI18n();
  const { runningCount, unreadCount, openTaskList } = useOpsDrawer();
  const { unreadCount: notifUnreadCount, unreadErrorCount: notifUnreadErrorCount, markHistoryRead } = useToast();
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(readSidebarCollapsed);
  const [navTooltip, setNavTooltip] = useState<{ index: number; top: number } | null>(null);
  const [notifOpen, setNotifOpen] = useState(false);
  const [serverNotifUnread, setServerNotifUnread] = useState(0);
  const [serverNotifAlertUnread, setServerNotifAlertUnread] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const closeSearch = useCallback(() => setSearchOpen(false), []);
  const navigation = useRef<HTMLElement>(null);
  const loc = useLocation();
  const navigate = useNavigate();

  const refreshNotificationBadge = useCallback(async () => {
    if (!user || sessionExpired) return;
    try {
      const res = await listNotifications(new URLSearchParams({ limit: '1' }));
      setServerNotifUnread(Number(res.unread_count ?? 0));
      setServerNotifAlertUnread(Number(res.unread_alert_count ?? 0));
    } catch {
      // Non-blocking top-bar badge poll.
    }
  }, [user, sessionExpired]);

  useEffect(() => {
    if (!user || sessionExpired) {
      setServerNotifUnread(0);
      setServerNotifAlertUnread(0);
      return;
    }
    void refreshNotificationBadge();
    const timer = window.setInterval(() => {
      void refreshNotificationBadge();
    }, 30000);
    return () => window.clearInterval(timer);
  }, [user, sessionExpired, loc.pathname, refreshNotificationBadge]);

  const totalNotifUnread = notifUnreadCount + serverNotifUnread;
  const totalNotifErrors = notifUnreadErrorCount + serverNotifAlertUnread;

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const searchShortcut = isMac ? '⌘K' : 'Ctrl K';

  // 全局搜索快捷键：macOS 上用 ⌘K，其他平台用 Ctrl+K；会话失效等待重新登录时不响应。
  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if (!isCommandSearchShortcut(event, isMac)) return;
      if (sessionExpired) return;
      // 非 macOS 上在交互终端里保留 Ctrl+K（行尾删除），避免打断终端操作。
      if (!isMac && event.target instanceof Element && event.target.closest('[data-terminal-input]') !== null) {
        return;
      }
      event.preventDefault();
      setSearchOpen((prev) => !prev);
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [isMac, sessionExpired]);

  const toggleCollapsed = () => {
    setNavTooltip(null);
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage quota / private mode failures.
      }
      return next;
    });
  };

  const currentItem = navItems.find((n) => (n.to === '/' ? loc.pathname === '/' : loc.pathname.startsWith(n.to))) || navItems[0];
  const currentItemLabel = isEn ? currentItem.labelEn : currentItem.label;
  const versionLabel = version && version !== 'dev' && !version.startsWith('v') ? `v${version}` : version || 'dev';

  const showNavTooltip = (anchor: HTMLAnchorElement, index: number) => {
    if (!collapsed) return;
    const { top, height } = anchor.getBoundingClientRect();
    setNavTooltip({ index, top: top + height / 2 });
  };

  useEffect(() => {
    if (!menuOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusable = () =>
      Array.from(navigation.current?.querySelectorAll<HTMLElement>('button, a[href]') || []).filter(
        (el) => el.getClientRects().length > 0,
      );
    focusable()[0]?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
      if (event.key === 'Tab') {
        const elements = focusable();
        const first = elements[0];
        const last = elements[elements.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', onKeyDown);
      previous?.focus();
    };
  }, [menuOpen]);

  const handleNavClick = async (event: React.MouseEvent, to: string) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (loc.pathname === to) {
      setMenuOpen(false);
      return;
    }
    if (!(await allowNavigation())) return;
    setMenuOpen(false);
    navigate(to);
    window.scrollTo({ top: 0 });
  };

  const handleLogout = async () => {
    if (!(await allowNavigation())) return;
    await logout();
  };

  return (
    <div className="min-h-screen bg-[#f5f7fb] dark:bg-[#0b1120] transition-colors">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[80] bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 p-3 rounded-lg shadow-lg"
      >
        {tr('跳到主要内容', 'Skip to main content')}
      </a>

      {menuOpen && (
        <button
          type="button"
          className="fixed inset-0 bg-slate-950/50 backdrop-blur-sm z-30 lg:hidden"
          aria-label={tr('关闭导航菜单', 'Close navigation menu')}
          onClick={() => setMenuOpen(false)}
        />
      )}

      <aside
        ref={navigation}
        id="app-navigation"
        className={`app-sidebar fixed inset-y-0 left-0 w-64 ${
          collapsed ? 'lg:w-[72px]' : 'lg:w-64'
        } text-slate-200 flex-col z-40 transition-[transform,width] duration-200 ${
          menuOpen ? 'flex translate-x-0' : 'hidden -translate-x-full'
        } lg:flex lg:translate-x-0`}
      >
        <div className={`shrink-0 ${collapsed ? 'px-5 py-5 lg:px-3 lg:py-4' : 'px-5 py-5'}`}>
          <div className={`flex items-center gap-3 ${collapsed ? 'lg:flex-col lg:gap-2.5' : ''}`}>
            <img
              src="/favicon.svg"
              alt="NomadDeck"
              width={40}
              height={40}
              className={`shrink-0 ${collapsed ? 'w-10 h-10 lg:w-9 lg:h-9' : 'w-10 h-10'}`}
            />
            <div className={`min-w-0 flex-1 ${collapsed ? 'lg:hidden' : ''}`}>
              <div className="font-semibold text-lg text-white tracking-tight leading-none">
                NomadDeck<span className="text-indigo-400">.</span>
              </div>
              <div className="text-[11px] text-slate-400 mt-2 tracking-wider">{tr('集群运维控制面', 'Cluster Ops Control Plane')}</div>
            </div>
            <button
              type="button"
              onClick={toggleCollapsed}
              title={collapsed ? tr('展开左侧导航栏', 'Expand sidebar') : tr('折叠左侧导航栏', 'Collapse sidebar')}
              aria-label={collapsed ? tr('展开左侧导航栏', 'Expand sidebar') : tr('折叠左侧导航栏', 'Collapse sidebar')}
              aria-expanded={!collapsed}
              className="hidden lg:inline-flex shrink-0 items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white transition"
            >
              {collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => setMenuOpen(false)}
              className="lg:hidden shrink-0 p-1 text-slate-400 hover:text-white"
              aria-label={tr('收起菜单', 'Collapse menu')}
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <a
            href="/version"
            onClick={(e) => void handleNavClick(e, '/version')}
            title={tr(`当前版本 ${versionLabel}（点击查看版本与升级）`, `Version ${versionLabel} (click for version & upgrade)`)}
            className={`${
              collapsed ? 'lg:hidden ' : ''
            }mt-3 flex items-start gap-2 rounded-lg bg-white/5 px-2.5 py-2 text-xs text-slate-300 hover:bg-indigo-500/20 hover:text-white transition`}
          >
            <span className="shrink-0 text-slate-400">{tr('版本', 'Version')}</span>
            <span className="min-w-0 break-all font-mono leading-4">{versionLabel}</span>
            <ChevronRight className="ml-auto mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          </a>
        </div>

        <nav aria-label={tr('主导航', 'Main navigation')} onScroll={() => setNavTooltip(null)} className={`flex-1 py-3 overflow-y-auto ${collapsed ? 'px-4 lg:px-2.5' : 'px-4'}`}>
          {navItems.map((item, index) => {
            const Icon = item.icon;
            const itemLabel = isEn ? item.labelEn : item.label;
            const isActive = item.to === '/' ? loc.pathname === '/' : loc.pathname.startsWith(item.to);
            const showGroup = index === 0 || navItems[index - 1].group !== item.group;
            return (
              <React.Fragment key={item.to}>
                {showGroup && (
                  <>
                    <div
                      className={`text-[10px] font-medium uppercase text-slate-500 tracking-widest px-3 mb-2.5 ${
                        index === 0 ? 'mt-1' : 'mt-6'
                      } ${collapsed ? 'lg:hidden' : ''}`}
                    >
                      {item.group === 'workspace' ? tr('集群工作区', 'Workspace') : tr('系统与管理', 'Administration')}
                    </div>
                    {collapsed && index > 0 && (
                      <div className="hidden lg:block mx-2 my-3 border-t border-white/10" aria-hidden="true" />
                    )}
                  </>
                )}
                <a
                  href={item.to}
                  aria-label={itemLabel}
                  aria-current={isActive ? 'page' : undefined}
                  onClick={(e) => void handleNavClick(e, item.to)}
                  onMouseEnter={(e) => showNavTooltip(e.currentTarget, index)}
                  onMouseLeave={() => setNavTooltip(null)}
                  onFocus={(e) => {
                    if (e.currentTarget.matches(':focus-visible')) showNavTooltip(e.currentTarget, index);
                  }}
                  onBlur={() => setNavTooltip(null)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setNavTooltip(null);
                  }}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 mb-1 rounded-xl text-[13px] transition ${
                    collapsed ? 'lg:justify-center lg:px-0' : ''
                  } ${
                    isActive
                      ? 'bg-indigo-500 text-white font-medium shadow-md shadow-indigo-950/20'
                      : 'text-slate-400 hover:bg-white/5 hover:text-white'
                  }`}
                >
                  <Icon className={`shrink-0 ${collapsed ? 'w-4 h-4 lg:w-[18px] lg:h-[18px]' : 'w-4 h-4'}`} />
                  <span className={`truncate ${collapsed ? 'lg:hidden' : ''}`}>{itemLabel}</span>
                  {isActive && (
                    <ChevronRight className={`w-3.5 h-3.5 ml-auto opacity-70 shrink-0 ${collapsed ? 'lg:hidden' : ''}`} />
                  )}
                </a>
              </React.Fragment>
            );
          })}
        </nav>

        {/* Keep the tooltip outside the scroll container so it can extend past the sidebar. */}
        {collapsed && navTooltip && (
          <span
            aria-hidden="true"
            style={{ top: navTooltip.top }}
            className="pointer-events-none absolute left-full ml-2 hidden -translate-y-1/2 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-100 shadow-lg dark:border-slate-600 dark:bg-slate-800 lg:block"
          >
            {isEn ? navItems[navTooltip.index].labelEn : navItems[navTooltip.index].label}
          </span>
        )}

        <div
          className={`rounded-xl bg-white/[0.04] flex items-center text-xs shrink-0 ${
            collapsed ? 'mx-4 mb-4 p-3 gap-3 lg:mx-2.5 lg:p-2 lg:flex-col lg:gap-2' : 'mx-4 mb-4 p-3 gap-3'
          }`}
        >
          <div
            title={`${user?.username || '-'} (${isAdmin ? tr('系统管理员', 'Administrator') : tr('只读运维', 'Read-only Operator')})`}
            className="w-9 h-9 rounded-full bg-indigo-400/15 text-indigo-200 flex items-center justify-center font-semibold text-sm shrink-0"
          >
            {(user?.username || 'A').slice(0, 1).toUpperCase()}
          </div>
          <div className={`truncate flex-1 ${collapsed ? 'lg:hidden' : ''}`}>
            <div className="text-white font-medium truncate">{user?.username || '-'}</div>
            <div className="text-slate-400 mt-0.5">{isAdmin ? tr('系统管理员', 'Administrator') : tr('只读运维', 'Read-only Operator')}</div>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            title={tr('退出登录', 'Sign out')}
            aria-label={tr('退出登录', 'Sign out')}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </aside>

      <div className={`min-h-screen flex flex-col transition-[padding] duration-200 ${collapsed ? 'lg:pl-[72px]' : 'lg:pl-64'}`}>
        <header className="sticky top-0 z-20 grid min-h-16 items-center gap-x-3 gap-y-2 border-b border-slate-200/70 bg-white/90 px-4 py-2 backdrop-blur-md min-[480px]:grid-cols-[minmax(0,1fr)_auto] sm:px-[max(2rem,calc((100%_-_1440px)/2_+_2rem))] dark:border-slate-800/90 dark:bg-[#0d1425]/90">
          <div className="flex min-w-0 items-center gap-2 text-xs text-slate-400 dark:text-slate-500">
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              aria-label={tr('打开导航菜单', 'Open navigation menu')}
              aria-controls="app-navigation"
              aria-expanded={menuOpen}
              className="lg:hidden shrink-0 p-2 -ml-2 text-slate-600 dark:text-slate-300 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="hidden shrink-0 sm:inline">{tr('控制面', 'Control Plane')}</span>
            <ChevronRight className="hidden sm:block w-3 h-3 shrink-0" />
            <span className="font-medium text-sm text-slate-800 dark:text-slate-100 truncate">
              {currentItemLabel}
            </span>
            {!isAdmin && (
              <span className="ml-auto shrink-0 whitespace-nowrap rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-500/15 dark:border-amber-500/30 dark:text-amber-300 min-[480px]:ml-0">
                {tr('只读模式', 'Read-only')}
              </span>
            )}
          </div>

          <div className="grid grid-cols-5 items-center gap-2 max-[480px]:[&>button]:w-full max-[480px]:[&>button]:justify-center max-[480px]:[&>button]:gap-1 max-[480px]:[&>button]:px-1 max-[480px]:[&>button]:whitespace-nowrap min-[480px]:flex min-[480px]:gap-2.5">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              title={tr(`搜索设置项、页面、集群或主机（${searchShortcut}）`, `Search settings, pages, clusters, or hosts (${searchShortcut})`)}
              aria-label={tr(`搜索设置（${searchShortcut}）`, `Search settings (${searchShortcut})`)}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition"
            >
              <Search className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span className="hidden sm:inline">{tr('搜索', 'Search')}</span>
              <kbd className="hidden sm:inline-block ml-1 rounded border border-slate-200 bg-slate-50 px-1.5 font-mono text-[10px] leading-4 text-slate-500 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-400">
                {searchShortcut}
              </kbd>
            </button>
            <button
              type="button"
              onClick={() => setNotifOpen(true)}
              title={
                totalNotifUnread > 0
                  ? tr(
                      `告警与消息：${serverNotifUnread} 条系统通知，${notifUnreadCount} 条本地消息`,
                      `Alerts & Notifications: ${serverNotifUnread} system, ${notifUnreadCount} local`,
                    )
                  : tr('告警与消息中心', 'Alerts & Notifications')
              }
              aria-label={tr('告警与消息中心', 'Alerts & Notifications')}
              className="relative inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition"
            >
              <Bell className={`w-3.5 h-3.5 ${totalNotifErrors > 0 ? 'text-rose-500' : 'text-slate-500 dark:text-slate-400'}`} />
              <span className="hidden sm:inline">{tr('消息', 'Alerts')}</span>
              {totalNotifUnread > 0 && (
                <span
                  className={`inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-white text-[10px] font-semibold max-[480px]:absolute max-[480px]:-right-1 max-[480px]:-top-1 ${
                    totalNotifErrors > 0 ? 'bg-rose-600' : 'bg-indigo-600'
                  }`}
                >
                  {totalNotifUnread > 99 ? '99+' : totalNotifUnread}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={openTaskList}
              title={tr(`后台运维任务：${runningCount} 个运行中，${unreadCount} 个未读异常`, `Background tasks: ${runningCount} running, ${unreadCount} unread errors`)}
              aria-label={tr('后台运维任务', 'Background Tasks')}
              className="relative inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition"
            >
              <Activity className={`w-3.5 h-3.5 ${runningCount > 0 ? 'text-indigo-500 animate-pulse' : 'text-slate-500 dark:text-slate-400'}`} />
              <span className="hidden sm:inline">{tr('后台任务', 'Tasks')}</span>
              {runningCount > 0 ? (
                <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-indigo-600 text-white text-[10px] font-semibold max-[480px]:absolute max-[480px]:-right-1 max-[480px]:-top-1">
                  {runningCount}
                </span>
              ) : unreadCount > 0 ? (
                <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-semibold max-[480px]:absolute max-[480px]:-right-1 max-[480px]:-top-1">
                  {unreadCount}
                </span>
              ) : null}
            </button>
            <LocaleToggleButton />
            <ThemeToggleButton />
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 flex flex-col">
          <div className="page-content max-w-[1440px] w-full mx-auto px-4 py-6 sm:p-8 flex-1">{children}</div>
          <footer className="max-w-[1440px] w-full mx-auto px-4 sm:px-8 py-5 text-[11px] text-slate-400 dark:text-slate-500 flex flex-wrap gap-2 justify-between border-t border-slate-200/50 dark:border-slate-800/60">
            <span>NomadDeck · {versionLabel}</span>
            <span>{tr('Nomad & Vault 统一集群运维控制面', 'Unified Nomad & Vault Cluster Operations Control Plane')}</span>
          </footer>
        </main>
      </div>
      {notifOpen && (
        <NotificationDrawer
          labelForPath={navLabelForPath}
          onUnreadChange={(total, alerts) => {
            setServerNotifUnread(total);
            setServerNotifAlertUnread(alerts);
          }}
          onClose={() => {
            setNotifOpen(false);
            markHistoryRead();
          }}
        />
      )}
      <CommandPalette open={searchOpen} onClose={closeSearch} />
    </div>
  );
}
