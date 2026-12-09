// Host-side proxy chain: every download a managed host makes resolves its
// proxy through the consumer's own setting, the host default outbound proxy,
// then the Nomad cluster proxy; nothing set means direct. Mode "system"
// references the control-plane proxy.

export type ProxyLevel = 'cluster' | 'host' | 'consumer';
export type ProxyMode = '' | 'system' | 'none' | 'custom';

export interface EffectiveProxy {
  source: 'self' | 'host' | 'cluster' | 'default' | string;
  mode: string;
  url?: string;
  error?: string;
}

export interface ControlPlaneProxy {
  configured: boolean;
  type?: string;
  address?: string;
  no_proxy?: string[];
}

export interface ProxyDraft {
  mode: ProxyMode;
  url: string;
  username: string;
  password: string;
  password_set: boolean;
  clear_password: boolean;
  no_proxy: string;
}

export interface ProxyTestResult {
  ok: boolean;
  registry: string;
  status_code: number;
  duration_ms: number;
  error?: string;
  via?: string;
  source?: string;
}

type Tr = (zh: string, en: string) => string;

export function emptyProxyDraft(): ProxyDraft {
  return { mode: '', url: '', username: '', password: '', password_set: false, clear_password: false, no_proxy: '' };
}

export function proxyDraftFrom(p: any, level: ProxyLevel = 'consumer'): ProxyDraft {
  if (!p || typeof p !== 'object' || !p.mode) return emptyProxyDraft();
  // A cluster proxy is referenced, custom, or unset (direct).
  const mode = (level === 'cluster' && p.mode === 'none' ? '' : p.mode) as ProxyMode;
  return {
    mode,
    url: p.url || '',
    username: p.username || '',
    password: '',
    password_set: Boolean(p.password_set),
    clear_password: false,
    no_proxy: Array.isArray(p.no_proxy) ? p.no_proxy.join(', ') : '',
  };
}

function splitList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The proxy object of a draft ({mode: ''} inherits). */
export function proxyPayloadValue(draft: ProxyDraft): Record<string, any> {
  const noProxy = splitList(draft.no_proxy);
  if (!draft.mode) return { mode: '' };
  if (draft.mode === 'custom') {
    return {
      mode: 'custom',
      url: draft.url.trim(),
      ...(draft.username.trim() ? { username: draft.username.trim() } : {}),
      ...(noProxy.length > 0 ? { no_proxy: noProxy } : {}),
    };
  }
  if (draft.mode === 'system') {
    return { mode: 'system', ...(noProxy.length > 0 ? { no_proxy: noProxy } : {}) };
  }
  return { mode: draft.mode };
}

/** The password field of a draft: undefined keeps the stored password. */
export function proxyPayloadPassword(draft: ProxyDraft): string | undefined {
  if (draft.mode !== 'custom') return undefined;
  if (draft.password) return draft.password;
  if (draft.clear_password) return '';
  return undefined;
}

/** {field: value, field_password?: password} for an API payload. */
export function buildProxyPayload(draft: ProxyDraft, field: string): Record<string, any> {
  const out: Record<string, any> = { [field]: proxyPayloadValue(draft) };
  const pw = proxyPayloadPassword(draft);
  if (pw !== undefined) out[`${field}_password`] = pw;
  return out;
}

export function isProxyDraftEqual(a: ProxyDraft, b: ProxyDraft): boolean {
  return (
    a.mode === b.mode &&
    a.url.trim() === b.url.trim() &&
    a.username.trim() === b.username.trim() &&
    a.password === b.password &&
    Boolean(a.clear_password) === Boolean(b.clear_password) &&
    a.no_proxy.trim() === b.no_proxy.trim()
  );
}

export function proxySourceLabel(source: string, tr: Tr, clusterName?: string): string {
  switch (source) {
    case 'self':
      return tr('本项设置', 'this setting');
    case 'host':
      return tr('主机默认出站代理', 'host default outbound proxy');
    case 'cluster':
      return clusterName ? tr(`集群代理（${clusterName}）`, `cluster proxy (${clusterName})`) : tr('集群代理', 'cluster proxy');
    default:
      return tr('未设置代理', 'nothing set');
  }
}

/** "http://x:3128 (from cluster proxy)" or "Direct (nothing set)". */
export function effectiveProxyText(e: EffectiveProxy | null | undefined, tr: Tr, clusterName?: string): string {
  if (!e) return '-';
  if (e.source === 'default' && !e.error) return tr('直连（各级均未设置代理）', 'Direct (no proxy set at any level)');
  const from = proxySourceLabel(e.source, tr, clusterName);
  if (e.error) return tr(`不可用：${e.error}（来自${from}）`, `Unavailable: ${e.error} (from ${from})`);
  let value: string;
  if (e.mode === 'system') value = tr(`控制面代理 ${e.url || ''}`, `Control-plane proxy ${e.url || ''}`).trim();
  else if (e.mode === 'custom') value = e.url || tr('自定义代理', 'Custom proxy');
  else value = tr('直连', 'Direct');
  return tr(`${value}（来自${from}）`, `${value} (from ${from})`);
}

/** Warning about referencing the control-plane proxy from managed hosts. */
export function controlPlaneProxyWarning(cp: ControlPlaneProxy | null | undefined, tr: Tr): { level: 'error' | 'info'; text: string } {
  if (!cp?.configured) {
    return { level: 'error', text: tr('控制面尚未配置代理，请先在系统设置中配置。', 'The control-plane proxy is not configured; set it in System Settings first.') };
  }
  if (cp.type === 'socks5') {
    return {
      level: 'error',
      text: tr('控制面代理是 SOCKS5，被控主机的 apt/dnf、Docker 与 Nomad 只能使用 HTTP(S) 代理。', 'The control-plane proxy is SOCKS5; managed hosts can only use HTTP(S) proxies.'),
    };
  }
  return {
    level: 'info',
    text: tr(
      `将使用控制面代理 ${cp.address || ''}。该地址需要能从被控主机访问到，跨子网主机请先测试。`,
      `Uses the control-plane proxy ${cp.address || ''}. The address must be reachable from the managed host; test cross-subnet hosts first.`,
    ),
  };
}
