import { useMemo, useState } from 'react';
import { Copy, Sparkles } from 'lucide-react';
import { CodeEditor } from '../../components/CodeEditor';
import { useToast } from '../../components/Toast';
import { Badge, Button, Input, SecretInput, Select, TermLabel } from '../../components/UI';
import { copyText } from '../../lib/clipboard';
import { useI18n } from '../../lib/i18n';
import { controlPlaneProxyWarning, effectiveProxyText, type ControlPlaneProxy, type EffectiveProxy } from '../../lib/proxyChain';
import {
  buildDaemonJSONPreview,
  DOCKER_INSECURE_REGISTRIES_SNIPPET,
  DOCKER_IPV6_SNIPPET,
  formatExtraDaemonJSONError,
  mergeExtraDaemonJSONSnippet,
  parseExtraDaemonJSON,
  type DockerConfigDraft,
  type PullProxyMode,
} from './config';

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
