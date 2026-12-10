import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { updateNomadSettings } from '../../api/nomad.ts';
import { listCNIVersions } from '../../api/releases.ts';
import { getSettings } from '../../api/settings.ts';
import { useI18n } from '../../lib/i18n';
import { normalizeClusterPreferredFamily, type ClusterPreferredAddressFamily } from '../../lib/nomadClientNetwork';
import { countOverrides } from '../../lib/clientInheritance';
import { Badge, Button, Card, ErrorAlert, Input, Select } from '../../components/ui';
import { ClientNetworkFields } from './ClientNetworkFields';
import { ClientPluginFields } from './ClientPluginFields';
import { CustomHCLSection } from './CustomHCLSection';
import { TelemetryFields } from './TelemetryFields';
import { buildTelemetryPayload, TelemetryDraft, ClientPluginDraft, defaultTelemetryDraft, telemetryDraftFromSettings, defaultClientPluginDraft, clientPluginDraftFromConfig, buildClientSettingsPayload } from './clientConfig';

export function NomadClusterSettingsPanel({
  cluster,
  members = [],
  isNotDeployed = false,
  onSaved,
}: {
  cluster: any;
  members?: any[];
  isNotDeployed?: boolean;
  onSaved: (taskId?: string) => Promise<void> | void;
}) {
  const { tr } = useI18n();
  const [cniVersions, setCniVersions] = useState<string[]>([]);
  const [cniVersion, setCniVersion] = useState('');
  const [publicURL, setPublicURL] = useState('');
  const [telemetryDraft, setTelemetryDraft] = useState<TelemetryDraft>(defaultTelemetryDraft);
  const [uiEnabled, setUiEnabled] = useState(true);
  const [uiLabel, setUiLabel] = useState('');
  const [uiLabelBG, setUiLabelBG] = useState('');
  const [uiLabelFG, setUiLabelFG] = useState('');
  const [vaultUIURL, setVaultUIURL] = useState('');
  const [jobGC, setJobGC] = useState('');
  const [execEnabled, setExecEnabled] = useState(true);
  const [clientNetworkInterface, setClientNetworkInterface] = useState('');
  const [clientPreferredAddressFamily, setClientPreferredAddressFamily] = useState<ClusterPreferredAddressFamily>('ipv4');
  const [customHCL, setCustomHCL] = useState('');
  const [clientDefaults, setClientDefaults] = useState<ClientPluginDraft>(defaultClientPluginDraft);
  const [nomadProxyEnabled, setNomadProxyEnabled] = useState(false);
  const [confirmSingle, setConfirmSingle] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [resetVersion, setResetVersion] = useState(0);

  const isSingleDeployed = cluster?.mode === 'single' && cluster?.init_state === 'initialized';

  const resetDraft = useCallback(() => {
    if (!cluster) return;
    const st = cluster.settings || {};
    const ui = st.ui || {};
    setCniVersion(st.cni_version || '');
    setPublicURL(cluster.public_api_url || '');
    setTelemetryDraft(telemetryDraftFromSettings(st));
    setUiEnabled(!ui.disabled);
    setUiLabel(ui.label || '');
    setUiLabelBG(ui.label_background || '');
    setUiLabelFG(ui.label_text_color || '');
    setVaultUIURL(ui.vault_ui_url || '');
    setJobGC(st.job_gc_threshold || '');
    setExecEnabled(st.exec_enabled !== false);
    setClientNetworkInterface(st.client_network_interface || '');
    setClientPreferredAddressFamily(normalizeClusterPreferredFamily(st.client_preferred_address_family));
    setCustomHCL(st.custom_hcl || '');
    setClientDefaults(clientPluginDraftFromConfig(st.client_defaults));
    setConfirmSingle(false);
    setErr('');
    setResetVersion((v) => v + 1);
  }, [cluster]);

  useEffect(() => {
    resetDraft();
  }, [resetDraft]);

  useEffect(() => {
    void listCNIVersions()
      .then((r) => setCniVersions(r.versions || []))
      .catch(() => setCniVersions([]));
    void getSettings()
      .then((r) => {
        setNomadProxyEnabled(Boolean(r.settings?.['proxy.use_for_nomad'] ?? r.settings?.['proxy.use_for_releases']));
      })
      .catch(() => {
        setNomadProxyEnabled(false);
      });
  }, []);

  const st = cluster?.settings || {};
  const ui = st.ui || {};
  const initTelemetry = telemetryDraftFromSettings(st);
  const clientDefaultsPayload = (d: ClientPluginDraft) => {
    const p: any = buildClientSettingsPayload(d);
    delete p.network_interface;
    delete p.preferred_address_family;
    return p;
  };
  const clientDefaultsDirty =
    JSON.stringify(clientDefaultsPayload(clientDefaults)) !== JSON.stringify(clientDefaultsPayload(clientPluginDraftFromConfig(st.client_defaults)));
  const overrideCounts = countOverrides(members);
  const isDirty = Boolean(
    cluster &&
      (cniVersion !== (st.cni_version || '') ||
        publicURL !== (cluster.public_api_url || '') ||
        uiEnabled !== !ui.disabled ||
        uiLabel !== (ui.label || '') ||
        uiLabelBG !== (ui.label_background || '') ||
        uiLabelFG !== (ui.label_text_color || '') ||
        vaultUIURL !== (ui.vault_ui_url || '') ||
        jobGC !== (st.job_gc_threshold || '') ||
        execEnabled !== (st.exec_enabled !== false) ||
        clientNetworkInterface !== (st.client_network_interface || '') ||
        clientPreferredAddressFamily !== normalizeClusterPreferredFamily(st.client_preferred_address_family) ||
        customHCL !== (st.custom_hcl || '') ||
        clientDefaultsDirty ||
        JSON.stringify(telemetryDraft) !== JSON.stringify(initTelemetry)),
  );

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cluster) return;
    setBusy(true);
    setErr('');
    try {
      const res = await updateNomadSettings(cluster.id, {
        public_api_url: publicURL.trim(),
        cni_version: cniVersion,
        ...buildTelemetryPayload(telemetryDraft),
        job_gc_threshold: jobGC.trim(),
        exec_enabled: execEnabled,
        client_network_interface: clientNetworkInterface.trim(),
        client_preferred_address_family: clientPreferredAddressFamily,
        custom_hcl: customHCL,
        ...(clientDefaultsDirty ? { client_defaults: clientDefaultsPayload(clientDefaults) } : {}),
        confirm_single_node: confirmSingle,
        ui: {
          disabled: !uiEnabled,
          label: uiLabel.trim() || undefined,
          label_background: uiLabelBG.trim() || undefined,
          label_text_color: uiLabelFG.trim() || undefined,
          vault_ui_url: vaultUIURL.trim() || undefined,
        },
      });
      await onSaved(res?.task?.id);
    } catch (ex: any) {
      setErr(ex?.message || tr('更新集群配置失败', 'Failed to update cluster settings'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title={tr('集群配置', 'Cluster Settings')}
      description={tr('统一配置 CNI 版本、Public API、原生 UI、运行指标采集与自定义 HCL 片段；保存后自动滚动下发到集群节点。', 'Configure CNI version, Public API, native UI, telemetry, and custom HCL snippets; saving rolls out updates across cluster nodes.')}
      actions={
        isDirty ? (
          <Badge tone="amber">{tr('有未保存修改', 'Unsaved changes')}</Badge>
        ) : undefined
      }
    >
      <form onSubmit={submit} className="space-y-4 text-xs">
        <ErrorAlert message={err} onClose={() => setErr('')} />
        {isNotDeployed && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200">
            {tr(
              '当前集群尚未完成首次部署：此处保存的参数会先写入集群草稿配置，回到「集群状态详情」点击部署时将自动生效。',
              'This cluster is not deployed yet: changes saved here are stored as pre-deploy settings and applied automatically when you deploy from Cluster Status.',
            )}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select label={tr('集群 CNI 插件版本', 'Cluster CNI Plugin Version')} value={cniVersion} onChange={(e) => setCniVersion(e.target.value)}>
            <option value="">{tr('未选择', 'Not selected')}</option>
            {cniVersions.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </Select>
          <Input
            label={tr('Job GC 回收阈值（例如 4h）', 'Job GC Threshold (e.g. 4h)')}
            placeholder={tr('默认：Nomad 内置', 'Default: Nomad built-in')}
            value={jobGC}
            onChange={(e) => setJobGC(e.target.value)}
          />
        </div>
        <Input
          label={tr('统一业务入口 URL（Public API URL）', 'Public API URL')}
          placeholder={tr('例：https://nomad.example.com', 'e.g. https://nomad.example.com')}
          value={publicURL}
          onChange={(e) => setPublicURL(e.target.value)}
        />
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3">
          <div className="font-semibold text-slate-800 dark:text-slate-100">{tr('Nomad 原生 UI 与交互控制', 'Nomad Native UI & Exec Controls')}</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={uiEnabled} onChange={(e) => setUiEnabled(e.target.checked)} />
              <span>{tr('启用 Nomad 原生 UI（35-ui.hcl）', 'Enable Nomad Native UI (35-ui.hcl)')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={execEnabled} onChange={(e) => setExecEnabled(e.target.checked)} />
              <span>{tr('允许交互式终端与 Job Action（Exec）', 'Allow Interactive Terminal & Job Exec')}</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-slate-500 dark:text-slate-400">
            <span>{tr('CNI 下载网络：', 'CNI Download Network: ')}{nomadProxyEnabled ? tr('通过系统代理', 'Via system proxy') : tr('直连', 'Direct')}</span>
            <Link to="/settings?tab=proxy" className="text-indigo-600 dark:text-indigo-400 hover:underline">
              {tr('前往下载代理设置', 'Configure download proxy')}
            </Link>
          </div>
          {uiEnabled && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <Input label={tr('UI 环境标签文字（例如 prod）', 'UI Environment Label (e.g. prod)')} value={uiLabel} onChange={(e) => setUiLabel(e.target.value)} />
              <Input label={tr('关联 Vault UI 地址（可选）', 'Linked Vault UI URL (optional)')} placeholder={tr('例：https://vault.example.com', 'e.g. https://vault.example.com')} value={vaultUIURL} onChange={(e) => setVaultUIURL(e.target.value)} />
              <Input label={tr('标签背景色（可选）', 'Label Background Color (optional)')} placeholder={tr('例：#dc2626 或 red', 'e.g. #dc2626 or red')} value={uiLabelBG} onChange={(e) => setUiLabelBG(e.target.value)} />
              <Input label={tr('标签文字色（可选）', 'Label Text Color (optional)')} placeholder={tr('例：#ffffff', 'e.g. #ffffff')} value={uiLabelFG} onChange={(e) => setUiLabelFG(e.target.value)} />
            </div>
          )}
        </div>
        <TelemetryFields value={telemetryDraft} onChange={setTelemetryDraft} />
        <ClientNetworkFields
          scope="cluster"
          networkInterface={clientNetworkInterface}
          onChangeNetworkInterface={setClientNetworkInterface}
          preferredAddressFamily={clientPreferredAddressFamily}
          onChangePreferredAddressFamily={(v) => setClientPreferredAddressFamily(normalizeClusterPreferredFamily(v))}
          customHCL={customHCL}
        />
        <section aria-labelledby="client-defaults-title" className="rounded-xl border border-indigo-200/70 bg-indigo-50/30 p-3.5 space-y-3 dark:border-indigo-500/20 dark:bg-indigo-500/5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 id="client-defaults-title" className="font-semibold text-slate-800 dark:text-slate-100">
              {tr('Client 默认配置（所有 Client 节点继承）', 'Client Defaults (inherited by every client)')}
            </h4>
            {clientDefaultsDirty && <Badge tone="amber">{tr('有未保存修改', 'Unsaved changes')}</Badge>}
          </div>
          <p className="text-[11px] leading-5 text-slate-500 dark:text-slate-400">
            {tr(
              '这里是集群级默认值：没有在节点上覆盖的项一律跟随这里，修改后滚动下发到这些节点；新加入的节点也直接继承。节点可在「插件/配置」中按组覆盖。Meta、Host Volume、Host Network 会与节点自己的条目合并，同名时以节点为准。',
              'Cluster-wide defaults: every group a node does not override follows these values, and changes roll out to those nodes; new nodes inherit them. Nodes can override per group under Plugins/Config. Meta, Host Volumes and Host Networks merge with node entries (the node wins on the same name).',
            )}
          </p>
          <ClientPluginFields
            value={clientDefaults}
            onChange={setClientDefaults}
            cniVersions={cniVersions}
            cniVersion={cniVersion}
            onChangeCNIVersion={setCniVersion}
            cniVersionEditable={false}
            hideClientNetwork
            overrideCounts={overrideCounts}
            resetKey={`${cluster?.id || ''}:${resetVersion}`}
          />
        </section>
        <CustomHCLSection scope="cluster" value={customHCL} onChange={setCustomHCL} />
        {isSingleDeployed && (
          <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200 cursor-pointer">
            <input
              className="mt-0.5"
              type="checkbox"
              required
              checked={confirmSingle}
              onChange={(e) => setConfirmSingle(e.target.checked)}
            />
            <span>{tr('单机模式滚动下发配置会重启唯一节点并短时中断 API 与调度，我已知悉并确认执行。', 'In single-node mode, rolling config deployment restarts the sole node and briefly interrupts API and scheduling. I understand and confirm.')}</span>
          </label>
        )}
        <div className="flex justify-end gap-2 pt-2">
          {isDirty && (
            <Button type="button" disabled={busy} onClick={resetDraft}>
              {tr('重置修改', 'Reset')}
            </Button>
          )}
          <Button type="submit" variant="primary" loading={busy}>
            {isNotDeployed ? tr('保存部署前配置', 'Save Pre-Deploy Config') : tr('保存并下发配置', 'Save & Apply Config')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
