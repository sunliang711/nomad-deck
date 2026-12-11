import { useEffect, useState } from 'react';
import { updateConsulSettings } from '../../api/consul.ts';
import { useI18n } from '../../lib/i18n';
import { useOpsDrawer } from '../../lib/opsDrawer';
import { CodeEditor } from '../../components/CodeEditor';
import { Button, Card, ErrorAlert, Input, Switch } from '../../components/ui';
import type { ConsulPageState } from './useConsulPage';

export function ConsulClusterSettingsPanel({ c }: { c: ConsulPageState }) {
  const { tr } = useI18n();
  const { openTask } = useOpsDrawer();
  const { cluster, clusterNodes, loadDetail, toast } = c;
  const st = (cluster?.settings || {}) as Record<string, unknown>;
  const uiCfg = (st.ui as Record<string, unknown> | undefined) || undefined;

  const [publicURL, setPublicURL] = useState('');
  const [enableConnect, setEnableConnect] = useState(true);
  const [dnsForward, setDnsForward] = useState(true);
  const [disableTelemetry, setDisableTelemetry] = useState(false);
  const [uiDisabled, setUiDisabled] = useState(false);
  const [customHCL, setCustomHCL] = useState('');
  const [confirmSingle, setConfirmSingle] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    setPublicURL(cluster?.public_api_url || '');
    setEnableConnect(st.enable_connect !== false);
    setDnsForward(st.dns_forward_enabled !== false);
    setDisableTelemetry(Boolean(st.disable_telemetry));
    setUiDisabled(Boolean(uiCfg?.disabled));
    setCustomHCL(String(st.custom_hcl || ''));
    setConfirmSingle(clusterNodes.length <= 1);
    setErr('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cluster?.id, cluster?.public_api_url, cluster?.settings]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cluster) return;
    setSaving(true);
    setErr('');
    try {
      const res = await updateConsulSettings(cluster.id, {
        public_api_url: publicURL.trim(),
        enable_connect: enableConnect,
        dns_forward_enabled: dnsForward,
        disable_telemetry: disableTelemetry,
        ui: { disabled: uiDisabled },
        custom_hcl: customHCL,
        confirm_single_node: confirmSingle || clusterNodes.length <= 1,
      });
      if (res?.task?.id) {
        openTask(res.task.id, tr('更新 Consul 集群配置', 'Update Consul Cluster Config'));
      } else {
        toast.success(tr('Consul 配置已保存', 'Consul configuration saved'));
      }
      await loadDetail();
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : tr('保存 Consul 配置失败', 'Failed to save Consul settings'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title={tr('Consul 集群配置', 'Consul Cluster Settings')}>
      <form className="space-y-4 text-xs" onSubmit={(e) => void submit(e)}>
        <ErrorAlert message={err} onClose={() => setErr('')} />
        <Input
          label={tr('统一业务入口 URL（可选）', 'Public API URL (optional)')}
          type="url"
          placeholder={tr('例：https://consul.example.com:8501', 'e.g. https://consul.example.com:8501')}
          value={publicURL}
          onChange={(e) => setPublicURL(e.target.value)}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <div className="pr-3">
              <div className="font-medium text-slate-900 dark:text-slate-100">{tr('Consul Connect 服务网格', 'Consul Connect Mesh')}</div>
              <div className="text-[11px] text-slate-500">{tr('启用内置 CA 与本地 gRPC TLS（8503）', 'Built-in CA & local gRPC TLS (8503)')}</div>
            </div>
            <Switch checked={enableConnect} onChange={setEnableConnect} label={tr('启用 Connect', 'Enable Connect')} />
          </div>
          <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <div className="pr-3">
              <div className="font-medium text-slate-900 dark:text-slate-100">{tr('宿主机 .consul DNS 转发', 'Host .consul DNS Forwarding')}</div>
              <div className="text-[11px] text-slate-500">{tr('接管 systemd-resolved / dnsmasq 到 8600', 'Forward .consul to 127.0.0.1:8600')}</div>
            </div>
            <Switch checked={dnsForward} onChange={setDnsForward} label={tr('启用 DNS 转发', 'Enable DNS Forwarding')} />
          </div>
          <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <div className="pr-3">
              <div className="font-medium text-slate-900 dark:text-slate-100">{tr('禁用 Prometheus 指标', 'Disable Telemetry')}</div>
              <div className="text-[11px] text-slate-500">{tr('关闭 agent /v1/agent/metrics', 'Disable agent /v1/agent/metrics')}</div>
            </div>
            <Switch checked={disableTelemetry} onChange={setDisableTelemetry} label={tr('禁用 Telemetry', 'Disable Telemetry')} />
          </div>
          <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <div className="pr-3">
              <div className="font-medium text-slate-900 dark:text-slate-100">{tr('禁用 Consul 原生 Web UI', 'Disable Consul Web UI')}</div>
              <div className="text-[11px] text-slate-500">{tr('隐藏并停止内置 /ui/ 页面', 'Disable built-in /ui/ endpoint')}</div>
            </div>
            <Switch checked={uiDisabled} onChange={setUiDisabled} label={tr('禁用 Web UI', 'Disable Web UI')} />
          </div>
        </div>
        <div className="space-y-1.5">
          <div className="font-medium text-slate-700 dark:text-slate-300">{tr('集群级自定义 HCL（90-cluster-custom.hcl，可选）', 'Cluster Custom HCL (90-cluster-custom.hcl, optional)')}</div>
          <CodeEditor value={customHCL} onChange={setCustomHCL} height="140px" />
        </div>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" loading={saving}>
            {tr('保存并滚动生效', 'Save & Rollout')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
