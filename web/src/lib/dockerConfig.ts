export type PullProxyMode = '' | 'none' | 'system' | 'custom';

export const RESERVED_DAEMON_JSON_KEYS = [
  'live-restore',
  'log-driver',
  'log-opts',
  'registry-mirrors',
  'data-root',
  'proxies',
] as const;

export const DOCKER_IPV6_SNIPPET: Record<string, unknown> = {
  ipv6: true,
  'fixed-cidr-v6': 'fd00::/80',
  ip6tables: true,
};

export const DOCKER_INSECURE_REGISTRIES_SNIPPET: Record<string, unknown> = {
  'insecure-registries': ['10.0.0.1:5000'],
};

export interface DockerConfigDraft {
  registry_mirrors: string;
  data_root: string;
  log_max_size: string;
  log_max_file: string;
  pull_proxy_mode: PullProxyMode;
  pull_proxy_url: string;
  pull_proxy_username: string;
  pull_proxy_password: string;
  pull_proxy_password_set: boolean;
  pull_proxy_no_proxy: string;
  extra_daemon_json: string;
  // 仅单台主机：不使用集群模板的镜像加速源。
  clear_registry_mirrors: boolean;
}

export interface ExtraDaemonJSONError {
  code: 'invalid_json' | 'not_object' | 'empty_key' | 'null_value' | 'reserved_key';
  key?: string;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function sortObjectKeys(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(obj).sort()) {
    out[k] = obj[k];
  }
  return out;
}

function splitCSV(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// allowNull 用于单台主机：值为 null 表示移除从集群模板继承的同名字段。
export function parseExtraDaemonJSON(
  raw: string,
  opts?: { allowNull?: boolean },
): { ok: true; value: Record<string, unknown> } | { ok: false; error: ExtraDaemonJSONError } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: { code: 'invalid_json' } };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: { code: 'not_object' } };
  }
  const reserved = new Set<string>(RESERVED_DAEMON_JSON_KEYS);
  for (const [k, v] of Object.entries(parsed)) {
    if (!k.trim() || k !== k.trim()) {
      return { ok: false, error: { code: 'empty_key', key: k } };
    }
    if (reserved.has(k)) {
      return { ok: false, error: { code: 'reserved_key', key: k } };
    }
    if (v === null && !opts?.allowNull) {
      return { ok: false, error: { code: 'null_value', key: k } };
    }
  }
  return { ok: true, value: parsed };
}

export function formatExtraDaemonJSONError(
  error: ExtraDaemonJSONError,
  tr: (zh: string, en: string) => string,
): string {
  switch (error.code) {
    case 'invalid_json':
      return tr('自定义 daemon.json 语法不合法，请修正 JSON 格式。', 'Invalid JSON syntax in custom daemon.json.');
    case 'not_object':
      return tr('自定义 daemon.json 顶层必须是 JSON 对象（{...}）。', 'Top-level custom daemon.json must be a JSON object ({...}).');
    case 'empty_key':
      return tr('自定义 daemon.json 存在空键名或首尾空白键名。', 'Custom daemon.json contains an empty or whitespace-padded key.');
    case 'null_value':
      return tr(`字段 "${error.key || ''}" 的值不能为 null（只有单台主机可以用 null 移除继承自集群模板的字段）。`, `Field "${error.key || ''}" cannot be null (only a host can use null to remove an inherited field).`);
    case 'reserved_key':
      return tr(
        `字段 "${error.key || ''}" 由上方表单或平台统一托管，请勿在自定义 JSON 中重复设置。`,
        `Field "${error.key || ''}" is managed by the form or control plane; configure it in the form above instead.`,
      );
  }
}

export function mergeExtraDaemonJSONSnippet(
  raw: string,
  snippet: Record<string, unknown>,
): { ok: true; text: string } | { ok: false; error: ExtraDaemonJSONError } {
  const parsed = parseExtraDaemonJSON(raw);
  if (!parsed.ok) return parsed;
  const next: Record<string, unknown> = { ...parsed.value };
  for (const [k, v] of Object.entries(snippet)) {
    if (!(k in next)) {
      next[k] = v;
    }
  }
  return { ok: true, text: JSON.stringify(sortObjectKeys(next), null, 2) };
}

export function emptyDockerConfigDraft(): DockerConfigDraft {
  return {
    registry_mirrors: '',
    data_root: '',
    log_max_size: '',
    log_max_file: '',
    pull_proxy_mode: '',
    pull_proxy_url: '',
    pull_proxy_username: '',
    pull_proxy_password: '',
    pull_proxy_password_set: false,
    pull_proxy_no_proxy: '',
    extra_daemon_json: '',
    clear_registry_mirrors: false,
  };
}

