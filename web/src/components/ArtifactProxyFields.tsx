import { Link } from 'react-router-dom';
import { CheckCircle2, Globe, XCircle } from 'lucide-react';
import type { ArtifactProxyDraft } from '../lib/artifactProxy';
import type { PullProxyMode } from '../lib/dockerConfig';
import { useI18n } from '../lib/i18n';
import { Button, Input, SecretInput, Select, TermLabel } from './UI';

export interface ArtifactProxyTestResult {
  ok: boolean;
  registry: string;
  status_code: number;
  duration_ms: number;
  error?: string;
}

export function ArtifactProxyFields({
  value,
  onChange,
  scope,
  disabled = false,
  resetKey,
  systemEnabled,
  clusterMode,
  hostOutboundProxy,
  onTest,
  testing = false,
  testResult,
}: {
  value: ArtifactProxyDraft;
  onChange: (next: ArtifactProxyDraft) => void;
  scope: 'cluster' | 'node';
  disabled?: boolean;
  resetKey?: string | number;
  systemEnabled?: boolean;
  clusterMode?: string;
  hostOutboundProxy?: any;
  onTest?: () => void;
  testing?: boolean;
  testResult?: ArtifactProxyTestResult | null;
}) {
  const { tr } = useI18n();

  const inheritLabel =
    scope === 'cluster'
      ? tr('沿用系统设置（按系统「Nomad 任务拉取 Artifact」开关）', 'Inherit System Setting (Follow "Nomad Task Artifact Downloads")')
      : hostOutboundProxy?.mode
        ? tr('沿用主机默认出站代理', 'Inherit Host Default Proxy')
        : tr('沿用所属集群设置', 'Inherit Cluster Setting');

  const effectiveHint = (() => {
    if (scope === 'cluster') {
      if (systemEnabled === undefined) return null;
      return (
        <span>
          {tr('系统默认 Artifact 代理：', 'System Artifact Proxy: ')}
          {systemEnabled ? tr('开启', 'Enabled') : tr('直连', 'Direct')}
        </span>
      );
    }
    const hostDesc =
      hostOutboundProxy?.mode === 'custom'
        ? tr(`主机默认代理 (${hostOutboundProxy.url || '自定义'})`, `Host Default Proxy (${hostOutboundProxy.url || 'Custom'})`)
        : hostOutboundProxy?.mode === 'system'
          ? tr('主机默认强制系统代理', 'Host Default System Proxy')
          : hostOutboundProxy?.mode === 'none'
            ? tr('主机默认强制直连', 'Host Default Direct')
            : '';
    // Host-level settings win over the cluster: host default outbound proxy,
    // then the cluster Artifact proxy, then the system switch.
    const clusterDesc =
      clusterMode === 'custom'
        ? tr('集群自定义代理', 'Cluster Custom Proxy')
        : clusterMode === 'system'
          ? tr('集群强制系统代理', 'Cluster System Proxy')
          : clusterMode === 'none'
            ? tr('集群强制直连', 'Cluster Direct')
            : systemEnabled
              ? tr('跟随系统（开启）', 'Follows System (Enabled)')
              : tr('跟随系统（直连）', 'Follows System (Direct)');
    return (
      <span>
        {tr('上级默认：', 'Inherited default: ')}
        {hostDesc || clusterDesc}
      </span>
    );
  })();

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
          <Globe className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
          <TermLabel
            term={tr('Artifact 拉取代理（Nomad Client）', 'Artifact Download Proxy (Nomad Client)')}
            tip={tr(
              '为 Nomad Client 配置 systemd HTTP(S) 代理并通过 84-artifact-proxy.hcl 放行环境变量给 artifact 下载器；自动排除回环、集群节点与关联 Vault 地址。',
              'Configures systemd HTTP(S) proxy drop-in and 84-artifact-proxy.hcl for Nomad artifact downloads, auto-bypassing loopback, cluster nodes, and linked Vault hosts.',
            )}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
          {effectiveHint}
          <Link to="/settings?tab=proxy" className="text-indigo-600 dark:text-indigo-400 hover:underline">
            {tr('系统代理设置', 'Proxy Settings')}
          </Link>
        </div>
      </div>

      <Select
        label={tr('代理模式', 'Proxy Mode')}
        disabled={disabled}
        value={value.mode}
        onChange={(e) => onChange({ ...value, mode: e.target.value as PullProxyMode })}
      >
        <option value="">{inheritLabel}</option>
        <option value="system">{tr('强制走系统下载代理', 'Use System Proxy')}</option>
        <option value="none">{tr('强制直连（不使用代理）', 'Direct (Disable Proxy)')}</option>
        <option value="custom">{tr('自定义 HTTP(S) 代理', 'Custom HTTP(S) Proxy')}</option>
      </Select>

      {value.mode === 'custom' && (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-3">
            <Input
              label={tr('代理 URL（http:// 或 https://主机:端口）', 'Proxy URL (http(s)://host:port)')}
              placeholder="http://10.0.0.1:3128"
              disabled={disabled}
              value={value.url}
              onChange={(e) => onChange({ ...value, url: e.target.value })}
            />
          </div>
          <Input
            label={tr('用户名（可选）', 'Username (optional)')}
            disabled={disabled}
            value={value.username}
            onChange={(e) => {
              const nextUser = e.target.value;
              const clearingUser = !nextUser.trim() && value.password_set;
              onChange({
                ...value,
                username: nextUser,
                ...(clearingUser ? { password: '', clear_password: true } : {}),
              });
            }}
          />
          <div className="sm:col-span-2">
            <SecretInput
              label={
                value.clear_password
                  ? tr('密码（将在保存后清空）', 'Password (will be cleared on save)')
                  : value.password_set
                    ? tr('密码（已加密保存，留空或删空可清空）', 'Password (saved encrypted; clear to remove)')
                    : tr('密码（可选）', 'Password (optional)')
              }
              hasStoredValue={value.password_set && !value.clear_password}
              resetKey={resetKey}
              disabled={disabled}
              value={value.password}
              onChangeValue={(val) =>
                onChange({
                  ...value,
                  password: val,
                  clear_password: val === '' && value.password_set,
                })
              }
            />
          </div>
        </div>
      )}

      {(value.mode === 'system' || value.mode === 'custom') && (
        <Input
          label={tr(
            '附加直连例外 no_proxy（逗号分隔，已自动包含回环、集群节点及关联 Vault）',
            'Extra no_proxy (comma-separated; loopback, cluster & Vault IPs auto-added)',
          )}
          placeholder="artifacts.internal, 10.0.0.0/8"
          disabled={disabled}
          value={value.no_proxy}
          onChange={(e) => onChange({ ...value, no_proxy: e.target.value })}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
        <span>
          {tr(
            '提示：开启后 raw_exec 任务默认也会继承该代理变量（可在 Job env 中将 HTTP_PROXY / HTTPS_PROXY 置空覆盖）。',
            'Note: raw_exec tasks also inherit these proxy env vars by default (override in Job env if needed).',
          )}
        </span>
        {onTest && (
          <Button type="button" size="sm" loading={testing} disabled={disabled} onClick={onTest}>
            {tr('测试从节点出网', 'Test from Node')}
          </Button>
        )}
      </div>

      {testResult && (
        <div
          className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px] ${
            testResult.ok
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200'
              : 'border-rose-200 bg-rose-50/70 text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200'
          }`}
        >
          {testResult.ok ? (
            <CheckCircle2 className="h-3.5 w-3.5 mt-0.5 shrink-0" />
          ) : (
            <XCircle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
          )}
          <span className="break-words">
            {testResult.ok
              ? tr(
                  `连通正常：${testResult.registry} · HTTP ${testResult.status_code} (${testResult.duration_ms}ms)`,
                  `Reachable: ${testResult.registry} · HTTP ${testResult.status_code} (${testResult.duration_ms}ms)`,
                )
              : tr(
                  `测试失败（${testResult.registry}）：${testResult.error || `HTTP ${testResult.status_code}`}`,
                  `Probe failed (${testResult.registry}): ${testResult.error || `HTTP ${testResult.status_code}`}`,
                )}
          </span>
        </div>
      )}
    </div>
  );
}
