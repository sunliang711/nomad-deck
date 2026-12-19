import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { getMasterKeyStatus, getProxy, getSettings, getSMTP, previewArtifactProxySync, putProxy, putSettings, putSMTP, syncArtifactProxy, syncDockerProxy, testProxy as runProxyTest, type MasterKeyStatus } from '../../api/settings.ts';
import { useAuth } from '../../lib/auth';
import { buildTabSearchParams, resolveTabParam } from '../../lib/selectionMemory';
import { useI18n } from '../../lib/i18n';
import { loadEditorTabMode, saveEditorTabMode, subscribeEditorTabMode, type EditorTabMode } from '../../lib/editorIndentation';
import { loadVimPreference, saveVimPreference, subscribeVimPreference } from '../../lib/vimMode';
import { useOpsDrawer } from '../../lib/opsDrawer';
import { filterSettingsCatalog, SETTING_ITEMS, settingFocusId, SETTINGS_TAB_IDS, type SettingsTabId } from '../../lib/settingsCatalog';
import { validateSessionDurations } from '../../lib/sessionDuration';
import { formatTimeZoneOffset, TIME_ZONE_OPTIONS } from '../../lib/timezones';
import { useToast } from '../../components/Toast';
import { useConfirm, type BeforeNavigateDetail } from '../../components/ConfirmDialog';
import { buildSMTPPayload, buildSMTPSnap, defaultSMTPConfigState, hydrateSMTPConfigState, validateSMTPForm, type SMTPConfigState } from '../../lib/notify';
import {
  buildOriginConfigSnap,
  collectConfiguredOrigins,
  defaultOriginConfigState,
  hydrateOriginConfig,
  normalizeOriginComparison,
  parseAllowedOriginsText,
  type OriginConfigState,
} from './originSecurity';
import { listOperations } from '../../api/operations.ts';

export const settingMeta = SETTING_ITEMS;

/**
 * State of the system settings page: settings values and drafts by tab,
 * search and focus highlighting, the outbound proxy with its test report,
 * editor preferences and the master key panel.
 */