export function dockerConfigDraftFrom(cfg: any, passwordSet = false): DockerConfigDraft {
  const c = cfg || {};
  const pp = c.pull_proxy || null;
  const extra = isPlainObject(c.extra_daemon_json) && Object.keys(c.extra_daemon_json).length > 0
    ? JSON.stringify(sortObjectKeys(c.extra_daemon_json), null, 2)
    : '';
  return {
    registry_mirrors: Array.isArray(c.registry_mirrors) ? c.registry_mirrors.join(', ') : '',
    data_root: c.data_root || '',
    log_max_size: c.log_max_size || '',
    log_max_file: c.log_max_file ? String(c.log_max_file) : '',
    pull_proxy_mode: (pp?.mode as PullProxyMode) || '',
    pull_proxy_url: pp?.url || '',
    pull_proxy_username: pp?.username || '',
    pull_proxy_password: '',
    pull_proxy_password_set: Boolean(passwordSet || pp?.password_set),
    pull_proxy_no_proxy: Array.isArray(pp?.no_proxy) ? pp.no_proxy.join(', ') : '',
    extra_daemon_json: extra,
    clear_registry_mirrors: Boolean(c.clear_registry_mirrors),
  };
}

export function buildDockerConfigPayload(
  draft: DockerConfigDraft,
  opts?: { includeDataRoot?: boolean; externalOnly?: boolean; clearPassword?: boolean; host?: boolean },
) {
  const noProxy = splitCSV(draft.pull_proxy_no_proxy);
  let pull_proxy: any = null;
  if (draft.pull_proxy_mode === 'none' || draft.pull_proxy_mode === 'system') {
    pull_proxy = {
      mode: draft.pull_proxy_mode,
      ...(noProxy.length > 0 ? { no_proxy: noProxy } : {}),
    };
  } else if (draft.pull_proxy_mode === 'custom') {
    pull_proxy = {
      mode: 'custom',
      url: draft.pull_proxy_url.trim(),
      ...(draft.pull_proxy_username.trim() ? { username: draft.pull_proxy_username.trim() } : {}),
      ...(noProxy.length > 0 ? { no_proxy: noProxy } : {}),
    };
  }

  const payload: Record<string, any> = {
    pull_proxy,
  };
  if (draft.pull_proxy_mode === 'custom') {
    if (draft.pull_proxy_password) {
      payload.pull_proxy_password = draft.pull_proxy_password;
    } else if (opts?.clearPassword) {
      payload.pull_proxy_password = '';
    }
  }
  if (!opts?.externalOnly) {
    const mirrors = splitCSV(draft.registry_mirrors);
    if (opts?.host && draft.clear_registry_mirrors) payload.clear_registry_mirrors = true;
    else if (mirrors.length > 0) payload.registry_mirrors = mirrors;
    if (opts?.includeDataRoot && draft.data_root.trim()) {
      payload.data_root = draft.data_root.trim();
    }
    if (draft.log_max_size.trim()) {
      payload.log_max_size = draft.log_max_size.trim();
    }
    const maxFile = Number(draft.log_max_file.trim());
    if (draft.log_max_file.trim() && Number.isFinite(maxFile) && maxFile > 0) {
      payload.log_max_file = Math.floor(maxFile);
    }
    const extraParsed = parseExtraDaemonJSON(draft.extra_daemon_json, { allowNull: opts?.host });
    if (!extraParsed.ok) {
      throw new Error(formatExtraDaemonJSONError(extraParsed.error, (_zh, en) => en));
    }
    if (Object.keys(extraParsed.value).length > 0) {
      payload.extra_daemon_json = extraParsed.value;
    }
  }
  return payload;
}

function maskCustomProxyPreview(url: string, username: string, hasPassword: boolean): string {
  const trimmed = url.trim();
  if (!trimmed) return '<custom-proxy>';
  try {
    const u = new URL(trimmed);
    if (username) {
      u.username = username;
      u.password = hasPassword ? '***' : '';
    } else if (hasPassword) {
      u.username = '***';
      u.password = '***';
    }
    return u.toString().replace(/\/+$/, '');
  } catch {
    return trimmed;
  }
}

