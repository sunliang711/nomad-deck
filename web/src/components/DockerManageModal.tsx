import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Copy, Sparkles } from 'lucide-react';
import { apiGet, apiPost, apiPut } from '../lib/api';
import { copyText } from '../lib/clipboard';
import {
  buildDaemonJSONPreview,
  buildDockerConfigPayload,
  DOCKER_INSECURE_REGISTRIES_SNIPPET,
  DOCKER_IPV6_SNIPPET,
  dockerConfigDraftFrom,
  emptyDockerConfigDraft,
  formatExtraDaemonJSONError,
  mergeExtraDaemonJSONSnippet,
  parseExtraDaemonJSON,
  type DockerConfigDraft,
  type PullProxyMode,
} from '../lib/dockerConfig';
import { dockerHostPath } from '../lib/dockerNavigation';
import { infraHostPath } from '../lib/infraNavigation';
import { useI18n } from '../lib/i18n';
import { getLocale, trText, type Locale } from '../lib/locale';
import { useOpsDrawer } from '../lib/opsDrawer';
import { controlPlaneProxyWarning, effectiveProxyText, type ControlPlaneProxy, type EffectiveProxy } from '../lib/proxyChain';
import { CodeEditor } from './CodeEditor';
import { useToast } from './Toast';
import { Badge, Button, ErrorAlert, Input, SecretInput, Select, StatusBadge, TermLabel } from './UI';

export {
  buildDockerConfigPayload,
  dockerConfigDraftFrom,
  emptyDockerConfigDraft,
  type DockerConfigDraft,
  type PullProxyMode,
};

export interface DockerManageTarget {
  id: string;
  name: string;
}

export interface DockerProxyTestResult {
  ok: boolean;
  registry: string;
  status_code: number;
  duration_ms: number;
  error?: string;
}

export function DockerPullProxyFields({
  value,
  onChange,
  disabled = false,
  inheritLabel,
  pullProxyEffective,
  pullProxyInherited,
  controlPlane,
  onRevealPullProxyPassword,
}: {
  value: DockerConfigDraft;
  onChange: (next: DockerConfigDraft) => void;
  disabled?: boolean;
  inheritLabel?: string;
  pullProxyEffective?: EffectiveProxy | null;
  pullProxyInherited?: EffectiveProxy | null;
  controlPlane?: ControlPlaneProxy | null;
  /** Fetches the stored pull proxy password so the eye button can show it. */
  onRevealPullProxyPassword?: () => Promise<string>;
}) {
  const { tr } = useI18n();
  return (
    <div className="space-y-3 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3 dark:border-slate-700/80 dark:bg-slate-950/40">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-medium text-slate-800 dark:text-slate-100">
          <TermLabel
            term={tr('镜像拉取代理 (Pull Proxy)', 'Image Pull Proxy')}
            tip={tr(
              '未单独设置时跟随主机默认出站代理，主机也未设置时跟随所属 Nomad 集群的集群代理。被控端与控制面不在同一子网时，控制面的局域网代理可能连不上，请先测试。',
              'Unset follows the host default outbound proxy, then the Nomad cluster proxy. A LAN control-plane proxy may be unreachable from hosts in other subnets; test first.',
            )}
          />
        </div>
      </div>
      {pullProxyEffective && (
        <div className="text-[11px] text-slate-500 dark:text-slate-400">
          {tr('当前实际使用：', 'Currently uses: ')}
          <span className={pullProxyEffective.error ? 'text-rose-600 dark:text-rose-400' : 'font-mono text-slate-700 dark:text-slate-200'}>
            {effectiveProxyText(pullProxyEffective, tr)}
          </span>
        </div>
      )}
      <Select
        label={tr('代理模式', 'Proxy Mode')}
        disabled={disabled}
        value={value.pull_proxy_mode}
        onChange={(e) => onChange({ ...value, pull_proxy_mode: e.target.value as PullProxyMode })}
      >
        <option value="">{inheritLabel || tr('跟随主机默认出站代理', 'Follow host default outbound proxy')}</option>
        <option value="system">{tr('引用控制面代理', 'Use Control-Plane Proxy')}</option>
        <option value="none">{tr('直连（不使用代理）', 'Direct (No Proxy)')}</option>
        <option value="custom">{tr('自定义 HTTP(S) 代理', 'Custom HTTP(S) Proxy')}</option>
      </Select>
      {value.pull_proxy_mode === '' && pullProxyInherited && (
        <div className="text-[11px] text-slate-500 dark:text-slate-400">
          {tr('跟随后将使用：', 'Following uses: ')}
          <span className="font-mono text-slate-700 dark:text-slate-200">{effectiveProxyText(pullProxyInherited, tr)}</span>
        </div>
      )}
      {value.pull_proxy_mode === 'system' && (() => {
        const w = controlPlaneProxyWarning(controlPlane, tr);
        return (
          <div
            className={`rounded-lg border px-3 py-2 text-[11px] ${
              w.level === 'error'
                ? 'border-rose-200 bg-rose-50/70 text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200'
                : 'border-sky-200 bg-sky-50/70 text-sky-800 dark:border-sky-500/30 dark:bg-sky-950/30 dark:text-sky-200'
            }`}
          >
            {w.text}
          </div>
        );
      })()}

      {value.pull_proxy_mode === 'custom' && (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-3">
            <Input
              label={tr('代理 URL（http:// 或 https://主机:端口）', 'Proxy URL (http(s)://host:port)')}
              placeholder={tr('例：http://10.0.0.1:3128', 'e.g. http://10.0.0.1:3128')}
              disabled={disabled}
              value={value.pull_proxy_url}
              onChange={(e) => onChange({ ...value, pull_proxy_url: e.target.value })}
            />
          </div>
          <Input
            label={tr('用户名（可选）', 'Username (optional)')}
            disabled={disabled}
            value={value.pull_proxy_username}
            onChange={(e) => onChange({ ...value, pull_proxy_username: e.target.value })}
          />
          <div className="sm:col-span-2">
            <SecretInput
              label={
                value.pull_proxy_password_set
                  ? tr('密码（已加密保存，留空保持不变）', 'Password (saved encrypted; leave blank to keep)')
                  : tr('密码（可选）', 'Password (optional)')
              }
              hasStoredValue={value.pull_proxy_password_set}
              onRevealStored={onRevealPullProxyPassword}
              disabled={disabled}
              value={value.pull_proxy_password}
              onChangeValue={(val) => onChange({ ...value, pull_proxy_password: val })}
            />
          </div>
        </div>
      )}

      {(value.pull_proxy_mode === 'system' || value.pull_proxy_mode === 'custom') && (
        <Input
          label={tr('直连例外 no_proxy（逗号分隔，自动附加回环与集群节点 IP）', 'Bypass no_proxy (comma-separated; loopback & cluster IPs auto-added)')}
          placeholder={
            value.pull_proxy_mode === 'system' && controlPlane?.no_proxy && controlPlane.no_proxy.length > 0
              ? tr(`继承：${controlPlane.no_proxy.join(', ')}`, `Inherited: ${controlPlane.no_proxy.join(', ')}`)
              : tr('例：10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, registry.internal', 'e.g. 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, registry.internal')
          }
          disabled={disabled}
          value={value.pull_proxy_no_proxy}
          onChange={(e) => onChange({ ...value, pull_proxy_no_proxy: e.target.value })}
        />
      )}
    </div>
  );
}

