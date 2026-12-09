import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, RefreshCw, RotateCw, Search, X, XCircle } from 'lucide-react';
import { apiGet, apiPost, apiPut } from '../lib/api';
import { useAuth } from '../lib/auth';
import { buildTabSearchParams, resolveTabParam } from '../lib/selectionMemory';
import { useI18n } from '../lib/i18n';
import { loadEditorTabMode, saveEditorTabMode, subscribeEditorTabMode, type EditorTabMode } from '../lib/editorIndentation';
import { loadVimPreference, saveVimPreference, subscribeVimPreference } from '../lib/vimMode';
import { useOpsDrawer } from '../lib/opsDrawer';
import {
  filterSettingsCatalog,
  SETTING_ITEMS,
  settingFocusId,
  SETTINGS_TAB_IDS,
  type SettingsTabId,
} from '../lib/settingsCatalog';
import { formatTimeZoneOffset, TIME_ZONE_OPTIONS } from '../lib/timezones';
import { CodeEditor } from '../components/CodeEditor';
import { SmtpSettingsTab } from '../components/SmtpSettingsTab';
import { ReleaseCacheTab } from '../components/ReleaseCacheTab';
import { useToast } from '../components/Toast';
import { useConfirm, type BeforeNavigateDetail } from '../components/ConfirmDialog';
import {
  buildSMTPPayload,
  buildSMTPSnap,
  defaultSMTPConfigState,
  hydrateSMTPConfigState,
  validateSMTPForm,
  type SMTPConfigState,
} from '../lib/notify';
import {
  Badge,
  Button,
  Card,
  ErrorAlert,
  Input,
  LoadingState,
  PageHeader,
  PasswordConfirmModal,
  SecretInput,
  SectionTabs,
  Select,
  StatusBadge,
  Switch,
  TermLabel,
} from '../components/UI';
import { listOperations } from '../api/operations.ts';

const settingMeta = SETTING_ITEMS;

