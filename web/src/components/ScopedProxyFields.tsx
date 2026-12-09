import type React from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Globe, Info, XCircle } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { infraHostPath } from '../features/hosts/navigation';
import {
  controlPlaneProxyWarning,
  effectiveProxyText,
  type ControlPlaneProxy,
  type EffectiveProxy,
  type ProxyDraft,
  type ProxyLevel,
  type ProxyMode,
  type ProxyTestResult,
} from '../lib/proxyChain';
import { Button, Input, SecretInput, Select, TermLabel } from './UI';

export interface ClusterProxyTestRow {
  node_id: string;
  node_name: string;
  host_override: boolean;
  result?: ProxyTestResult;
  error?: string;
}

export function ProxyTestResultLine({ result }: { result: ProxyTestResult }) {
  const { tr } = useI18n();
  const via = result.via ? tr(`经 ${result.via}`, `via ${result.via}`) : tr('直连', 'direct');
  return (
    <div
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px] ${
        result.ok
          ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200'
          : 'border-rose-200 bg-rose-50/70 text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200'
      }`}
    >
      {result.ok ? <CheckCircle2 className="h-3.5 w-3.5 mt-0.5 shrink-0" /> : <XCircle className="h-3.5 w-3.5 mt-0.5 shrink-0" />}
      <span className="break-words">
        {result.ok
          ? tr(
              `连通正常（${via}）：${result.registry} · HTTP ${result.status_code} (${result.duration_ms}ms)`,
              `Reachable (${via}): ${result.registry} · HTTP ${result.status_code} (${result.duration_ms}ms)`,
            )
          : tr(
              `测试失败（${via}，${result.registry}）：${result.error || `HTTP ${result.status_code}`}`,
              `Probe failed (${via}, ${result.registry}): ${result.error || `HTTP ${result.status_code}`}`,
            )}
      </span>
    </div>
  );
}

/**
 * Editor for one layer of the host proxy chain: a Nomad cluster proxy, a
 * host default outbound proxy, or a consumer (package manager, Docker pull,
 * Nomad Artifact). Every choice can be tested from the hosts it applies to.
 */
export function ScopedProxyFields({
  title,
  tip,
  level,
  inheritLabel,
  value,
  onChange,
  effective,
  inherited,
  clusterName,
  controlPlane,
  noProxyHint,
  disabled = false,
  resetKey,
  onTest,
  testing = false,
  testLabel,
  testTarget,
  onTestTargetChange,
  testTargetPlaceholder,
  testResult,
  testRows,
  note,
  extraHeaderLinks,
  onRevealPassword,
}: {
  title: string;
  tip: string;
  level: ProxyLevel;
  /** Label of the empty choice (follow the upper level). */
  inheritLabel?: string;
  value: ProxyDraft;
  onChange: (next: ProxyDraft) => void;
  /** What the saved settings resolve to now. */
  effective?: EffectiveProxy | null;
  /** What following the upper level resolves to. */
  inherited?: EffectiveProxy | null;
  clusterName?: string;
  controlPlane?: ControlPlaneProxy | null;
  noProxyHint?: string;
  disabled?: boolean;
  resetKey?: string | number;
  onTest?: () => void;
  testing?: boolean;
  testLabel?: string;
  testTarget?: string;
  onTestTargetChange?: (v: string) => void;
  testTargetPlaceholder?: string;
  testResult?: ProxyTestResult | null;
  testRows?: ClusterProxyTestRow[] | null;
  note?: string;
  extraHeaderLinks?: React.ReactNode;
  /** Fetches the stored password so the eye button can show it. */
  onRevealPassword?: () => Promise<string>;
}) {
  const { tr } = useI18n();
  const emptyLabel =
    level === 'cluster' ? tr('直连（不使用代理）', 'Direct (No Proxy)') : inheritLabel || tr('跟随上一级', 'Follow Upper Level');
  const cpWarning = value.mode === 'system' ? controlPlaneProxyWarning(controlPlane, tr) : null;

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
          <Globe className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
          <TermLabel term={title} tip={tip} />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {extraHeaderLinks}
          <Link to="/settings?tab=proxy" className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline">
            {tr('控制面代理设置', 'Control-Plane Proxy')}
          </Link>
        </div>
      </div>

      {effective && (
        <div className="text-[11px] text-slate-500 dark:text-slate-400">
          {tr('当前实际使用：', 'Currently uses: ')}
          <span className={effective.error ? 'text-rose-600 dark:text-rose-400' : 'font-mono text-slate-700 dark:text-slate-200'}>
            {effectiveProxyText(effective, tr, clusterName)}
          </span>
        </div>
      )}

      <Select
        label={tr('代理来源', 'Proxy Source')}
        disabled={disabled}
        value={value.mode}
        onChange={(e) => onChange({ ...value, mode: e.target.value as ProxyMode })}
      >
        <option value="">{emptyLabel}</option>
        <option value="system">{tr('引用控制面代理', 'Use Control-Plane Proxy')}</option>
        {level !== 'cluster' && <option value="none">{tr('直连（不使用代理）', 'Direct (No Proxy)')}</option>}
        <option value="custom">{tr('自定义 HTTP(S) 代理', 'Custom HTTP(S) Proxy')}</option>
      </Select>

      {value.mode === '' && level !== 'cluster' && inherited && (
        <div className="text-[11px] text-slate-500 dark:text-slate-400">
          {tr('跟随后将使用：', 'Following uses: ')}
          <span className="font-mono text-slate-700 dark:text-slate-200">{effectiveProxyText(inherited, tr, clusterName)}</span>
        </div>
      )}

      {cpWarning && (
        <div
          className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px] ${
            cpWarning.level === 'error'
              ? 'border-rose-200 bg-rose-50/70 text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200'
              : 'border-sky-200 bg-sky-50/70 text-sky-800 dark:border-sky-500/30 dark:bg-sky-950/30 dark:text-sky-200'
          }`}
        >
          {cpWarning.level === 'error' ? <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> : <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />}
          <span>{cpWarning.text}</span>
        </div>
      )}

      {value.mode === 'custom' && (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-3">
            <Input
              label={tr('代理 URL（http:// 或 https://主机:端口）', 'Proxy URL (http(s)://host:port)')}
              placeholder={tr('例：http://10.0.0.1:3128', 'e.g. http://10.0.0.1:3128')}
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
              onChange({ ...value, username: nextUser, ...(clearingUser ? { password: '', clear_password: true } : {}) });
            }}
          />
          <div className="sm:col-span-2">
            <SecretInput
              label={
                value.clear_password
                  ? tr('密码（将在保存后清空）', 'Password (will be cleared on save)')
                  : value.password_set
                    ? tr('密码（已加密保存，留空保持不变）', 'Password (saved encrypted; leave blank to keep)')
                    : tr('密码（可选）', 'Password (optional)')
              }
              hasStoredValue={value.password_set && !value.clear_password}
              onRevealStored={onRevealPassword}
              resetKey={resetKey}
              disabled={disabled}
              value={value.password}
              onChangeValue={(val) => onChange({ ...value, password: val, clear_password: val === '' && value.password_set })}
            />
          </div>
        </div>
      )}

      {(value.mode === 'system' || value.mode === 'custom') && (
        <Input
          label={noProxyHint || tr('直连例外 no_proxy（逗号分隔）', 'Bypass no_proxy (comma-separated)')}
          placeholder={
            value.mode === 'system' && controlPlane?.no_proxy && controlPlane.no_proxy.length > 0
              ? tr(`继承：${controlPlane.no_proxy.join(', ')}`, `Inherited: ${controlPlane.no_proxy.join(', ')}`)
              : tr('例：10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, registry.internal', 'e.g. 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, registry.internal')
          }
          disabled={disabled}
          value={value.no_proxy}
          onChange={(e) => onChange({ ...value, no_proxy: e.target.value })}
        />
      )}

      {onTest && (
        <div className="flex flex-wrap items-end gap-2">
          {onTestTargetChange && (
            <div className="min-w-[220px] flex-1">
              <Input
                label={tr('测试目标 URL（可选）', 'Test target URL (optional)')}
                placeholder={testTargetPlaceholder}
                disabled={disabled}
                value={testTarget || ''}
                onChange={(e) => onTestTargetChange(e.target.value)}
              />
            </div>
          )}
          <Button type="button" size="sm" loading={testing} disabled={disabled} onClick={onTest}>
            {testLabel || tr('从主机测试', 'Test from Host')}
          </Button>
        </div>
      )}

      {note && <div className="text-[11px] text-slate-500 dark:text-slate-400">{note}</div>}

      {testResult && <ProxyTestResultLine result={testResult} />}

      {testRows && testRows.length > 0 && (
        <div className="space-y-1.5">
          {testRows.map((row) => (
            <div key={row.node_id} className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-slate-700 dark:text-slate-200">
                <span>{row.node_name}</span>
                {row.host_override && (
                  <Link
                    to={infraHostPath(row.node_id, 'proxy')}
                    className="font-normal text-amber-600 hover:underline dark:text-amber-400"
                  >
                    {tr('（该主机设置了默认出站代理，不使用集群代理 →）', '(host default outbound proxy set; cluster proxy not used →)')}
                  </Link>
                )}
              </div>
              {row.result ? (
                <ProxyTestResultLine result={row.result} />
              ) : (
                <div className="rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-[11px] text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
                  {row.error || tr('测试失败', 'Test failed')}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