export function DockerDaemonConfigFields({
  value,
  onChange,
  disabled = false,
  dataRootEditable = false,
  effectiveDataRoot,
  externalOnly = false,
  inheritLabel,
  clusterDefaults,
  showPullProxy = true,
  includePullProxyInPreview,
  pullProxyEffective,
  pullProxyInherited,
  controlPlane,
  onRevealPullProxyPassword,
}: {
  value: DockerConfigDraft;
  onChange: (next: DockerConfigDraft) => void;
  disabled?: boolean;
  dataRootEditable?: boolean;
  effectiveDataRoot?: string;
  externalOnly?: boolean;
  inheritLabel?: string;
  clusterDefaults?: any;
  /** Cluster templates carry no pull proxy (the cluster proxy replaces it). */
  showPullProxy?: boolean;
  /** Whether to include the effective pull proxy in the daemon.json preview. */
  includePullProxyInPreview?: boolean;
  pullProxyEffective?: EffectiveProxy | null;
  pullProxyInherited?: EffectiveProxy | null;
  controlPlane?: ControlPlaneProxy | null;
  /** Fetches the stored pull proxy password so the eye button can show it. */
  onRevealPullProxyPassword?: () => Promise<string>;
}) {
  const { tr } = useI18n();
  const toast = useToast();
  const [snippetErr, setSnippetErr] = useState('');
  const inheritedMirrors = Array.isArray(clusterDefaults?.registry_mirrors) ? clusterDefaults.registry_mirrors.join(', ') : '';
  // 占位符说明留空时实际取哪一层的值，避免与预览、主机实际值混淆。
  const inheritPlaceholder = (clusterValue: string | undefined, systemDefault: string) =>
    clusterDefaults && clusterValue
      ? tr(`继承：${clusterValue}`, `Inherited: ${clusterValue}`)
      : tr(`默认：${systemDefault}`, `Default: ${systemDefault}`);

  const preview = useMemo(
    () =>
      buildDaemonJSONPreview(value, {
        clusterDefaults,
        effectiveDataRoot,
        includeDataRoot: dataRootEditable,
        showPullProxy,
        includePullProxy: includePullProxyInPreview,
        inheritedPullProxy: pullProxyInherited,
      }),
    [value, clusterDefaults, effectiveDataRoot, dataRootEditable, showPullProxy, includePullProxyInPreview, pullProxyInherited],
  );

  const inlineJsonError = useMemo(() => {
    if (snippetErr) return snippetErr;
    if (preview.parseError) return formatExtraDaemonJSONError(preview.parseError, tr);
    return '';
  }, [snippetErr, preview.parseError, tr]);

  const applySnippet = (snippet: Record<string, unknown>) => {
    const res = mergeExtraDaemonJSONSnippet(value.extra_daemon_json, snippet);
    if (!res.ok) {
      setSnippetErr(formatExtraDaemonJSONError(res.error, tr));
      return;
    }
    setSnippetErr('');
    onChange({ ...value, extra_daemon_json: res.text });
  };

  const formatExtraJSON = () => {
    const res = parseExtraDaemonJSON(value.extra_daemon_json);
    if (!res.ok) {
      setSnippetErr(formatExtraDaemonJSONError(res.error, tr));
      return;
    }
    setSnippetErr('');
    onChange({
      ...value,
      extra_daemon_json: Object.keys(res.value).length > 0 ? JSON.stringify(res.value, null, 2) : '',
    });
  };

  return (
    <div className="space-y-3">
      {!externalOnly && (
        <>
          <Input
            label={tr('镜像加速源 Registry Mirrors（逗号分隔）', 'Registry Mirrors (comma-separated)')}
            placeholder={
              inheritedMirrors
                ? tr(`继承：${inheritedMirrors}`, `Inherited: ${inheritedMirrors}`)
                : tr('例：https://mirror.example.com', 'e.g. https://mirror.example.com')
            }
            disabled={disabled || value.clear_registry_mirrors}
            value={value.registry_mirrors}
            onChange={(e) => onChange({ ...value, registry_mirrors: e.target.value })}
          />
          {inheritedMirrors && (
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                disabled={disabled}
                checked={value.clear_registry_mirrors}
                onChange={(e) => onChange({ ...value, clear_registry_mirrors: e.target.checked, registry_mirrors: e.target.checked ? '' : value.registry_mirrors })}
              />
              <span>{tr('本主机不使用集群模板的镜像加速源', 'Do not use the cluster registry mirrors on this host')}</span>
            </label>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <Input
              label={
                <TermLabel
                  term={tr('数据目录 (data-root)', 'Data Root (data-root)')}
                  tip={tr(
                    '仅在首次安装 Docker 时可修改，安装完成后保持只读以防已有容器和镜像层路径失效。',
                    'Editable only on initial Docker install; read-only afterward to avoid stranding existing container/image layers.',
                  )}
                />
              }
              placeholder={tr('默认：/var/lib/docker', 'Default: /var/lib/docker')}
              disabled={disabled || !dataRootEditable}
              value={dataRootEditable ? value.data_root : value.data_root || effectiveDataRoot || '/var/lib/docker'}
              onChange={(e) => onChange({ ...value, data_root: e.target.value })}
            />
            <Input
              label={tr('日志单文件上限 (max-size)', 'Log Max Size (max-size)')}
              placeholder={inheritPlaceholder(clusterDefaults?.log_max_size, '50m')}
              disabled={disabled}
              value={value.log_max_size}
              onChange={(e) => onChange({ ...value, log_max_size: e.target.value })}
            />
            <Input
              label={tr('日志保留份数 (max-file)', 'Log Max Files (max-file)')}
              placeholder={inheritPlaceholder(clusterDefaults?.log_max_file ? String(clusterDefaults.log_max_file) : '', '3')}
              type="number"
              min={1}
              max={100}
              disabled={disabled}
              value={value.log_max_file}
              onChange={(e) => onChange({ ...value, log_max_file: e.target.value })}
            />
          </div>
        </>
      )}

      {showPullProxy && (
        <DockerPullProxyFields
          value={value}
          onChange={onChange}
          disabled={disabled}
          inheritLabel={inheritLabel}
          pullProxyEffective={pullProxyEffective}
          pullProxyInherited={pullProxyInherited}
          controlPlane={controlPlane}
          onRevealPullProxyPassword={onRevealPullProxyPassword}
        />
      )}

      {!externalOnly && (
        <div className="space-y-3 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3 dark:border-slate-700/80 dark:bg-slate-950/40">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-medium text-slate-800 dark:text-slate-100">
              <TermLabel
                term={tr('自定义 daemon.json 附加配置（JSON）', 'Custom daemon.json Overrides (JSON)')}
                tip={tr(
                  '可填写 ipv6、fixed-cidr-v6、ip6tables、insecure-registries、mtu 等任意 Docker 守护进程参数；live-restore、log-driver、log-opts、registry-mirrors、data-root、proxies 由上方表单与平台托管，请勿重复填写。',
                  'Add any extra Docker daemon options (e.g. ipv6, fixed-cidr-v6, ip6tables, insecure-registries, mtu). Managed keys (live-restore, log-driver, log-opts, registry-mirrors, data-root, proxies) are controlled by the form above.',
                )}
              />
            </div>
            {!disabled && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => applySnippet(DOCKER_IPV6_SNIPPET)}>
                  <Sparkles className="h-3 w-3" />
                  <span>{tr('填入 IPv6', 'Insert IPv6')}</span>
                </Button>
                <Button size="sm" variant="ghost" onClick={() => applySnippet(DOCKER_INSECURE_REGISTRIES_SNIPPET)}>
                  <Sparkles className="h-3 w-3" />
                  <span>{tr('填入 HTTP 仓库', 'Insert Insecure Registry')}</span>
                </Button>
                <Button size="sm" variant="ghost" onClick={formatExtraJSON} disabled={!value.extra_daemon_json.trim()}>
                  <span>{tr('格式化', 'Format')}</span>
                </Button>
                {value.extra_daemon_json.trim() && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setSnippetErr('');
                      onChange({ ...value, extra_daemon_json: '' });
                    }}
                  >
                    <span>{tr('清空', 'Clear')}</span>
                  </Button>
                )}
              </div>
            )}
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span>{tr('附加 JSON 对象（留空表示不额外覆盖）', 'Extra JSON object (leave blank for none)')}</span>
                <span className="font-mono">{'{"ipv6": true, ...}'}</span>
              </div>
              <CodeEditor
                value={value.extra_daemon_json}
                onChange={(next) => {
                  if (snippetErr) setSnippetErr('');
                  onChange({ ...value, extra_daemon_json: next });
                }}
                readOnly={disabled}
                height="210px"
                label={tr('自定义 daemon.json 附加配置', 'Custom daemon.json overrides')}
              />
              {inlineJsonError && (
                <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400" role="alert">
                  {inlineJsonError}
                </p>
              )}
            </div>

            <div className="min-w-0 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span>{tr('最终 daemon.json 实时预览（凭据已脱敏）', 'Effective daemon.json Preview (redacted)')}</span>
                <div className="flex items-center gap-1.5">
                  {preview.parseError && (
                    <Badge tone="amber">{tr('草稿有误，暂未合并', 'Draft invalid')}</Badge>
                  )}
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-500/10"
                    onClick={() =>
                      void copyText(preview.json)
                        .then(() => toast.success(tr('已复制 daemon.json 预览', 'Copied daemon.json preview')))
                        .catch((ex) => toast.error(ex?.message || tr('复制失败', 'Copy failed')))
                    }
                  >
                    <Copy className="h-3 w-3" />
                    <span>{tr('复制', 'Copy')}</span>
                  </button>
                </div>
              </div>
              <pre className="h-[210px] overflow-auto rounded-lg border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] leading-5 text-emerald-200 dark:border-slate-800">
                {preview.json}
              </pre>
              <p className="text-[11px] leading-4 text-slate-500 dark:text-slate-400">
                {tr(
                  '下发时会在目标主机先执行 dockerd --validate 校验并重启 Docker；若新配置无法启动会自动回滚到上一份配置。',
                  'Validated on the host with dockerd --validate before restarting Docker; rolls back automatically if Docker fails to start.',
                )}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function dockerModeLabelOf(mode?: string, locale: Locale = getLocale()): string {
  if (mode === 'managed') return trText('托管', 'Managed', locale);
  if (mode === 'external') return trText('外部', 'External', locale);
  if (mode === 'absent') return trText('未安装', 'Not Installed', locale);
  return mode || '-';
}

export function dockerStatusLabelOf(status?: string, locale: Locale = getLocale()): string {
  if (status === 'running' || status === 'active') return trText('运行中', 'Running', locale);
  if (status === 'absent') return '';
  return status || '';
}

export function DockerManagePanel({
  node,
  section = 'config',
  onTaskSubmitted,
}: {
  node: DockerManageTarget | null;
  section?: 'config' | 'proxy';
  onTaskSubmitted?: () => Promise<void> | void;
}) {
  const { tr } = useI18n();
  const { openTask } = useOpsDrawer();
  const toast = useToast();

  const [dockerInfo, setDockerInfo] = useState<any>(null);
  const [dockerErr, setDockerErr] = useState('');
  const [dockerBusy, setDockerBusy] = useState(false);
  const [dockerVer, setDockerVer] = useState('');
  const [dockerInstallProxyEnabled, setDockerInstallProxyEnabled] = useState(false);
  const [dockerDrain, setDockerDrain] = useState(false);
  const [dockerConfirm, setDockerConfirm] = useState(false);
  const [dockerAllowInterruption, setDockerAllowInterruption] = useState(false);
  const [dockerCfg, setDockerCfg] = useState<DockerConfigDraft>(emptyDockerConfigDraft);
  const [proxyTestRes, setProxyTestRes] = useState<DockerProxyTestResult | null>(null);

  const loadDockerInfo = useCallback(
    async (isActive?: () => boolean) => {
      if (!node) return;
      setDockerInfo(null);
      setDockerErr('');
      setProxyTestRes(null);
      setDockerBusy(true);
      try {
        const [res, defaults] = await Promise.all([
          apiGet(`/api/v1/nodes/${node.id}/docker`),
          apiGet('/api/v1/settings'),
        ]);
        if (isActive && !isActive()) return;
        // 未安装时留空表示沿用有效版本（主机覆盖 → 集群模板 → 仓库最新版），不预填系统值以免误导。
        setDockerVer(
          res.docker?.mode === 'absent'
            ? res.docker?.host_config?.version || ''
            : res.docker?.host_config?.version || defaults.settings?.['defaults.docker_version'] || '',
        );
        setDockerInstallProxyEnabled(
          Boolean(defaults.settings?.['proxy.use_for_docker_install'] ?? defaults.settings?.['proxy.use_for_releases']),
        );
        // Nomad's Docker driver can end tasks when the daemon connection closes.
        setDockerDrain(Boolean(res.docker?.cluster_id));
        setDockerConfirm(false);
        setDockerAllowInterruption(false);
        setDockerInfo(res.docker);
        const hostCfg = res.docker?.host_config || {};
        setDockerCfg(dockerConfigDraftFrom(hostCfg, Boolean(hostCfg.pull_proxy_password_set)));
      } catch (ex: any) {
        if (!isActive || isActive()) {
          setDockerErr(ex?.message || tr('加载 Docker 信息失败', 'Failed to load Docker info'));
        }
      } finally {
        if (!isActive || isActive()) {
          setDockerBusy(false);
        }
      }
    },
    [node?.id, tr],
  );

  useEffect(() => {
    if (!node) return;
    let active = true;
    void loadDockerInfo(() => active);
    return () => {
      active = false;
    };
  }, [node?.id, loadDockerInfo]);

  const runDockerAction = async (action: 'install' | 'upgrade' | 'adopt') => {
    if (!node || dockerBusy) return;
    setDockerErr('');
    setDockerBusy(true);
    try {
      const res = await apiPost(`/api/v1/nodes/${node.id}/docker/${action}`, {
        version: dockerVer.trim(),
        drain: dockerDrain,
        confirm: dockerConfirm,
        allow_interruption: dockerAllowInterruption,
      });
      if (res.task?.id) {
        openTask(
          res.task.id,
          tr(
            `Docker ${action === 'install' ? '安装' : action === 'upgrade' ? '升级' : '转为托管'}：${node.name}`,
            `Docker ${action === 'install' ? 'Install' : action === 'upgrade' ? 'Upgrade' : 'Adopt'}: ${node.name}`,
          ),
        );
        await onTaskSubmitted?.();
      }
    } catch (ex: any) {
      setDockerErr(ex?.message || tr(`Docker ${action} 失败`, `Docker ${action} failed`));
    } finally {
      setDockerBusy(false);
    }
  };

  const saveDockerCfg = async () => {
    if (!node || dockerBusy) return;
    setDockerErr('');
    if (dockerInfo?.mode !== 'external') {
      const parsedExtra = parseExtraDaemonJSON(dockerCfg.extra_daemon_json, { allowNull: true });
      if (!parsedExtra.ok) {
        setDockerErr(formatExtraDaemonJSONError(parsedExtra.error, tr));
        return;
      }
    }
    setDockerBusy(true);
    try {
      const payload = buildDockerConfigPayload(dockerCfg, {
        includeDataRoot: dockerInfo?.mode === 'absent',
        externalOnly: dockerInfo?.mode === 'external',
        host: true,
      });
      const res = await apiPut(`/api/v1/nodes/${node.id}/docker/config`, payload);
      if (res?.task?.id) {
        openTask(res.task.id, tr(`更新 Docker 配置：${node.name}`, `Update Docker Config: ${node.name}`));
        await onTaskSubmitted?.();
      } else {
        toast.success(tr('已保存节点 Docker 预配置（安装时自动生效）', 'Saved node Docker pre-config (applied on install)'));
        await loadDockerInfo();
        await onTaskSubmitted?.();
      }
    } catch (ex: any) {
      setDockerErr(ex?.message || tr('保存 Docker 配置失败', 'Failed to save Docker config'));
    } finally {
      setDockerBusy(false);
    }
  };

  const testDockerProxy = async () => {
    if (!node || dockerBusy) return;
    setDockerErr('');
    setProxyTestRes(null);
    setDockerBusy(true);
    try {
      const payload = buildDockerConfigPayload(dockerCfg, {
        includeDataRoot: dockerInfo?.mode === 'absent',
        externalOnly: dockerInfo?.mode === 'external',
        host: true,
      });
      const res = await apiPost(`/api/v1/nodes/${node.id}/docker/proxy-test`, payload);
      const r = res.result as DockerProxyTestResult;
      setProxyTestRes(r);
      if (r.ok) {
        toast.success(tr(`代理测试通过（HTTP ${r.status_code}，${r.duration_ms}ms）`, `Proxy test passed (HTTP ${r.status_code}, ${r.duration_ms}ms)`));
      } else {
        toast.error(r.error || tr(`代理测试失败（HTTP ${r.status_code}）`, `Proxy test failed (HTTP ${r.status_code})`));
      }
    } catch (ex: any) {
      setDockerErr(ex?.message || tr('代理测试失败', 'Proxy test failed'));
    } finally {
      setDockerBusy(false);
    }
  };

  if (!node) return null;

  return (
    <div className="space-y-4">
      <ErrorAlert message={dockerErr} onClose={() => setDockerErr('')} />
      {!dockerInfo && (
        <div className="flex flex-col items-center gap-3 py-8 text-center text-sm text-slate-500">
          <p role="status">
            {dockerBusy ? tr('正在读取 Docker 状态…', 'Loading Docker status...') : tr('无法读取 Docker 信息，请重试。', 'Unable to load Docker info; please retry.')}
          </p>
          {!dockerBusy && (
            <Button size="sm" onClick={() => void loadDockerInfo()}>
              {tr('重新读取', 'Retry')}
            </Button>
          )}
        </div>
      )}
      {dockerInfo && (
        <div className="space-y-4 text-xs">
          <div className="grid gap-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-950 sm:grid-cols-3">
            <div>
              {tr('管理方式：', 'Mode: ')}
              <span className="font-semibold">
                {{
                  absent: tr('未安装', 'Not Installed'),
                  managed: tr('平台托管', 'Managed'),
                  external: tr('外部安装', 'External'),
                }[dockerInfo.mode as string] || dockerInfo.mode}
              </span>
            </div>
            <div>
              {tr('版本：', 'Version: ')}<span className="font-mono">{dockerInfo.version || '-'}</span>
            </div>
            <div>
              {tr('状态：', 'Status: ')}{dockerInfo.mode === 'absent' ? <Badge tone="neutral">{tr('未安装', 'Not Installed')}</Badge> : <StatusBadge value={dockerInfo.status} />}
            </div>
            {dockerInfo.config_state && (
              <div className="sm:col-span-3 flex flex-wrap items-center gap-2">
                {dockerInfo.config_state === 'synced' && <Badge tone="green">{tr('守护进程配置已同步', 'Daemon config in sync')}</Badge>}
                {dockerInfo.config_state === 'pending' && (
                  <>
                    <Badge tone="amber">{tr('有未下发的配置变更', 'Config changes not applied')}</Badge>
                    <span className="text-amber-700 dark:text-amber-300">
                      {section === 'proxy'
                        ? tr('集群模板、系统代理或集群成员变化后，主机上的配置还是旧的；点击下方「应用镜像拉取代理」下发。', 'The cluster template, system proxy or cluster members changed since the last apply; click Apply Pull Proxy below.')
                        : tr('集群模板、系统代理或集群成员变化后，主机上的 daemon.json 还是旧的；点击下方「应用守护进程配置」下发。', 'The cluster template, system proxy or cluster members changed since the last apply; click Apply Daemon Config below.')}
                    </span>
                  </>
                )}
                {dockerInfo.config_state === 'unknown' && (
                  <Badge tone="neutral">{tr('未记录下发状态（下发一次后开始跟踪）', 'Apply state unknown (tracked after the next apply)')}</Badge>
                )}
              </div>
            )}
            {dockerInfo.repository && (
              <div className="sm:col-span-3 text-slate-500 dark:text-slate-400">
                {tr('软件源：', 'Repository: ')}<span className="font-mono">{dockerInfo.repository}</span>
              </div>
            )}
            {dockerInfo.unsupported_reason && (
              <div className="sm:col-span-3 text-amber-700 dark:text-amber-300">
                {dockerInfo.unsupported_reason}
              </div>
            )}
          </div>

          {section === 'config' && (
            <>
              <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                <div className="text-sm font-semibold">{dockerInfo.mode === 'absent' ? tr('1. 安装容器运行环境', '1. Install Container Runtime') : tr('版本与维护', 'Version & Maintenance')}</div>
                <p className="text-xs leading-5 text-slate-500">
                  {tr(
                    'Docker 用于支撑 Nomad Client 运行容器任务。安装包由控制面下载、验签并分发到当前主机。',
                    'Docker powers Nomad Client container workloads. Packages are downloaded, verified, and distributed from the control plane.',
                  )}
                </p>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="w-48">
                    <Input
                      label={dockerInfo.mode === 'absent' ? tr('安装版本（可选）', 'Version (optional)') : tr('目标版本', 'Target Version')}
                      placeholder={
                        dockerInfo.mode === 'absent'
                          ? dockerInfo.cluster_defaults?.version
                            ? tr(`继承：${dockerInfo.cluster_defaults.version}`, `Inherited: ${dockerInfo.cluster_defaults.version}`)
                            : tr('默认：最新版', 'Default: latest')
                          : tr('请输入完整版本号', 'Enter full version')
                      }
                      value={dockerVer}
                      onChange={(e) => setDockerVer(e.target.value)}
                    />
                  </div>
                  {dockerInfo.mode === 'absent' && (
                    <Button variant="primary" loading={dockerBusy} onClick={() => void runDockerAction('install')}>
                      {tr('安装 Docker', 'Install Docker')}
                    </Button>
                  )}
                  {dockerInfo.mode === 'managed' && (
                    <Button loading={dockerBusy} disabled={!dockerVer.trim()} onClick={() => void runDockerAction('upgrade')}>
                      {tr('升级 Docker', 'Upgrade Docker')}
                    </Button>
                  )}
                  {dockerInfo.mode === 'external' && (
                    <Button loading={dockerBusy} onClick={() => void runDockerAction('adopt')}>
                      {tr('转为托管', 'Adopt as Managed')}
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-slate-500 dark:text-slate-400">
                  <span>{tr('安装/升级下载：', 'Install/Upgrade download: ')}{dockerInstallProxyEnabled ? tr('通过系统代理', 'Via System Proxy') : tr('直连', 'Direct')}</span>
                  <Link to="/settings?tab=proxy" className="text-indigo-600 hover:underline dark:text-indigo-400">
                    {tr('前往下载代理设置', 'Proxy Settings')}
                  </Link>
                </div>
              </div>

              {dockerInfo.mode !== 'absent' && (
                <details className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <summary className="cursor-pointer font-medium">{tr('升级策略与中断确认', 'Upgrade Policy & Interruption Confirmations')}</summary>
                  <div className="mt-3 space-y-3">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={dockerDrain} onChange={(e) => setDockerDrain(e.target.checked)} />
                      <span>{tr('升级前疏散 Nomad 工作负载', 'Drain Nomad workloads before upgrade')}</span>
                    </label>
                    <p className="text-slate-500">
                      {tr(
                        'Nomad 客户端默认疏散，需有可调度的替代节点；关闭疏散时，Docker 驱动重连可能中断 Task。',
                        'Nomad Clients drain by default and require alternative schedulable nodes; disabling drain may interrupt tasks when Docker reconnects.',
                      )}
                    </p>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={dockerConfirm} onChange={(e) => setDockerConfirm(e.target.checked)} />
                      <span>{tr('确认跨主版本升级', 'Confirm major version upgrade')}</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={dockerAllowInterruption}
                        onChange={(e) => setDockerAllowInterruption(e.target.checked)}
                      />
                      <span>{tr('允许无法疏散节点的容器中断', 'Allow container interruption if node cannot be drained')}</span>
                    </label>
                  </div>
                </details>
              )}

              <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-semibold">
                    {dockerInfo.mode === 'absent'
                      ? tr('2. 守护进程预配置（可选）', '2. Pre-Install Daemon Config (Optional)')
                      : tr('守护进程配置', 'Daemon Configuration')}
                  </div>
                  <Link to={dockerHostPath(node.id, 'proxy')} className="text-indigo-600 hover:underline dark:text-indigo-400">
                    {tr('配置镜像拉取代理 →', 'Image Pull Proxy →')}
                  </Link>
                </div>
                {dockerInfo.mode === 'external' ? (
                  <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
                    {tr(
                      '当前主机为外部 Docker，平台仅在「镜像拉取代理」页签托管拉取代理（systemd drop-in）；如需托管完整 daemon.json，请先点击上方「转为托管」。',
                      'This host uses external Docker; only pull proxy (systemd drop-in) is managed under the Pull Proxy tab. Click "Adopt as Managed" above to manage full daemon.json.',
                    )}
                  </p>
                ) : (
                  <>
                    <DockerDaemonConfigFields
                      value={dockerCfg}
                      onChange={setDockerCfg}
                      disabled={dockerBusy}
                      dataRootEditable={dockerInfo.mode === 'absent'}
                      effectiveDataRoot={dockerInfo.effective?.data_root}
                      clusterDefaults={dockerInfo.cluster_defaults}
                      showPullProxy={false}
                      includePullProxyInPreview
                      pullProxyEffective={dockerInfo.pull_proxy_effective}
                      pullProxyInherited={dockerInfo.pull_proxy_inherited}
                      controlPlane={dockerInfo.control_plane_proxy}
                    />
                    {dockerInfo.mode !== 'absent' && dockerInfo.cluster_id && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {tr(
                          '应用会重启本机 Docker，Nomad 会原地重启该主机上的容器任务；需要先疏散工作负载时，请在「集群策略与滚动升级」的节点同步状态中下发。',
                          'Applying restarts Docker here and Nomad restarts this host\'s container tasks in place; to drain first, apply from the cluster template page.',
                        )}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button variant="primary" loading={dockerBusy} onClick={() => void saveDockerCfg()}>
                        {dockerInfo.mode === 'absent' ? tr('保存预配置', 'Save Pre-Config') : tr('应用守护进程配置', 'Apply Daemon Config')}
                      </Button>
                    </div>
                  </>
                )}
              </div>
            </>
          )}

          {section === 'proxy' && (
            <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-semibold">
                  {tr('镜像拉取代理（Pull Proxy）', 'Image Pull Proxy')}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Link to={infraHostPath(node.id, 'proxy')} className="text-indigo-600 hover:underline dark:text-indigo-400">
                    {tr('主机出站代理', 'Host Outbound Proxy')}
                  </Link>
                  {dockerInfo.cluster_id && (
                    <Link
                      to={`/nomad?id=${encodeURIComponent(dockerInfo.cluster_id)}&tab=ops&sub=proxy`}
                      className="text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      {tr('集群代理', 'Cluster Proxy')}
                    </Link>
                  )}
                  <Link to="/settings?tab=proxy" className="text-indigo-600 hover:underline dark:text-indigo-400">
                    {tr('控制面代理设置', 'Control-Plane Proxy')}
                  </Link>
                </div>
              </div>
              {dockerInfo.mode === 'external' && (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
                  {tr(
                    '当前主机为外部 Docker，此处修改将通过 systemd drop-in 下发并重启 Docker 守护进程。',
                    'This host uses external Docker; changes here are applied via a systemd drop-in and restart the Docker daemon.',
                  )}
                </p>
              )}
              {dockerInfo.mode === 'absent' && (
                <p className="rounded-lg bg-slate-50 px-3 py-2 text-slate-600 dark:bg-slate-900/60 dark:text-slate-300">
                  {tr(
                    '当前主机尚未安装 Docker，此处保存的拉取代理会作为预配置在首次安装 Docker 时自动生效。',
                    'Docker is not installed on this host yet; the pull proxy saved here will be applied automatically on install.',
                  )}
                </p>
              )}
              <DockerPullProxyFields
                value={dockerCfg}
                onChange={setDockerCfg}
                disabled={dockerBusy}
                pullProxyEffective={dockerInfo.pull_proxy_effective}
                pullProxyInherited={dockerInfo.pull_proxy_inherited}
                controlPlane={dockerInfo.control_plane_proxy}
                onRevealPullProxyPassword={async () => {
                  const r = await apiPost(`/api/v1/nodes/${node.id}/proxy/reveal`, { scope: 'docker_pull' });
                  return r.password || '';
                }}
              />
              {proxyTestRes && (
                <div
                  className={`rounded-lg border px-3 py-2 ${
                    proxyTestRes.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200'
                      : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200'
                  }`}
                >
                  <div>
                    {proxyTestRes.ok ? tr('测试通过', 'Passed') : tr('测试失败', 'Failed')} · HTTP {proxyTestRes.status_code || '-'} · {proxyTestRes.duration_ms}ms ·{' '}
                    <span className="font-mono">{proxyTestRes.registry}</span>
                  </div>
                  {proxyTestRes.error && <div className="mt-1">{proxyTestRes.error}</div>}
                </div>
              )}
              {dockerInfo.mode !== 'absent' && dockerInfo.cluster_id && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {tr(
                    '应用会重启本机 Docker，Nomad 会原地重启该主机上的容器任务；需要先疏散工作负载时，请在「集群策略与滚动升级」的节点同步状态中下发。',
                    'Applying restarts Docker here and Nomad restarts this host\'s container tasks in place; to drain first, apply from the cluster template page.',
                  )}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" loading={dockerBusy} onClick={() => void saveDockerCfg()}>
                  {dockerInfo.mode === 'absent' ? tr('保存预配置', 'Save Pre-Config') : tr('应用镜像拉取代理', 'Apply Pull Proxy')}
                </Button>
                <Button disabled={dockerBusy} onClick={() => void testDockerProxy()}>
                  {tr('从节点测试代理', 'Test Proxy from Host')}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