export function SettingsPage() {
  const { isAdmin } = useAuth();
  const { locale, isEn, tr } = useI18n();
  const toast = useToast();
  const askConfirm = useConfirm();
  const { openTask, openTaskList } = useOpsDrawer();
  const [searchParams, setSearchParams] = useSearchParams();

  const validTabs = isAdmin
    ? SETTINGS_TAB_IDS
    : (['general', 'releases', 'cache', 'clusters', 'proxy', 'notifications', 'editor'] as const);
  const tab = resolveTabParam(searchParams, validTabs, 'general') as SettingsTabId;
  const setTab = useCallback(
    (next: SettingsTabId) => {
      const params = buildTabSearchParams(searchParams, next, 'general', { deleteKeys: ['focus'] });
      if (params.toString() !== searchParams.toString()) {
        setSearchParams(params);
      }
    },
    [searchParams, setSearchParams],
  );
  const focusParam = searchParams.get('focus') || '';
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedFocusId, setHighlightedFocusId] = useState('');
  const highlightTimerRef = useRef<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [savingProxy, setSavingProxy] = useState(false);
  const [testingProxy, setTestingProxy] = useState(false);
  const [clearingProxy, setClearingProxy] = useState(false);
  const [savingSMTP, setSavingSMTP] = useState(false);

  const [settings, setSettings] = useState<Record<string, any>>({});
  const timeZoneOffsets = useMemo(() => {
    const now = new Date();
    return Object.fromEntries(TIME_ZONE_OPTIONS.map((zone) => [zone, formatTimeZoneOffset(zone, now)]));
  }, []);
  const [savedSettingsSnap, setSavedSettingsSnap] = useState('');
  const [smtp, setSmtp] = useState<SMTPConfigState>(defaultSMTPConfigState);
  const [savedSMTPSnap, setSavedSMTPSnap] = useState('');

  const [proxy, setProxy] = useState<any>({
    configured: false,
    mode: 'direct' as 'direct' | 'custom',
    type: 'http',
    host: '',
    port: 3128,
    username: '',
    password: '',
    password_set: false,
    no_proxy: '',
    use_for_nomad: false,
    use_for_vault: false,
    use_for_docker_install: false,
    use_for_self_update: false,
  });
  const [savedProxySnap, setSavedProxySnap] = useState('');
  const [proxyTestReport, setProxyTestReport] = useState<{
    title: string;
    tone: 'ok' | 'partial' | 'fail';
    exit_ip?: string;
    results: Array<{ name: string; ok: boolean; status_code?: number; latency_ms?: number; error?: string }>;
  } | null>(null);
  const [masterKey, setMasterKey] = useState<any>(null);
  const [showRotatePw, setShowRotatePw] = useState(false);
  const [err, setErr] = useState('');
  const [vimEnabled, setVimEnabled] = useState<boolean>(loadVimPreference);
  const [editorTabMode, setEditorTabMode] = useState<EditorTabMode>(loadEditorTabMode);

  useEffect(() => subscribeVimPreference(setVimEnabled), []);
  useEffect(() => subscribeEditorTabMode(setEditorTabMode), []);

  const handleVimToggle = (next: boolean) => {
    setVimEnabled(next);
    saveVimPreference(next);
    toast.success(
      next
        ? tr('已开启多行文本框 Vim 模式（保存在当前浏览器）', 'Enabled Vim mode for multiline editors (saved in this browser)')
        : tr('已关闭多行文本框 Vim 模式（保存在当前浏览器）', 'Disabled Vim mode for multiline editors (saved in this browser)'),
    );
  };

  const handleTabModeChange = (next: EditorTabMode) => {
    setEditorTabMode(next);
    saveEditorTabMode(next);
    toast.success(
      next === 'tab'
        ? tr('Tab 缩进已切换为 Tab 字符（保存在当前浏览器）', 'Tab indentation set to Tab character (saved in this browser)')
        : tr('Tab 缩进已切换为 2 个空格（保存在当前浏览器）', 'Tab indentation set to 2 spaces (saved in this browser)'),
    );
  };

  const buildSettingsSnap = (obj: Record<string, any>) => {
    const out: Record<string, any> = {};
    for (const m of settingMeta) {
      if (m.key === 'release.cni_checksums') {
        const raw = obj[m.key];
        out[m.key] = typeof raw === 'string' ? raw : JSON.stringify(raw || {}, null, 2);
      } else {
        out[m.key] = obj[m.key] ?? '';
      }
    }
    return JSON.stringify(out);
  };

  const buildProxySnap = (p: any) =>
    JSON.stringify({
      mode: p.mode,
      type: p.type,
      host: (p.host || '').trim(),
      port: Number(p.port),
      username: (p.username || '').trim(),
      password: p.password || '',
      no_proxy: (p.no_proxy || '').trim(),
      use_for_nomad: Boolean(p.use_for_nomad),
      use_for_vault: Boolean(p.use_for_vault),
      use_for_docker_install: Boolean(p.use_for_docker_install),
      use_for_self_update: Boolean(p.use_for_self_update),
    });

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const [sRes, pRes, nRes] = await Promise.all([
        apiGet('/api/v1/settings'),
        apiGet('/api/v1/settings/proxy'),
        apiGet('/api/v1/settings/smtp'),
      ]);
      const nextSettings = { ...(sRes.settings || {}) };
      if (typeof nextSettings['release.cni_checksums'] !== 'string') {
        nextSettings['release.cni_checksums'] = JSON.stringify(nextSettings['release.cni_checksums'] || {}, null, 2);
      }
      setSettings(nextSettings);
      setSavedSettingsSnap(buildSettingsSnap(nextSettings));

      const pv = pRes.proxy || {};
      const legacyReleases = Boolean(nextSettings['proxy.use_for_releases']);
      const nextProxy = {
        configured: Boolean(pv.configured),
        mode: (pv.configured ? 'custom' : 'direct') as 'direct' | 'custom',
        type: pv.type || 'http',
        host: pv.host || '',
        port: pv.port || 3128,
        username: pv.username || '',
        password: '',
        password_set: Boolean(pv.password_set),
        no_proxy: (pv.no_proxy || []).join(','),
        use_for_nomad: Boolean(nextSettings['proxy.use_for_nomad'] ?? legacyReleases),
        use_for_vault: Boolean(nextSettings['proxy.use_for_vault'] ?? legacyReleases),
        use_for_docker_install: Boolean(nextSettings['proxy.use_for_docker_install'] ?? legacyReleases),
        use_for_self_update: Boolean(nextSettings['proxy.use_for_self_update']),
      };
      setProxy(nextProxy);
      setSavedProxySnap(buildProxySnap(nextProxy));

      const nextSMTP = hydrateSMTPConfigState(nRes?.smtp);
      setSmtp(nextSMTP);
      setSavedSMTPSnap(buildSMTPSnap(nextSMTP));

      if (isAdmin) {
        const mkRes = await apiGet('/api/v1/settings/master-key');
        setMasterKey(mkRes.master_key);
      }
    } catch (ex: any) {
      setErr(ex?.message || tr('加载系统设置失败', 'Failed to load settings'));
    } finally {
      setLoading(false);
    }
  }, [isAdmin, tr]);

  useEffect(() => {
    void load();
  }, [load]);

  const settingsDirty = savedSettingsSnap !== '' && buildSettingsSnap(settings) !== savedSettingsSnap;
  const proxyDirty = savedProxySnap !== '' && buildProxySnap(proxy) !== savedProxySnap;
  const smtpDirty = savedSMTPSnap !== '' && buildSMTPSnap(smtp) !== savedSMTPSnap;

  useEffect(() => {
    if (!settingsDirty && !proxyDirty && !smtpDirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const beforeNavigate = (event: Event) => {
      const navigation = event as CustomEvent<BeforeNavigateDetail>;
      navigation.detail.waitUntil(
        askConfirm(tr('当前系统设置尚未保存，确认放弃更改并离开吗？', 'You have unsaved settings. Discard changes and leave?'), {
          title: tr('未保存的系统设置', 'Unsaved Settings'),
          confirmText: tr('放弃更改', 'Discard'),
        }),
      );
    };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('nomad-deck:before-navigate', beforeNavigate);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('nomad-deck:before-navigate', beforeNavigate);
    };
  }, [settingsDirty, proxyDirty, smtpDirty, askConfirm, tr]);

  const saveSMTP = async (e: React.FormEvent) => {
    e.preventDefault();
    const errMsg = validateSMTPForm(smtp, smtp.enabled, isEn);
    if (errMsg) {
      toast.error(errMsg);
      return;
    }
    setErr('');
    setSavingSMTP(true);
    try {
      const res = await apiPut('/api/v1/settings/smtp', buildSMTPPayload(smtp));
      const nextSMTP = hydrateSMTPConfigState(res?.smtp);
      setSmtp(nextSMTP);
      setSavedSMTPSnap(buildSMTPSnap(nextSMTP));
      toast.success(tr('SMTP 邮件通知配置已保存', 'SMTP notification settings saved'));
    } catch (ex: any) {
      toast.error(ex?.message || tr('保存通知配置失败', 'Failed to save SMTP settings'));
    } finally {
      setSavingSMTP(false);
    }
  };

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setSavingSettings(true);
    try {
      const payload: Record<string, any> = {};
      for (const m of settingMeta) {
        if (!(m.key in settings)) continue;
        if (m.key === 'release.cni_checksums') {
          const raw = String(settings[m.key] || '').trim() || '{}';
          try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              throw new Error(tr('格式应为 JSON 对象', 'Must be a JSON object'));
            }
            payload[m.key] = parsed;
          } catch (parseErr: any) {
            throw new Error(tr(`自定义 CNI 插件校验和 JSON 无效：${parseErr?.message || '语法错误'}`, `Invalid custom CNI checksums JSON: ${parseErr?.message || 'syntax error'}`));
          }
        } else {
          payload[m.key] = settings[m.key];
        }
      }
      const res = await apiPut('/api/v1/settings', payload);
      const next = { ...(res.settings || {}) };
      if (typeof next['release.cni_checksums'] !== 'string') {
        next['release.cni_checksums'] = JSON.stringify(next['release.cni_checksums'] || {}, null, 2);
      }
      setSettings(next);
      setSavedSettingsSnap(buildSettingsSnap(next));
      toast.success(res.restart_required ? tr('设置已保存（部分参数需重启控制面生效）', 'Settings saved (some changes require restarting the control plane)') : tr('系统设置已保存', 'Settings saved'));
    } catch (ex: any) {
      toast.error(ex?.message || tr('保存系统设置失败', 'Failed to save settings'));
    } finally {
      setSavingSettings(false);
    }
  };

  /** 粘贴 http://user:pass@host:port 或 socks5://… 时自动拆分填入协议/主机/端口/认证字段。 */
  const pasteProxyURL = (text: string): boolean => {
    try {
      const url = new URL(text.trim());
      if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(url.protocol)) return false;
      const proto = url.protocol === 'https:' ? 'https' : url.protocol === 'http:' ? 'http' : 'socks5';
      const defaultPort = proto === 'socks5' ? 1080 : proto === 'https' ? 443 : 8080;
      setProxy((prev: any) => ({
        ...prev,
        mode: 'custom',
        type: proto,
        host: url.hostname.replace(/^\[|\]$/g, ''),
        port: Number(url.port) || defaultPort,
        username: decodeURIComponent(url.username),
        password: url.password ? decodeURIComponent(url.password) : prev.password,
      }));
      toast.success(tr('已按代理 URL 自动拆分填入各字段', 'Parsed proxy URL into fields'));
      return true;
    } catch {
      return false;
    }
  };

  const proxyPayload = (enabled = true) => ({
    enabled,
    type: proxy.type,
    host: proxy.host,
    port: Number(proxy.port),
    username: proxy.username,
    password: proxy.password === '' ? undefined : proxy.password,
    no_proxy: proxy.no_proxy
      .split(',')
      .map((s: string) => s.trim())
      .filter(Boolean),
  });

  const switchProxyMode = (nextMode: 'direct' | 'custom') => {
    setProxy((prev: any) => {
      if (
        nextMode === 'custom' &&
        !prev.configured &&
        !prev.use_for_nomad &&
        !prev.use_for_vault &&
        !prev.use_for_docker_install &&
        !prev.use_for_self_update
      ) {
        return {
          ...prev,
          mode: nextMode,
          use_for_nomad: true,
          use_for_vault: true,
          use_for_docker_install: true,
          use_for_self_update: true,
        };
      }
      return { ...prev, mode: nextMode };
    });
  };

  const disabledProxySwitches = {
    'proxy.use_for_releases': false,
    'proxy.use_for_nomad': false,
    'proxy.use_for_vault': false,
    'proxy.use_for_docker_install': false,
    'proxy.use_for_self_update': false,
  };

  const syncNomadArtifactIfNeeded = async (shouldSync: boolean): Promise<string> => {
    if (!shouldSync) return '';
    try {
      const pv = await apiGet('/api/v1/settings/proxy/sync-nomad-artifact/preview');
      const count = Number(pv?.count || 0);
      if (count === 0) return '';
      const clusterList = Array.isArray(pv?.clusters) && pv.clusters.length > 0 ? `（${pv.clusters.join('、')}）` : '';
      const singleNote = pv?.requires_single_confirm
        ? tr('（包含单机集群，重启期间会短暂中断 API 与调度）', ' (includes single-node cluster; brief API/scheduling interruption)')
        : '';
      const ok = await askConfirm(
        tr(
          `检测到 ${count} 个 Nomad 集群的 Artifact 下载引用了控制面代理${clusterList}${singleNote}。是否立即滚动重启这些集群的 Client 节点使新地址生效？`,
          `Found ${count} Nomad cluster(s) whose Artifact downloads use the control-plane proxy${clusterList}${singleNote}. Roll out and restart client nodes now?`,
        ),
        {
          title: tr('同步 Nomad Artifact 代理', 'Sync Nomad Artifact Proxy'),
          confirmText: tr('立即同步并重启', 'Sync & Restart Now'),
        },
      );
      if (!ok) {
        return tr('；Nomad Artifact 代理将在下次节点配置下发时生效', '; Nomad Artifact proxy will apply on next node config rollout');
      }
      const res = await apiPost('/api/v1/settings/proxy/sync-nomad-artifact', { confirm_single_node: true });
      const tasks = Array.isArray(res?.task_ids) ? res.task_ids : [];
      if (tasks.length === 1) {
        openTask(tasks[0], tr('同步 Nomad Artifact 代理', 'Sync Nomad Artifact Proxy'));
      } else if (tasks.length > 1) {
        openTaskList();
      }
      return tr(`，已触发 ${tasks.length} 个 Nomad 集群滚动同步 Artifact 代理`, `; started Artifact proxy sync on ${tasks.length} Nomad cluster(s)`);
    } catch (ex: any) {
      toast.error(ex?.message || tr('检查或同步 Nomad Artifact 代理失败', 'Failed to sync Nomad Artifact proxy'));
      return '';
    }
  };

  const saveProxy = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setSavingProxy(true);
    try {
      const prev = savedProxySnap ? JSON.parse(savedProxySnap) : {};
      const proxyEndpointChanged =
        prev.mode !== proxy.mode ||
        prev.type !== proxy.type ||
        prev.host !== (proxy.host || '').trim() ||
        prev.port !== Number(proxy.port) ||
        prev.username !== (proxy.username || '').trim() ||
        Boolean(proxy.password) ||
        prev.no_proxy !== (proxy.no_proxy || '').trim();

      if (proxy.mode === 'direct') {
        await apiPut('/api/v1/settings/proxy', { enabled: false });
        await apiPut('/api/v1/settings', disabledProxySwitches);
        toast.success(tr('已切换为直连模式（已关闭控制面代理）', 'Switched to Direct mode (control-plane proxy disabled)'));
      } else {
        await apiPut('/api/v1/settings/proxy', proxyPayload(true));
        await apiPut('/api/v1/settings', {
          'proxy.use_for_releases': Boolean(proxy.use_for_nomad || proxy.use_for_vault || proxy.use_for_docker_install),
          'proxy.use_for_nomad': Boolean(proxy.use_for_nomad),
          'proxy.use_for_vault': Boolean(proxy.use_for_vault),
          'proxy.use_for_docker_install': Boolean(proxy.use_for_docker_install),
          'proxy.use_for_self_update': Boolean(proxy.use_for_self_update),
        });
        // Hosts and clusters that reference the control-plane proxy pick up a
        // new address only after their Docker / Nomad config is re-applied.
        let syncMsg = '';
        if (proxyEndpointChanged) {
          const syncRes = await apiPost('/api/v1/settings/proxy/sync-docker', {});
          if (syncRes.count > 0) {
            syncMsg += tr(`，已向 ${syncRes.count} 台引用控制面代理的 Docker 主机下发新配置`, `; re-applied ${syncRes.count} Docker host(s) using the control-plane proxy`);
          }
        }
        syncMsg += await syncNomadArtifactIfNeeded(proxyEndpointChanged);
        toast.success(tr(`下载代理与适用范围已保存${syncMsg}`, `Download proxy & scope saved${syncMsg}`));
      }
      // 代理设置在任务开始时确定；提醒用户已在运行的任务不受本次修改影响。
      try {
        const ops = await listOperations({ status: 'running', limit: 50 });
        const running = (ops.operations || []).length;
        if (running > 0) {
          toast.info(
            tr(
              `有 ${running} 个正在运行的任务仍按修改前的代理设置下载；如需立即使用新设置，可在「后台任务」中取消正在下载的任务后重新发起。`,
              `${running} running task(s) still use the previous proxy setting; cancel a downloading task in Background Tasks and start it again to use the new one.`,
            ),
            { durationMs: 9000 },
          );
        }
      } catch {
        /* 提示失败不影响保存结果 */
      }
      await load();
    } catch (ex: any) {
      toast.error(ex?.message || tr('保存代理失败', 'Failed to save proxy'));
    } finally {
      setSavingProxy(false);
    }
  };

  const clearProxy = async () => {
    if (
      !(await askConfirm(tr('确认清空当前下载代理地址与凭据吗？', 'Clear current download proxy endpoint and credentials?'), {
        title: tr('清空下载代理', 'Clear Download Proxy'),
        confirmText: tr('确认清空', 'Clear'),
        danger: true,
      }))
    ) {
      return;
    }
    setErr('');
    setClearingProxy(true);
    try {
      await apiPut('/api/v1/settings/proxy', { enabled: false });
      await apiPut('/api/v1/settings', disabledProxySwitches);
      toast.success(tr('已清空控制面代理配置', 'Control-plane proxy config cleared'));
      await load();
    } catch (ex: any) {
      toast.error(ex?.message || tr('清空代理失败', 'Failed to clear proxy'));
    } finally {
      setClearingProxy(false);
    }
  };

  const testProxy = async () => {
    setErr('');
    setTestingProxy(true);
    try {
      const res = await apiPost('/api/v1/settings/proxy/test', proxyPayload(true));
      const rep = res.report || {};
      const results = (rep.results || []) as Array<{
        name: string;
        ok: boolean;
        status_code?: number;
        latency_ms?: number;
        error?: string;
      }>;
      const okCount = results.filter((r) => r.ok).length;
      const details = results.map((r) =>
        r.ok
          ? `✓ ${r.name} · HTTP ${r.status_code ?? 200}${typeof r.latency_ms === 'number' ? ` (${r.latency_ms}ms)` : ''}`
          : `✕ ${r.name} · ${r.error || tr('连接失败', 'Connection failed')}`,
      );
      if (rep.exit_ip) {
        details.unshift(`${tr('出口 IP：', 'Exit IP: ')}${rep.exit_ip}`);
      }
      const title =
        results.length === 0
          ? tr('代理测试完成', 'Proxy test complete')
          : okCount === results.length
          ? tr(`代理站点连通 (${okCount}/${results.length})`, `Proxy sites reachable (${okCount}/${results.length})`)
          : okCount > 0
          ? tr(`代理部分连通 (${okCount}/${results.length})`, `Proxy partially reachable (${okCount}/${results.length})`)
          : tr(`代理测试失败 (0/${results.length})`, `Proxy test failed (0/${results.length})`);
      const tone: 'ok' | 'partial' | 'fail' =
        okCount === results.length && results.length > 0 ? 'ok' : okCount > 0 ? 'partial' : 'fail';
      setProxyTestReport({
        title,
        tone,
        exit_ip: rep.exit_ip,
        results,
      });
      if (tone === 'ok') {
        toast.success(title);
      } else if (tone === 'partial') {
        toast.info(title);
      } else {
        toast.error(title, { details });
      }
    } catch (ex: any) {
      setProxyTestReport({
        title: ex?.message || tr('代理测试失败', 'Proxy test failed'),
        tone: 'fail',
        results: [],
      });
      toast.error(ex?.message || tr('代理测试失败', 'Proxy test failed'));
    } finally {
      setTestingProxy(false);
    }
  };

  const settingsFilter = useMemo(
    () => filterSettingsCatalog(searchQuery, locale, isAdmin),
    [searchQuery, locale, isAdmin],
  );

  // 来自 Cmd+K 跳转定位时清空页内搜索词，避免旧过滤条件把标签页切回之前命中的分组。
  useEffect(() => {
    if (focusParam) setSearchQuery('');
  }, [focusParam]);

  // 搜索有结果且当前标签页无命中时，自动切换到第一个命中的标签页。
  useEffect(() => {
    if (focusParam) return;
    if (!settingsFilter.active || settingsFilter.matchedTabs.length === 0) return;
    if (!settingsFilter.matchedTabs.includes(tab)) {
      setTab(settingsFilter.matchedTabs[0]);
    }
  }, [focusParam, settingsFilter, tab, setTab]);

  // 处理来自 Cmd+K 全局搜索的 ?focus= 跳转：等待当前标签内容渲染后滚动到对应配置项并短时高亮，同时清理 URL 中的 focus 参数。
  useEffect(() => {
    if (!focusParam) return;
    const requiresLoadedData = tab !== 'cache' && tab !== 'editor';
    if (requiresLoadedData && loading) return;

    const raf = window.requestAnimationFrame(() => {
      const findTarget = (id: string) => {
        try {
          return document.querySelector<HTMLElement>(`[data-setting-focus="${CSS.escape(id)}"]`);
        } catch {
          return document.querySelector<HTMLElement>(`[data-setting-focus="${id.replace(/"/g, '\\"')}"]`);
        }
      };

      let resolvedId = focusParam;
      let target = findTarget(focusParam);
      if (!target && focusParam.startsWith('proxy-')) {
        resolvedId = 'proxy-mode';
        target = findTarget(resolvedId);
      }

      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setHighlightedFocusId(resolvedId);
        if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = window.setTimeout(() => {
          setHighlightedFocusId('');
        }, 2400);
      }

      const next = new URLSearchParams(searchParams);
      if (next.has('focus')) {
        next.delete('focus');
        setSearchParams(next, { replace: true });
      }
    });

    return () => window.cancelAnimationFrame(raf);
  }, [focusParam, tab, loading, searchParams, setSearchParams]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  const isFocusHighlighted = (id: string) =>
    highlightedFocusId === id || (settingsFilter.active && settingsFilter.matchedFocusIds.has(id));
  const highlightClass = (id: string) =>
    highlightedFocusId === id
      ? 'rounded-xl ring-2 ring-indigo-500 ring-offset-2 ring-offset-white dark:ring-indigo-400 dark:ring-offset-slate-900 bg-indigo-50/50 dark:bg-indigo-500/10 transition-shadow'
      : settingsFilter.active && settingsFilter.matchedFocusIds.has(id)
        ? 'rounded-xl ring-1 ring-indigo-400/80 bg-indigo-50/40 dark:ring-indigo-400/70 dark:bg-indigo-500/10 transition-shadow'
        : '';

  const activeGroupTitle =
    tab === 'general'
      ? tr('基础与调度参数', 'General & Scheduling')
      : tab === 'releases'
      ? tr('版本与分发源参数', 'Releases & Mirrors')
      : tr('集群与快照参数', 'Clusters & Snapshots');
  const allGroupMeta = settingMeta.filter((m) => m.group === tab);
  const filteredGroupMeta = settingsFilter.active
    ? allGroupMeta.filter((m) => settingsFilter.matchedFocusIds.has(settingFocusId(m.key)))
    : allGroupMeta;
  const visibleMeta =
    settingsFilter.active && filteredGroupMeta.length === 0 && (settingsFilter.countsByTab[tab] ?? 0) > 0
      ? allGroupMeta
      : filteredGroupMeta;

  const tabBadge = (id: SettingsTabId, fallback?: string | number) => {
    if (settingsFilter.active) {
      const hits = settingsFilter.countsByTab[id];
      return hits ? hits : undefined;
    }
    return fallback;
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('系统设置', 'Settings')}
        subtitle={tr('全局调度参数、官方发行版下载源、下载代理、编辑器偏好与数据库主密钥轮换', 'Global scheduling parameters, release mirrors, download proxy, editor preferences, and database master key rotation')}
        actions={
          <Button onClick={() => void load()} loading={loading}>
            {!loading && <RefreshCw className="h-4 w-4" />}
            <span>{tr('刷新', 'Refresh')}</span>
          </Button>
        }
      />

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

      <SectionTabs
        tabs={[
          { id: 'general', label: tr('基础与调度', 'General'), badge: tabBadge('general') },
          { id: 'releases', label: tr('版本与分发源', 'Releases'), title: tr('控制 Nomad / Vault / Docker 默认版本、镜像源与下载限速', 'Configure default Nomad / Vault / Docker versions, mirrors, and rate limits'), badge: tabBadge('releases') },
          {
            id: 'cache',
            label: tr('安装包缓存', 'Release Cache'),
            title: tr('查看控制面缓存的 Nomad / Vault / CNI / Docker 安装包、占用空间与清理规则', 'View cached Nomad / Vault / CNI / Docker packages, disk usage, and cleanup rules'),
            badge: tabBadge('cache'),
          },
          { id: 'clusters', label: tr('集群与快照', 'Clusters & Snapshots'), title: tr('管理 Raft 快照目录与保留数、证书告警阈值及终端超时', 'Configure Raft snapshot storage, cert expiry alerts, and terminal timeouts'), badge: tabBadge('clusters') },
          {
            id: 'proxy',
            label: tr('下载代理', 'Download Proxy'),
            title: tr('配置控制面访问 HashiCorp / GitHub / Release 下载时使用的代理与默认生效范围', 'Configure outbound proxy for HashiCorp, GitHub, and release downloads'),
            badge: tabBadge('proxy', proxy.configured ? tr('已启用', 'Enabled') : tr('直连', 'Direct')),
          },
          {
            id: 'notifications',
            label: tr('消息通知', 'Notifications'),
            title: tr('配置 SMTP 邮件通知服务器并选择需要推送告警的集群、巡检与安全事件', 'Configure SMTP relay and subscribe to cluster, cron, backup, and security events'),
            badge: tabBadge('notifications', smtp.enabled ? tr('已启用', 'Enabled') : tr('未启用', 'Off')),
          },
          {
            id: 'editor',
            label: tr('编辑器偏好', 'Editor Preferences'),
            title: tr('配置多行文本框的 Vim 模式与 Tab 缩进方式（仅保存在当前浏览器）', 'Configure Vim mode and Tab indentation for multiline editors (browser-local only)'),
            badge: tabBadge('editor'),
          },
          ...(isAdmin
            ? [
                {
                  id: 'security',
                  label: tr('主密钥与安全', 'Master Key & Security'),
                  title: tr('用于加密数据库中 SSH 私钥、Vault 解封密钥和灾备凭据的主密钥状态与轮换', 'Status and rotation for the master key encrypting SSH keys, Vault unseal keys, and backup secrets'),
                  badge: tabBadge('security'),
                },
              ]
            : []),
        ]}
        active={tab}
        onChange={(id) => setTab(id as SettingsTabId)}
      />

      <ErrorAlert message={err} onClose={() => setErr('')} />

      {tab === 'cache' ? (
        <div className={highlightClass('cache-overview')}>
          <ReleaseCacheTab />
        </div>
      ) : tab === 'editor' ? (
        <Card
          title={tr('编辑器偏好（仅当前浏览器）', 'Editor Preferences (Browser Local)')}
          description={tr(
            '以下设置保存在当前浏览器的 localStorage 中，修改后立即对全站所有可编辑多行文本框生效，不会上传到服务端，也不影响其他用户或设备。',
            'Saved in this browser’s localStorage only. Changes apply immediately to all editable multiline textboxes and are not stored on the server.',
          )}
          actions={<Badge tone="blue">{tr('浏览器本地', 'Browser Local')}</Badge>}
        >
          <div className="max-w-3xl divide-y divide-slate-100 dark:divide-slate-800">
            <div
              data-setting-focus="editor-vim"
              className={`flex flex-col gap-3 py-4 first:pt-0 sm:flex-row sm:items-center sm:justify-between ${isFocusHighlighted('editor-vim') ? `px-3 -mx-3 ${highlightClass('editor-vim')}` : ''}`}
            >
              <div className="space-y-1">
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {tr('多行文本框 Vim 模式', 'Vim Mode for Multiline Editors')}
                </div>
                <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                  {tr(
                    '开启后，全站可编辑的多行文本框与 HCL / JSON 代码编辑器将启用 Vim 键位（Normal / Insert / Visual 模式，支持 :w 触发校验或保存），并在编辑区顶部显示当前模式与快捷键速查。',
                    'Enable Vim keybindings (Normal / Insert / Visual modes, :w validation/save) for all editable multiline textboxes and code editors, displaying a mode badge and shortcut help above the editor.',
                  )}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2.5 sm:pl-6">
                <Switch
                  checked={vimEnabled}
                  label={tr('开启多行文本框 Vim 模式', 'Enable Vim mode for multiline editors')}
                  onChange={handleVimToggle}
                />
                <span className="w-14 text-xs font-medium text-slate-600 dark:text-slate-300">
                  {vimEnabled ? tr('已开启', 'Enabled') : tr('已关闭', 'Disabled')}
                </span>
              </div>
            </div>

            <div
              data-setting-focus="editor-tab-mode"
              className={`flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between ${isFocusHighlighted('editor-tab-mode') ? `px-3 -mx-3 ${highlightClass('editor-tab-mode')}` : ''}`}
            >
              <div className="space-y-1">
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {tr('Tab 键缩进方式', 'Tab Key Indentation')}
                </div>
                <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                  {tr(
                    '设置在多行文本框与代码编辑器中按 Tab / Shift+Tab 键时插入或调整的缩进单位（支持单光标插入与多行选区整体缩进）。',
                    'Choose the indentation unit inserted or adjusted when pressing Tab / Shift+Tab in multiline textboxes and code editors.',
                  )}
                </p>
              </div>
              <div className="shrink-0 sm:w-48 sm:pl-6">
                <Select
                  aria-label={tr('Tab 缩进方式', 'Tab indentation mode')}
                  value={editorTabMode}
                  onChange={(e) => handleTabModeChange(e.target.value as EditorTabMode)}
                >
                  <option value="spaces-2">{tr('2 个空格（默认）', '2 spaces (default)')}</option>
                  <option value="tab">{tr('Tab 字符 (\\t)', 'Tab character (\\t)')}</option>
                </Select>
              </div>
            </div>
          </div>
          <div className="mt-2 border-t border-slate-100 pt-3 text-xs text-slate-400 dark:border-slate-800">
            {tr('更改已自动保存在当前浏览器本地，无需提交保存，刷新或跨标签页均保持同步。', 'Changes are saved locally in this browser automatically and synced immediately across tabs.')}
          </div>
        </Card>
      ) : loading ? (
        <LoadingState label={tr('正在加载系统设置...', 'Loading settings...')} />
      ) : (
        <>
          {(tab === 'general' || tab === 'releases' || tab === 'clusters') && (
            <Card title={activeGroupTitle}>
              <form onSubmit={saveSettings} className="space-y-5">
                {visibleMeta.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    {tr('当前标签页没有匹配的设置项，请切换到带有命中数字的标签页或清空搜索。', 'No matching settings in this tab. Switch to a tab with matches or clear the search.')}
                  </div>
                ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {visibleMeta.map((m) => {
                    const mLabel = isEn ? m.labelEn : m.label;
                    const mTip = isEn ? m.tipEn : m.tip;
                    const labelNode = mTip ? <TermLabel term={mLabel} tip={mTip} /> : mLabel;
                    const focusId = settingFocusId(m.key);
                    const focusRing = isFocusHighlighted(focusId) ? `p-2.5 -m-2.5 ${highlightClass(focusId)}` : '';
                    if (m.type === 'bool') {
                      return (
                        <div key={m.key} data-setting-focus={focusId} className={focusRing}>
                          <label className="flex items-center gap-2.5 pt-5 text-xs font-medium text-slate-700 dark:text-slate-200">
                            <input
                              type="checkbox"
                              disabled={!isAdmin}
                              checked={Boolean(settings[m.key])}
                              onChange={(e) => setSettings({ ...settings, [m.key]: e.target.checked })}
                            />
                            <span>{labelNode}</span>
                          </label>
                        </div>
                      );
                    }
                    if (m.type === 'select') {
                      return (
                        <div key={m.key} data-setting-focus={focusId} className={focusRing}>
                          <Select
                            label={labelNode}
                            disabled={!isAdmin}
                            value={settings[m.key] ?? m.options?.[0]}
                            onChange={(e) => setSettings({ ...settings, [m.key]: e.target.value })}
                          >
                            {m.options?.map((o) => (
                              <option key={o} value={o} data-suffix={m.key === 'cron.timezone' ? timeZoneOffsets[o] : undefined}>{o}</option>
                            ))}
                          </Select>
                        </div>
                      );
                    }
                    if (m.type === 'textarea') {
                      return (
                        <div key={m.key} data-setting-focus={focusId} className={`space-y-1.5 sm:col-span-2 ${focusRing}`}>
                          <label htmlFor={`setting-${m.key}`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">{labelNode}</label>
                          <CodeEditor
                            label={mLabel}
                            value={settings[m.key] ?? '{}'}
                            onChange={(value) => setSettings({ ...settings, [m.key]: value })}
                            textarea={{
                              id: `setting-${m.key}`,
                              rows: 4,
                              disabled: !isAdmin,
                              className: 'w-full rounded-lg border border-[#dce3ee] bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100',
                            }}
                          />
                        </div>
                      );
                    }
                    return (
                      <div key={m.key} data-setting-focus={focusId} className={focusRing}>
                        <Input
                          label={labelNode}
                          disabled={!isAdmin}
                          type={m.type === 'number' ? 'number' : 'text'}
                          value={settings[m.key] ?? ''}
                          onChange={(e) =>
                            setSettings({
                              ...settings,
                              [m.key]: m.type === 'number' ? Number(e.target.value) : e.target.value,
                            })
                          }
                        />
                      </div>
                    );
                  })}
                </div>
                )}
                {isAdmin && (
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
                    <span role="status" className={`text-xs ${settingsDirty ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'}`}>
                      {settingsDirty ? tr('当前表单有未保存的更改', 'You have unsaved changes') : tr('已与服务器配置同步', 'Synced with server')}
                    </span>
                    <Button type="submit" variant="primary" loading={savingSettings} disabled={!settingsDirty}>
                      {savingSettings ? tr('保存中...', 'Saving...') : settingsDirty ? tr('保存系统设置', 'Save Settings') : tr('已保存', 'Saved')}
                    </Button>
                  </div>
                )}
              </form>
            </Card>
          )}

          {tab === 'proxy' && (
            <Card
              title={tr('控制面代理（HTTP / HTTPS / SOCKS5）', 'Control-Plane Proxy (HTTP / HTTPS / SOCKS5)')}
              actions={<StatusBadge value={proxy.configured ? 'enabled' : 'disabled'} label={proxy.configured ? tr('已启用自定义代理', 'Custom Proxy Active') : tr('直连', 'Direct')} />}
            >
              <form onSubmit={saveProxy} className="max-w-[1040px] space-y-5">
                <p className="max-w-3xl text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  {tr(
                    '集中控制 Nomad 集群、Vault 集群、Docker 安装/升级及镜像拉取、控制面 GitHub 自更新与版本检查是否走系统代理，保存后立即生效。',
                    'Centrally control whether Nomad, Vault, Docker install/upgrade & image pulls, and GitHub self-update use the system proxy. Changes take effect immediately.',
                  )}
                </p>

                <div
                  data-setting-focus="proxy-mode"
                  className={`max-w-2xl space-y-2 ${isFocusHighlighted('proxy-mode') ? `p-2.5 -m-2.5 ${highlightClass('proxy-mode')}` : ''}`}
                >
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">{tr('出站方式', 'Outbound Mode')}</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      disabled={!isAdmin}
                      onClick={() => switchProxyMode('direct')}
                      className={`text-left rounded-xl border p-3 transition ${
                        proxy.mode === 'direct'
                          ? 'border-indigo-500 bg-indigo-50/70 dark:border-indigo-400 dark:bg-indigo-500/15'
                          : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tr('直连网络', 'Direct Network')}</span>
                        <span className={`h-2.5 w-2.5 rounded-full ${proxy.mode === 'direct' ? 'bg-indigo-600 dark:bg-indigo-400' : 'bg-slate-200 dark:bg-slate-700'}`} />
                      </div>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{tr('直接访问官方下载源与 GitHub，适合出网畅通环境。', 'Connect directly to upstream mirrors and GitHub.')}</p>
                    </button>
                    <button
                      type="button"
                      disabled={!isAdmin}
                      onClick={() => switchProxyMode('custom')}
                      className={`text-left rounded-xl border p-3 transition ${
                        proxy.mode === 'custom'
                          ? 'border-indigo-500 bg-indigo-50/70 dark:border-indigo-400 dark:bg-indigo-500/15'
                          : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tr('自定义下载代理', 'Custom Proxy')}</span>
                        <span className={`h-2.5 w-2.5 rounded-full ${proxy.mode === 'custom' ? 'bg-indigo-600 dark:bg-indigo-400' : 'bg-slate-200 dark:bg-slate-700'}`} />
                      </div>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{tr('通过 HTTP / HTTPS / SOCKS5 代理出站，支持连通性测试。', 'Route outbound traffic via HTTP / HTTPS / SOCKS5 proxy with connectivity testing.')}</p>
                    </button>
                  </div>
                </div>

                {proxy.mode === 'custom' && (
                  <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
                    <div className="xl:col-span-6 space-y-4">
                      <div
                        data-setting-focus="proxy-endpoint"
                        className={`rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/30 p-4 space-y-3.5 ${highlightClass('proxy-endpoint')}`}
                      >
                        <div className="space-y-0.5">
                          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">{tr('1. 代理服务器地址', '1. Proxy Server Endpoint')}</div>
                          <div className="text-[11px] text-slate-400 dark:text-slate-500">
                            {tr('支持在主机地址框直接粘贴 ', 'Paste ')}<code className="font-mono">http://user:pass@host:port</code>{tr(' 自动拆分', ' into Host to auto-split')}
                          </div>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-[112px_minmax(0,1fr)_92px] gap-3 items-start">
                          <Select
                            label={tr('协议', 'Protocol')}
                            disabled={!isAdmin}
                            value={proxy.type}
                            onChange={(e) => {
                              const nextType = e.target.value;
                              setProxy({
                                ...proxy,
                                type: nextType,
                              });
                            }}
                          >
                            <option value="http">HTTP</option>
                            <option value="https">HTTPS</option>
                            <option value="socks5">SOCKS5</option>
                          </Select>
                          <Input
                            label={tr('主机地址', 'Host')}
                            required
                            disabled={!isAdmin}
                            placeholder={tr('例：10.0.0.1 或 proxy.example.com', 'e.g. 10.0.0.1 or proxy.example.com')}
                            value={proxy.host}
                            onPaste={(e) => {
                              const text = e.clipboardData?.getData('text') || '';
                              if (pasteProxyURL(text)) e.preventDefault();
                            }}
                            onBlur={(e) => {
                              const val = e.target.value.trim();
                              if (/^(https?|socks5h?):\/\//i.test(val)) pasteProxyURL(val);
                            }}
                            onChange={(e) => setProxy({ ...proxy, host: e.target.value })}
                          />
                          <Input
                            label={tr('端口', 'Port')}
                            type="number"
                            min={1}
                            max={65535}
                            required
                            disabled={!isAdmin}
                            placeholder={tr('例：3128', 'e.g. 3128')}
                            value={proxy.port}
                            onChange={(e) => setProxy({ ...proxy, port: Number(e.target.value) })}
                          />
                        </div>
                      </div>

                      <div
                        data-setting-focus="proxy-auth"
                        className={`rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/30 p-4 space-y-3.5 ${highlightClass('proxy-auth')}`}
                      >
                        <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">{tr('2. 身份认证与直连例外（可选）', '2. Auth & Bypass Rules (optional)')}</div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <Input
                            label={tr('用户名', 'Username')}
                            disabled={!isAdmin}
                            placeholder={tr('无需认证可留空', 'Optional')}
                            value={proxy.username}
                            onChange={(e) => setProxy({ ...proxy, username: e.target.value })}
                          />
                          <SecretInput
                            label={tr('密码', 'Password')}
                            disabled={!isAdmin}
                            value={proxy.password}
                            hasStoredValue={Boolean(proxy.password_set)}
                            resetKey={proxy.password_set}
                            onChangeValue={(v) => setProxy({ ...proxy, password: v })}
                            onRevealStored={
                              isAdmin
                                ? async () => {
                                    const r = await apiPost('/api/v1/settings/proxy/reveal', {});
                                    return r.password || '';
                                  }
                                : undefined
                            }
                          />
                        </div>
                        <Input
                          label={<TermLabel term={tr('直连例外（no_proxy）', 'Bypass List (no_proxy)')} tip={tr('不经过代理直连的主机名、IP 或 CIDR，多个值用英文逗号分隔。', 'Comma-separated hostnames, IPs, or CIDRs to bypass the proxy.')} />}
                          disabled={!isAdmin}
                          placeholder={tr('例：localhost,127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,.corp.local', 'e.g. localhost,127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,.corp.local')}
                          value={proxy.no_proxy}
                          onChange={(e) => setProxy({ ...proxy, no_proxy: e.target.value })}
                        />
                      </div>
                    </div>

                    <div
                      data-setting-focus="proxy-scope"
                      className={`xl:col-span-6 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/30 p-4 space-y-4 ${highlightClass('proxy-scope')}`}
                    >
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">{tr('3. 按场景启用下载代理', '3. Proxy Scope')}</div>
                      <div className="space-y-2">
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          {tr('控制面出站（Control Plane · HTTP / HTTPS / SOCKS5）', 'Control Plane Outbound (HTTP / HTTPS / SOCKS5)')}
                        </div>
                        <div className="divide-y divide-slate-200/70 dark:divide-slate-800/80">
                          <div className="flex items-center justify-between gap-4 py-2.5 first:pt-0">
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-slate-800 dark:text-slate-200">{tr('Nomad 集群（部署 / 扩容 / 升级 / CNI 插件）', 'Nomad Clusters (Deploy / Scale / Upgrade / CNI)')}</div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('控制面获取 Nomad 官方版本列表、安装包及 CNI 插件包时使用系统代理', 'Control plane uses system proxy for Nomad release lists, binaries, and CNI plugins')}</div>
                            </div>
                            <Switch
                              checked={Boolean(proxy.use_for_nomad)}
                              disabled={!isAdmin}
                              onChange={(v) => setProxy({ ...proxy, use_for_nomad: v })}
                              label={tr('Nomad 集群使用系统代理', 'Use proxy for Nomad')}
                            />
                          </div>
                          <div className="flex items-center justify-between gap-4 py-2.5">
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-slate-800 dark:text-slate-200">{tr('Vault 集群（部署 / 扩容 / 升级 / 版本列表）', 'Vault Clusters (Deploy / Scale / Upgrade / Versions)')}</div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('控制面获取 Vault 官方版本列表、部署、扩容与滚动升级安装包时使用系统代理', 'Control plane uses system proxy for Vault release lists and cluster binaries')}</div>
                            </div>
                            <Switch
                              checked={Boolean(proxy.use_for_vault)}
                              disabled={!isAdmin}
                              onChange={(v) => setProxy({ ...proxy, use_for_vault: v })}
                              label={tr('Vault 集群使用系统代理', 'Use proxy for Vault')}
                            />
                          </div>
                          <div className="flex items-center justify-between gap-4 py-2.5">
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-slate-800 dark:text-slate-200">{tr('Docker 安装 / 升级（获取安装包与版本列表）', 'Docker Install / Upgrade (Fetch Packages & Versions)')}</div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('控制面拉取 Docker 官方仓库索引及下载安装包时使用系统代理（不影响被控端包管理器）', 'Control plane uses system proxy when fetching Docker APT/RPM indices and packages (does not affect host pkg manager)')}</div>
                            </div>
                            <Switch
                              checked={Boolean(proxy.use_for_docker_install)}
                              disabled={!isAdmin}
                              onChange={(v) => setProxy({ ...proxy, use_for_docker_install: v })}
                              label={tr('Docker 安装与升级使用系统代理', 'Use proxy for Docker install')}
                            />
                          </div>
                          <div className="flex items-center justify-between gap-4 py-2.5 last:pb-0">
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-slate-800 dark:text-slate-200">{tr('控制面自更新与版本检查（GitHub）', 'Control Plane Self-Update (GitHub)')}</div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('控制面检测新版本并从 GitHub Release 下载二进制包时使用系统代理', 'Control plane uses system proxy for GitHub release checks and self-update downloads')}</div>
                            </div>
                            <Switch
                              checked={Boolean(proxy.use_for_self_update)}
                              disabled={!isAdmin}
                              onChange={(v) => setProxy({ ...proxy, use_for_self_update: v })}
                              label={tr('控制面自更新使用系统代理', 'Use proxy for self-update')}
                            />
                          </div>
                        </div>
                      </div>

                      <div className="border-t border-slate-200/80 pt-3 text-[11px] leading-relaxed text-slate-500 dark:border-slate-800 dark:text-slate-400">
                        {tr(
                          '被控主机的代理（包管理器、Docker 镜像拉取、Nomad Artifact 下载）在 Nomad 集群的「集群代理」和主机详情的「出站代理」中设置，可以引用这里的控制面代理（仅 HTTP / HTTPS）。被引用时不能改为 SOCKS5 或清空。',
                          'Managed-host proxies (package manager, Docker image pulls, Nomad artifacts) are set in the Nomad cluster proxy and the host detail "Outbound Proxy". They can reference this control-plane proxy (HTTP / HTTPS only); while referenced it cannot become SOCKS5 or be cleared.',
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {proxyTestReport && (
                  <div
                    role="status"
                    className={`rounded-xl border p-4 text-xs space-y-2.5 ${
                      proxyTestReport.tone === 'ok'
                        ? 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-500/30 dark:bg-emerald-950/25'
                        : proxyTestReport.tone === 'partial'
                          ? 'border-amber-200 bg-amber-50/60 dark:border-amber-500/30 dark:bg-amber-950/25'
                          : 'border-rose-200 bg-rose-50/60 dark:border-rose-500/30 dark:bg-rose-950/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                        <span>{proxyTestReport.title}</span>
                        {proxyTestReport.exit_ip && (
                          <span className="rounded-md bg-white/80 px-2 py-0.5 font-mono text-[11px] font-normal text-slate-600 dark:bg-slate-900 dark:text-slate-300">
                            {tr('出口 IP：', 'Exit IP: ')}{proxyTestReport.exit_ip}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        aria-label={tr('关闭测试报告', 'Dismiss test report')}
                        onClick={() => setProxyTestReport(null)}
                        className="rounded p-1 text-slate-400 hover:bg-white/60 hover:text-slate-700 dark:hover:bg-slate-800"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="text-xs">{tr('本测试仅使用 HEAD 检查站点连通性。HTTP 403/404 表示已收到站点响应；未验证具体安装包、Release 资产或持续下载。', 'HEAD checks site connectivity only. HTTP 403/404 means the site responded; package assets and sustained downloads have not been verified.')}</p>
                    {proxyTestReport.results.length > 0 && (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {proxyTestReport.results.map((r) => (
                          <div
                            key={r.name}
                            className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white/90 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/80"
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              {r.ok ? (
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                              ) : (
                                <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                              )}
                              <span className="truncate font-medium text-slate-800 dark:text-slate-200">{r.name}</span>
                            </div>
                            <span className="shrink-0 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              {r.ok
                                ? `${tr('站点可达', 'Site reachable')} · HTTP ${r.status_code ?? 200}${typeof r.latency_ms === 'number' ? ` · ${r.latency_ms}ms` : ''}`
                                : r.error || tr('失败', 'Failed')}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {isAdmin && (
                  <div
                    data-setting-focus="proxy-actions"
                    className={`flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800 ${isFocusHighlighted('proxy-actions') ? `px-2.5 py-2 -mx-2.5 ${highlightClass('proxy-actions')}` : ''}`}
                  >
                    <span role="status" className={`text-xs ${proxyDirty ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'}`}>
                      {proxyDirty ? tr('代理配置有未保存更改', 'Unsaved proxy changes') : tr('已与服务器配置同步', 'Synced with server')}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {proxy.configured && (
                        <Button variant="danger-outline" loading={clearingProxy} onClick={() => void clearProxy()}>
                          {tr('清空代理', 'Clear Proxy')}
                        </Button>
                      )}
                      {proxy.mode === 'custom' && (
                        <Button type="button" onClick={() => void testProxy()} loading={testingProxy}>
                          {testingProxy ? tr('测试中...', 'Testing...') : tr('测试代理', 'Test Proxy')}
                        </Button>
                      )}
                      <Button type="submit" variant="primary" loading={savingProxy} disabled={!proxyDirty && proxy.mode !== 'direct'}>
                        {savingProxy ? tr('保存中...', 'Saving...') : tr('保存代理', 'Save Proxy')}
                      </Button>
                    </div>
                  </div>
                )}
              </form>
            </Card>
          )}

          {tab === 'notifications' && (
            <SmtpSettingsTab
              isAdmin={isAdmin}
              smtp={smtp}
              dirty={smtpDirty}
              saving={savingSMTP}
              highlightedFocusId={highlightedFocusId}
              matchedFocusIds={settingsFilter.active ? settingsFilter.matchedFocusIds : undefined}
              onChange={setSmtp}
              onSave={saveSMTP}
            />
          )}

          {tab === 'security' && isAdmin && masterKey && (
            <div data-setting-focus="security-master-key" className={highlightClass('security-master-key')}>
            <Card
              title={
                <TermLabel
                  term={tr('主密钥状态与在线轮换', 'Master Key Status & Rotation')}
                  tip={tr('控制面使用主密钥通过 AES-GCM 加密 SSH 私钥、Vault Unseal Key 和灾备密码；轮换会用新密钥重加密库内全部密文与快照签名。', 'The master key encrypts SSH private keys, Vault unseal keys, and backup secrets via AES-GCM; rotation re-encrypts all records and snapshot signatures.')}
                />
              }
              actions={
                <Button size="sm" onClick={() => void load()} loading={loading}>
                  {!loading && <RefreshCw className="h-3.5 w-3.5" />}
                  <span>{tr('刷新', 'Refresh')}</span>
                </Button>
              }
            >
              <div className="space-y-3 text-xs">
                <div className="flex justify-between items-center py-1 border-b border-slate-100 dark:border-slate-800">
                  <span className="text-slate-500">{tr('当前主密钥', 'Current Master Key')}</span>
                  <span className="font-mono font-medium">
                    {masterKey.primary_key_id} ({masterKey.primary_source})
                  </span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-slate-100 dark:border-slate-800">
                  <span className="text-slate-500">{tr('待轮换新密钥', 'Pending Next Key')}</span>
                  <span className="font-mono">
                    {masterKey.next_key_id ? `${masterKey.next_key_id} (${masterKey.next_source})` : tr('未加载', 'Not loaded')}
                  </span>
                </div>
                {masterKey.journal && (
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/70 dark:border-slate-800 p-3">
                    {tr('轮换进度：', 'Rotation progress: ')}<StatusBadge value={masterKey.journal.state} />{' '}
                    <span className="ml-2">
                      {tr(
                        `重加密记录 ${masterKey.journal.progress?.reencrypted_rows || 0} 条 · 快照 ${masterKey.journal.progress?.snapshots_done || 0}/${masterKey.journal.progress?.snapshots_total || 0}`,
                        `Re-encrypted ${masterKey.journal.progress?.reencrypted_rows || 0} row(s) · Snapshots ${masterKey.journal.progress?.snapshots_done || 0}/${masterKey.journal.progress?.snapshots_total || 0}`,
                      )}
                    </span>
                  </div>
                )}
                {masterKey.next_steps && <p className="text-slate-600 dark:text-slate-300 leading-relaxed">{masterKey.next_steps}</p>}
                <Button
                  variant="primary"
                  disabled={!masterKey.rotation_ready || masterKey.running}
                  onClick={() => setShowRotatePw(true)}
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  <span>{tr('发起主密钥轮换', 'Rotate Master Key')}</span>
                </Button>
              </div>
            </Card>
            </div>
          )}
        </>
      )}

      <PasswordConfirmModal
        open={showRotatePw}
        title={tr('发起主密钥在线轮换', 'Confirm Master Key Rotation')}
        onClose={() => setShowRotatePw(false)}
        onConfirm={async (pw) => {
          await apiPost('/api/v1/settings/master-key/rotate', { current_password: pw });
          toast.success(tr('主密钥轮换已启动，请刷新查看进度', 'Master key rotation started; refresh to view progress'));
          await load();
        }}
      />
    </div>
  );
}