export function buildDaemonJSONPreview(
  draft: DockerConfigDraft,
  opts?: {
    clusterDefaults?: any;
    effectiveDataRoot?: string;
    includeDataRoot?: boolean;
    systemPullProxyEnabled?: boolean;
    hostOutboundProxy?: any;
  },
): { json: string; parseError: ExtraDaemonJSONError | null } {
  const defaults = opts?.clusterDefaults || {};
  const merged: Record<string, unknown> = {};

  if (isPlainObject(defaults.extra_daemon_json)) {
    for (const [k, v] of Object.entries(defaults.extra_daemon_json)) {
      if (!RESERVED_DAEMON_JSON_KEYS.includes(k as any) && v !== null) {
        merged[k] = v;
      }
    }
  }

  const parsedExtra = parseExtraDaemonJSON(draft.extra_daemon_json, { allowNull: Boolean(opts?.clusterDefaults) });
  if (parsedExtra.ok) {
    for (const [k, v] of Object.entries(parsedExtra.value)) {
      if (v === null) delete merged[k];
      else merged[k] = v;
    }
  }

  const maxSize = draft.log_max_size.trim() || defaults.log_max_size || '50m';
  const draftMaxFile = Number(draft.log_max_file.trim());
  const effMaxFile = draft.log_max_file.trim() && Number.isFinite(draftMaxFile) && draftMaxFile > 0
    ? Math.floor(draftMaxFile)
    : Number(defaults.log_max_file) > 0
      ? Math.floor(Number(defaults.log_max_file))
      : 3;

  merged['live-restore'] = true;
  merged['log-driver'] = 'json-file';
  merged['log-opts'] = {
    'max-size': maxSize,
    'max-file': String(effMaxFile),
  };

  const draftMirrors = splitCSV(draft.registry_mirrors);
  const mirrors = draft.clear_registry_mirrors
    ? []
    : draftMirrors.length > 0
    ? draftMirrors
    : Array.isArray(defaults.registry_mirrors) && defaults.registry_mirrors.length > 0
      ? defaults.registry_mirrors
      : [];
  if (mirrors.length > 0) {
    merged['registry-mirrors'] = mirrors;
  }

  const dataRoot = opts?.includeDataRoot
    ? draft.data_root.trim() || defaults.data_root || ''
    : draft.data_root.trim() || opts?.effectiveDataRoot || defaults.data_root || '';
  if (dataRoot) {
    merged['data-root'] = dataRoot;
  }

  const hostOutbound = opts?.hostOutboundProxy || null;
  // Host-level settings win over the cluster: the host's own pull proxy, the
  // host default outbound proxy, then the cluster Docker defaults.
  const effectiveProxyMode = draft.pull_proxy_mode || hostOutbound?.mode || defaults.pull_proxy?.mode || '';
  const noProxyEntries = new Set<string>(['localhost', '127.0.0.1', '::1']);
  const extraNoProxy = draft.pull_proxy_mode
    ? splitCSV(draft.pull_proxy_no_proxy)
    : hostOutbound?.mode
      ? Array.isArray(hostOutbound?.no_proxy)
        ? hostOutbound.no_proxy
        : []
      : Array.isArray(defaults.pull_proxy?.no_proxy)
        ? defaults.pull_proxy.no_proxy
        : [];
  for (const item of extraNoProxy) noProxyEntries.add(item);

  let proxyPreview = '';
  if (effectiveProxyMode === 'custom') {
    if (draft.pull_proxy_mode === 'custom') {
      proxyPreview = maskCustomProxyPreview(
        draft.pull_proxy_url,
        draft.pull_proxy_username.trim(),
        Boolean(draft.pull_proxy_password || draft.pull_proxy_password_set),
      );
    } else if (hostOutbound?.mode) {
      if (hostOutbound.mode === 'custom' && hostOutbound.url) {
        proxyPreview = maskCustomProxyPreview(hostOutbound.url, hostOutbound.username || '', Boolean(hostOutbound.password_set));
      }
    } else if (defaults.pull_proxy?.mode === 'custom' && defaults.pull_proxy?.url) {
      proxyPreview = maskCustomProxyPreview(
        defaults.pull_proxy.url,
        defaults.pull_proxy.username || '',
        Boolean(defaults.pull_proxy.password_set),
      );
    }
  } else if (effectiveProxyMode === 'system' || (effectiveProxyMode !== 'none' && opts?.systemPullProxyEnabled)) {
    proxyPreview = '<system-proxy>';
  }

  if (proxyPreview) {
    merged.proxies = {
      'http-proxy': proxyPreview,
      'https-proxy': proxyPreview,
      'no-proxy': Array.from(noProxyEntries).sort().join(','),
    };
  }

  return {
    json: JSON.stringify(sortObjectKeys(merged), null, 2),
    parseError: parsedExtra.ok ? null : parsedExtra.error,
  };
}
