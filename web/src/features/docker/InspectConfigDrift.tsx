import { AlertTriangle, CheckCircle2, ChevronDown, Layers } from 'lucide-react';
import { Badge } from '../../components/ui';
import { useI18n } from '../../lib/i18n';
import { type InspectResult } from './inspect';
import type { HostInspectState } from './useHostInspect';

/** Actual versus expected daemon configuration. */
export function InspectConfigDrift({ inspect, data }: { inspect: HostInspectState; data: InspectResult }) {
  const { tr } = useI18n();
  const { configInSync, normalizeText } = inspect;
  const inspectData = data;
  return (
    <details className="group rounded-xl border border-slate-200 p-4 dark:border-slate-700 space-y-3">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 [&::-webkit-details-marker]:hidden">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
          <Layers className="h-4 w-4 text-indigo-500" />
          <span>{tr('配置一致性对比', 'Daemon Configuration Diff')}</span>
          {inspectData.config_path && (
            <span className="font-mono text-[11px] font-normal text-slate-500">{inspectData.config_path}</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {configInSync ? (
            <Badge tone="green">
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className="h-3 w-3" />
                {tr('与期望配置一致', 'In Sync')}
              </span>
            </Badge>
          ) : (
            <Badge tone="amber">
              <span className="inline-flex items-center gap-1">
                <AlertTriangle className="h-3 w-3" />
                {normalizeText(inspectData.actual_config) === ''
                  ? tr('宿主机暂无托管配置文件', 'No Config File on Host')
                  : tr('存在配置差异（可重新应用同步）', 'Config Drift Detected')}
              </span>
            </Badge>
          )}
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180" aria-hidden="true" />
        </div>
      </summary>
      <div className="grid gap-3 lg:grid-cols-2 text-xs">
        <div>
          <div className="mb-1.5 font-medium text-slate-600 dark:text-slate-300">
            {tr('宿主机当前实际配置（敏感密码已脱敏）', 'Actual Host Config (credentials redacted)')}
          </div>
          <pre className="max-h-60 overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] text-slate-200 dark:border-slate-800">
            {inspectData.actual_config || tr('# 宿主机当前未生成该配置文件', '# Config file not present on host')}
          </pre>
        </div>
        <div>
          <div className="mb-1.5 font-medium text-slate-600 dark:text-slate-300">
            {tr('控制面期望配置（集群模板 + 主机覆盖）', 'Expected Control Plane Config (Cluster + Host)')}
          </div>
          <pre className="max-h-60 overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] text-emerald-200 dark:border-slate-800">
            {inspectData.expected_config || tr('# 无需写入托管配置文件', '# No managed config file required')}
          </pre>
        </div>
      </div>
    </details>
  );
}
