import { useI18n } from '../../lib/i18n';
import { Input } from '../../components/UI';
import { TelemetryDraft } from './clientConfig';

export function TelemetryFields({
  value,
  onChange,
}: {
  value: TelemetryDraft;
  onChange: (next: TelemetryDraft) => void;
}) {
  const { tr } = useI18n();
  return (
    <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 text-xs">
      <div className="font-semibold text-slate-800 dark:text-slate-100">
        {tr('运行指标采集 (40-telemetry.hcl)', 'Telemetry (40-telemetry.hcl)')}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={value.prometheus_metrics}
            onChange={(e) => onChange({ ...value, prometheus_metrics: e.target.checked })}
          />
          <span>{tr('暴露 Prometheus 指标 (prometheus_metrics)', 'Expose Prometheus Metrics')}</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={value.publish_allocation_metrics}
            onChange={(e) => onChange({ ...value, publish_allocation_metrics: e.target.checked })}
          />
          <span>{tr('上报 Allocation 指标 (publish_allocation_metrics)', 'Publish Allocation Metrics')}</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={value.publish_node_metrics}
            onChange={(e) => onChange({ ...value, publish_node_metrics: e.target.checked })}
          />
          <span>{tr('上报 Node 指标 (publish_node_metrics)', 'Publish Node Metrics')}</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={value.disable_hostname}
            onChange={(e) => onChange({ ...value, disable_hostname: e.target.checked })}
          />
          <span>{tr('指标名省略主机名前缀 (disable_hostname)', 'Omit Hostname Prefix (disable_hostname)')}</span>
        </label>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Input
          label={tr('指标采集周期 (collection_interval)', 'Collection Interval')}
          placeholder={tr('默认：10s', 'Default: 10s')}
          hint={tr('Go 时长格式，例如 1s、10s、1m', 'Go duration, e.g. 1s, 10s, 1m')}
          value={value.collection_interval}
          onChange={(e) => onChange({ ...value, collection_interval: e.target.value })}
        />
      </div>
    </div>
  );
}