export function useSettingsPage() {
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
  const [savingOrigin, setSavingOrigin] = useState(false);

  const [settings, setSettings] = useState<Record<string, any>>({});
  const [originConfig, setOriginConfig] = useState<OriginConfigState>(defaultOriginConfigState);
  const [savedOriginSnap, setSavedOriginSnap] = useState('');
  const [startupPublicURL, setStartupPublicURL] = useState('');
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
    use_for_consul: false,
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
  const [masterKey, setMasterKey] = useState<MasterKeyStatus | null>(null);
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
      use_for_consul: Boolean(p.use_for_consul),
      use_for_docker_install: Boolean(p.use_for_docker_install),
      use_for_self_update: Boolean(p.use_for_self_update),
    });

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const [sRes, pRes, nRes] = await Promise.all([
        getSettings(),
        getProxy(),
        getSMTP(),
      ]);
      const nextSettings = { ...(sRes.settings || {}) };
      if (typeof nextSettings['release.cni_checksums'] !== 'string') {
        nextSettings['release.cni_checksums'] = JSON.stringify(nextSettings['release.cni_checksums'] || {}, null, 2);
      }
      setSettings(nextSettings);
      setSavedSettingsSnap(buildSettingsSnap(nextSettings));

      const nextOrigin = hydrateOriginConfig(sRes.settings);
      setOriginConfig(nextOrigin);
      setSavedOriginSnap(buildOriginConfigSnap(nextOrigin));
      setStartupPublicURL(sRes.startup_public_url || '');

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
        use_for_consul: Boolean(nextSettings['proxy.use_for_consul'] ?? legacyReleases),
        use_for_docker_install: Boolean(nextSettings['proxy.use_for_docker_install'] ?? legacyReleases),
        use_for_self_update: Boolean(nextSettings['proxy.use_for_self_update']),
      };
      setProxy(nextProxy);
      setSavedProxySnap(buildProxySnap(nextProxy));

      const nextSMTP = hydrateSMTPConfigState(nRes?.smtp);
      setSmtp(nextSMTP);
      setSavedSMTPSnap(buildSMTPSnap(nextSMTP));

      if (isAdmin) {
        const mkRes = await getMasterKeyStatus();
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
  const originDirty = savedOriginSnap !== '' && buildOriginConfigSnap(originConfig) !== savedOriginSnap;

  useEffect(() => {
    if (!settingsDirty && !proxyDirty && !smtpDirty && !originDirty) return;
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
  }, [settingsDirty, proxyDirty, smtpDirty, originDirty, askConfirm, tr]);

  const saveOriginSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const allowedList = parseAllowedOriginsText(originConfig.allowed_origins_text);
    const trimmedPublic = originConfig.public_url.trim();
    if (originConfig.origin_mode === 'strict' && !trimmedPublic && allowedList.length === 0) {
      toast.error(tr('严格模式下必须至少配置一个主外部访问地址或额外允许来源', 'Strict mode requires at least a Public URL or one allowed origin'));
      return;
    }
    const browserOrigin = typeof window !== 'undefined' ? normalizeOriginComparison(window.location.origin) : '';
    const configuredOrigins = collectConfiguredOrigins(originConfig);
    if (originConfig.origin_mode === 'strict' && browserOrigin && !configuredOrigins.includes(browserOrigin)) {
      const ok = await askConfirm(
        tr(
          `当前浏览器来源（${browserOrigin}）不在新配置的允许列表内。保存后当前页面将无法继续提交操作，需改用新配置的域名访问。确认继续保存吗？`,
          `The current browser origin (${browserOrigin}) is not in the new allowlist. After saving, this tab will no longer be allowed to mutate settings and you will need to switch to a configured origin. Save anyway?`,
        ),
        {
          title: tr('确认切换为严格来源模式', 'Confirm Strict Origin Lockout'),
          confirmText: tr('确认保存', 'Save Anyway'),
          danger: true,
        },
      );
      if (!ok) return;
    }
    setErr('');
    setSavingOrigin(true);
    try {
      const res = await putSettings({
        'server.public_url': trimmedPublic,
        'security.origin_mode': originConfig.origin_mode,
        'security.allowed_origins': allowedList,
      });
      const nextOrigin = hydrateOriginConfig(res.settings);
      setOriginConfig(nextOrigin);
      setSavedOriginSnap(buildOriginConfigSnap(nextOrigin));
      setStartupPublicURL(res.startup_public_url || '');
      toast.success(tr('外部访问地址与来源策略已保存并立即生效', 'Public URL & Origin policy saved and applied immediately'));
    } catch (ex: unknown) {
      const msg = ex instanceof Error ? ex.message : '';
      toast.error(msg || tr('保存来源策略失败', 'Failed to save origin policy'));
    } finally {
      setSavingOrigin(false);
    }
  };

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
      const res = await putSMTP(buildSMTPPayload(smtp));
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
      if ('auth.session_ttl' in payload || 'auth.session_idle' in payload) {
        const errMsg = validateSessionDurations(
          payload['auth.session_ttl'] ?? settings['auth.session_ttl'],
          payload['auth.session_idle'] ?? settings['auth.session_idle'],
          isEn,
        );
        if (errMsg) {
          throw new Error(errMsg);
        }
      }
      const res = await putSettings(payload);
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
        !prev.use_for_consul &&
        !prev.use_for_docker_install &&
        !prev.use_for_self_update
      ) {
        return {
          ...prev,
          mode: nextMode,
          use_for_nomad: true,
          use_for_vault: true,
          use_for_consul: true,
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
    'proxy.use_for_consul': false,
    'proxy.use_for_docker_install': false,
    'proxy.use_for_self_update': false,
  };

  const syncNomadArtifactIfNeeded = async (shouldSync: boolean): Promise<string> => {
    if (!shouldSync) return '';
    try {
      const pv = await previewArtifactProxySync();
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
      const res = await syncArtifactProxy(true);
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
        await putProxy({ enabled: false });
        await putSettings(disabledProxySwitches);
        toast.success(tr('已切换为直连模式（已关闭控制面代理）', 'Switched to Direct mode (control-plane proxy disabled)'));
      } else {
        await putProxy(proxyPayload(true));
        await putSettings({
          'proxy.use_for_releases': Boolean(proxy.use_for_nomad || proxy.use_for_vault || proxy.use_for_consul || proxy.use_for_docker_install),
          'proxy.use_for_nomad': Boolean(proxy.use_for_nomad),
          'proxy.use_for_vault': Boolean(proxy.use_for_vault),
          'proxy.use_for_consul': Boolean(proxy.use_for_consul),
          'proxy.use_for_docker_install': Boolean(proxy.use_for_docker_install),
          'proxy.use_for_self_update': Boolean(proxy.use_for_self_update),
        });
        // Hosts and clusters that reference the control-plane proxy pick up a
        // new address only after their Docker / Nomad config is re-applied.
        let syncMsg = '';
        if (proxyEndpointChanged) {
          const syncRes = await syncDockerProxy();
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
      await putProxy({ enabled: false });
      await putSettings(disabledProxySwitches);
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
      const res = await runProxyTest(proxyPayload(true));
      const rep = res.report;
      const results = rep.results || [];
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

  return {
    searchParams,
    setSearchParams,
    searchQuery,
    setSearchQuery,
    highlightedFocusId,
    setHighlightedFocusId,
    loading,
    setLoading,
    savingSettings,
    setSavingSettings,
    savingProxy,
    setSavingProxy,
    testingProxy,
    setTestingProxy,
    clearingProxy,
    setClearingProxy,
    savingSMTP,
    setSavingSMTP,
    savingOrigin,
    originConfig,
    setOriginConfig,
    startupPublicURL,
    originDirty,
    saveOriginSettings,
    settings,
    setSettings,
    savedSettingsSnap,
    setSavedSettingsSnap,
    smtp,
    setSmtp,
    savedSMTPSnap,
    setSavedSMTPSnap,
    proxy,
    setProxy,
    savedProxySnap,
    setSavedProxySnap,
    proxyTestReport,
    setProxyTestReport,
    masterKey,
    setMasterKey,
    showRotatePw,
    setShowRotatePw,
    err,
    setErr,
    vimEnabled,
    setVimEnabled,
    editorTabMode,
    setEditorTabMode,
    toast,
    askConfirm,
    validTabs,
    tab,
    setTab,
    focusParam,
    highlightTimerRef,
    timeZoneOffsets,
    handleVimToggle,
    handleTabModeChange,
    buildSettingsSnap,
    buildProxySnap,
    load,
    settingsDirty,
    proxyDirty,
    smtpDirty,
    saveSMTP,
    saveSettings,
    pasteProxyURL,
    proxyPayload,
    switchProxyMode,
    disabledProxySwitches,
    syncNomadArtifactIfNeeded,
    saveProxy,
    clearProxy,
    testProxy,
    settingsFilter,
    isFocusHighlighted,
    highlightClass,
    activeGroupTitle,
    allGroupMeta,
    filteredGroupMeta,
    visibleMeta,
    tabBadge,
    isAdmin,
    locale,
    isEn,
    tr,
    openTask,
    openTaskList,
  };
}

export type SettingsPageState = ReturnType<typeof useSettingsPage>;
