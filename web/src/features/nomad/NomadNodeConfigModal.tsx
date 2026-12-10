import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Container, RotateCcw } from 'lucide-react';
import { getDocker } from '../../api/docker.ts';
import { getHostProxy, revealHostProxyPassword } from '../../api/nodes.ts';
import { rollbackNomadNodeConfig, testNomadArtifactProxy, updateNomadNodeConfig } from '../../api/nomad.ts';
import { listCNIVersions } from '../../api/releases.ts';
import { getSettings } from '../../api/settings.ts';
import { useI18n } from '../../lib/i18n';
import { useConfirm } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import { buildProxyPayload, emptyProxyDraft, isProxyDraftEqual, proxyDraftFrom, type ProxyDraft, type ProxyTestResult } from '../../lib/proxyChain';
import { normalizeClusterPreferredFamily } from '../../lib/nomadClientNetwork';
import { composeDraft, normalizeOverrides, toggleOverride, type OverrideGroup } from '../../lib/clientInheritance';
import { dockerHostPath } from '../docker/navigation';
import { infraHostPath } from '../hosts/navigation';
import { ScopedProxyFields } from '../../components/ScopedProxyFields';
import { dockerModeLabelOf, dockerStatusLabelOf } from '../docker/labels';
import { Badge, Button, ErrorAlert, Input, Modal, SectionTabs, StatusBadge, TermLabel } from '../../components/ui';
import { NodeConfigTab, ClientPluginFields } from './ClientPluginFields';
import { CustomHCLSection } from './CustomHCLSection';
import { buildClientSettingsPayload, HostVolumeDraft, HostNetworkDraft, ClientPluginDraft, defaultClientPluginDraft, clientPluginDraftFromConfig } from './clientConfig';

export function NomadNodeConfigModal({
  open,
  cluster,
  member,
  nodePools,
  initialTab,
  onClose,
  onSubmitted,
}: {
  open: boolean;
  cluster: any;
  member: any;
  nodePools: string[];
  initialTab?: NodeConfigTab;
  onClose: () => void;
  onSubmitted: (taskId?: string, title?: string) => Promise<void>;
}) {
  const { locale, tr } = useI18n();
  const navigate = useNavigate();
  const toast = useToast();
  const askConfirm = useConfirm();
  const [draft, setDraft] = useState<ClientPluginDraft>(defaultClientPluginDraft);
  const [overrides, setOverrides] = useState<OverrideGroup[]>([]);
  const [cniVersions, setCniVersions] = useState<string[]>([]);
  const [cniVersion, setCniVersion] = useState('');
  const [reinstallCNI, setReinstallCNI] = useState(false);
  const [extraSANs, setExtraSANs] = useState('');
  const [customHCL, setCustomHCL] = useState('');
  const [artifactProxy, setArtifactProxy] = useState<ProxyDraft>(emptyProxyDraft);
  const [hostProxy, setHostProxy] = useState<any>(null);
  const [nomadProxyEnabled, setNomadProxyEnabled] = useState(false);
  const [testingArtifactProxy, setTestingArtifactProxy] = useState(false);
  const [artifactProxyTestResult, setArtifactProxyTestResult] = useState<ProxyTestResult | null>(null);
  const [confirmSingle, setConfirmSingle] = useState(false);
  const [dockerInfo, setDockerInfo] = useState<any>(null);
  const [dockerLoading, setDockerLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<NodeConfigTab>('plugins');
  const [reviewOpen, setReviewOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const initializedDraftKey = useRef('');

  const isClient = member ? member.role !== 'server' : false;
  const isInstalled = member?.install_state === 'installed';
  const isSingleServer = cluster?.mode === 'single' && member?.role !== 'client';
  const gen = Number(member?.config?.config_generation || 0);
  const clusterCNI = cluster?.settings?.cni_version || '';
  const hasDefaults = Boolean(cluster?.settings?.client_defaults);
  const defaultsDraft = useMemo(() => clientPluginDraftFromConfig(cluster?.settings?.client_defaults), [cluster?.settings?.client_defaults]);
  const originalOverrides = useMemo(() => normalizeOverrides(member?.config?.overrides), [member?.config?.overrides]);
  const originalDraft = useMemo(() => {
    const own = clientPluginDraftFromConfig(member?.config);
    return hasDefaults ? composeDraft(defaultsDraft, own, originalOverrides) : own;
  }, [member?.config, hasDefaults, defaultsDraft, originalOverrides]);
  const effectiveCNI = Boolean(member?.effective_client?.cni ?? member?.config?.cni);
  const showCNIProxyOption = isInstalled && isClient && draft.cni && (!effectiveCNI || reinstallCNI);

  const changes: Array<{ section: NodeConfigTab; label: string; before: string; after: string }> = [];
  const describe = (value: unknown): string => {
    if (typeof value === 'boolean') return value ? tr('开启', 'Enabled') : tr('关闭', 'Disabled');
    if (Array.isArray(value)) return value.length ? value.join(', ') : tr('未配置', 'Not configured');
    return String(value ?? '') || tr('未配置', 'Not configured');
  };
  const addChange = (section: NodeConfigTab, label: string, before: unknown, after: unknown) => {
    if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ section, label, before: describe(before), after: describe(after) });
  };
  if (isClient) {
    const original = originalDraft;
    if (hasDefaults) {
      addChange('plugins', tr('在本节点覆盖的配置组', 'Groups overridden on this node'), originalOverrides, overrides);
    }
    addChange('plugins', tr('CNI 网络插件', 'CNI Network Plugins'), original.cni, draft.cni);
    if (draft.cni) {
      addChange('plugins', tr('重新安装 CNI', 'Reinstall CNI'), false, reinstallCNI);
    }
    addChange('plugins', 'raw_exec', original.raw_exec, draft.raw_exec);
    const dockerLabels = {
      volumes: tr('Docker 卷挂载', 'Docker Volumes'),
      allow_privileged: tr('Docker 特权容器', 'Docker Privileged Containers'),
      disable_image_gc: tr('关闭镜像自动 GC', 'Disable Image Auto-GC'),
      image_gc_delay: tr('镜像 GC 延迟', 'Image GC Delay'),
      disable_container_gc: tr('关闭容器自动 GC', 'Disable Container Auto-GC'),
      extra_labels: tr('Docker 附加标签', 'Docker Extra Labels'),
      auth_config: tr('私有仓库 Auth 文件', 'Registry Auth File'),
    };
    for (const key of Object.keys(dockerLabels) as Array<keyof typeof dockerLabels>) {
      addChange('plugins', dockerLabels[key], original.docker[key], draft.docker[key]);
    }
    const danglingLabels = {
      customized: tr('自定义悬空容器回收', 'Customize Dangling Container GC'),
      enabled: tr('清理悬空容器', 'Clean Dangling Containers'),
      dry_run: tr('悬空容器仅演练', 'Dangling Container Dry Run'),
      period: tr('悬空容器巡检周期', 'Dangling Container GC Period'),
      creation_grace: tr('悬空容器创建宽限期', 'Dangling Container Creation Grace'),
    };
    for (const key of Object.keys(danglingLabels) as Array<keyof typeof danglingLabels>) {
      addChange('plugins', danglingLabels[key], original.docker.dangling_containers[key], draft.docker.dangling_containers[key]);
    }
    addChange('plugins', tr('驱动禁用列表', 'Driver Denylist'), [...original.driver_denylist].sort(), [...draft.driver_denylist].sort());
    addChange('plugins', tr('其他禁用驱动', 'Additional Denied Drivers'), original.extra_denylist, draft.extra_denylist);
    const volumeSummary = (items: HostVolumeDraft[]) => items.map((v) => `${v.name || tr('未命名', 'Unnamed')} → ${v.path} · ${v.read_only ? tr('只读', 'Read-only') : tr('读写', 'Read-write')}${v.create ? ` · ${tr('自动创建目录', 'Create directory')}` : ''}`);
    const networkSummary = (items: HostNetworkDraft[]) => items.map((n) => `${n.name || tr('未命名', 'Unnamed')} · ${[n.cidr, n.interface, n.reserved_ports].filter(Boolean).join(' / ')}`);
    addChange('storage', tr('默认指纹网卡', 'Default Network Interface'), original.network_interface, draft.network_interface);
    addChange('storage', tr('优先地址族', 'Preferred Address Family'), original.preferred_address_family, draft.preferred_address_family);
    addChange('storage', tr('宿主机挂载卷', 'Host Volumes'), volumeSummary(original.host_volumes), volumeSummary(draft.host_volumes));
    addChange('storage', tr('宿主机网络', 'Host Networks'), networkSummary(original.host_networks), networkSummary(draft.host_networks));
    addChange('node', 'Node Pool', original.node_pool, draft.node_pool);
    addChange('node', tr('CPU 总算力覆盖', 'CPU Total Compute Override'), original.cpu_total_compute, draft.cpu_total_compute);
    addChange('node', 'Client Meta', original.meta.map((m) => `${m.key}=${m.value}`), draft.meta.map((m) => `${m.key}=${m.value}`));
    if (!isProxyDraftEqual(artifactProxy, proxyDraftFrom(member?.config?.artifact_proxy))) {
      // 代理密码只提交给原接口，变更预览不展示凭据。
      changes.push({ section: 'proxy', label: tr('Artifact 拉取代理', 'Artifact Download Proxy'), before: tr('当前节点配置', 'Current node configuration'), after: tr('代理设置已修改', 'Proxy settings modified') });
    }
  }
  if (cluster?.tls_enabled) {
    addChange('proxy', tr('TLS 附加 SAN', 'Extra TLS SANs'), member?.config?.extra_sans || [], extraSANs.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean));
  }
  if (customHCL !== (member?.config?.custom_hcl || '')) {
    changes.push({ section: 'advanced', label: tr('节点自定义 HCL', 'Node Custom HCL'), before: member?.config?.custom_hcl ? tr('已配置', 'Configured') : tr('未配置', 'Not configured'), after: customHCL.trim() ? tr('已修改', 'Modified') : tr('清空', 'Cleared') });
  }
  const tabs = [
    ...(isClient ? [
      { id: 'plugins', label: tr('插件与驱动', 'Plugins & Drivers') },
      { id: 'storage', label: tr('存储与网络', 'Storage & Networks') },
      { id: 'node', label: tr('节点属性', 'Node Properties') },
    ] : []),
    ...(isClient || cluster?.tls_enabled ? [{ id: 'proxy', label: tr('代理与安全', 'Proxy & Security') }] : []),
    { id: 'advanced', label: tr('高级配置', 'Advanced') },
  ].map((item) => ({ ...item, badge: changes.filter((change) => change.section === item.id).length || undefined }));

  const confirmDiscard = async () => changes.length === 0 || askConfirm(
    tr(`有 ${changes.length} 项修改尚未保存，确认放弃这些修改吗？`, `Discard ${changes.length} unsaved changes?`),
    { title: tr('有未保存的修改', 'Unsaved Changes'), confirmText: tr('放弃修改', 'Discard Changes') },
  );
  const handleClose = async () => {
    if (!busy && !testingArtifactProxy && await confirmDiscard()) onClose();
  };

  const validateForm = () => {
    // 隐藏标签页仍保留表单字段，先定位首个无效字段再显示浏览器校验提示。
    const invalid = formRef.current?.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input:invalid, select:invalid, textarea:invalid');
    if (invalid) {
      const section = invalid.closest<HTMLElement>('[data-node-config-section]')?.dataset.nodeConfigSection as NodeConfigTab | undefined;
      if (section) setTab(section);
      requestAnimationFrame(() => invalid.reportValidity());
      return false;
    }
    if (isClient && draft.cni && !clusterCNI) {
      setTab('plugins');
      setErr(tr('集群尚未选择 CNI 插件版本：请先在「集群运维 → 集群配置」中选择 CNI 版本，再启用 CNI（建议在「Client 默认配置」中统一启用）', 'The cluster has no CNI plugin version: select one in Cluster Settings first (enable CNI in Client Defaults for all nodes)'));
      return false;
    }
    return true;
  };

  const refreshDockerInfo = useCallback(async () => {
    if (!member?.node_id || !isClient) return;
    setDockerLoading(true);
    try {
      const [r, hp] = await Promise.all([
        getDocker(member.node_id),
        getHostProxy(member.node_id).catch(() => null),
      ]);
      setDockerInfo(r.docker || null);
      setHostProxy(hp?.proxy || null);
    } catch {
      setDockerInfo(null);
    } finally {
      setDockerLoading(false);
    }
  }, [member?.node_id, isClient]);

  useEffect(() => {
    if (!open) {
      initializedDraftKey.current = '';
      return;
    }
    if (!cluster || !member) return;
    // 仅在打开节点时初始化，避免后台轮询刷新覆盖未保存的编辑。
    const draftKey = `${cluster.id}:${member.node_id}`;
    if (initializedDraftKey.current === draftKey) return;
    initializedDraftKey.current = draftKey;
    {
      const own = clientPluginDraftFromConfig(member.config);
      const ov = normalizeOverrides(member.config?.overrides);
      const defaults = clientPluginDraftFromConfig(cluster.settings?.client_defaults);
      setDraft(cluster.settings?.client_defaults ? composeDraft(defaults, own, ov) : own);
      setOverrides(ov);
    }
    setCniVersion(cluster.settings?.cni_version || '');
    setReinstallCNI(false);
    setExtraSANs(Array.isArray(member.config?.extra_sans) ? member.config.extra_sans.join(', ') : '');
    setArtifactProxy(proxyDraftFrom(member.config?.artifact_proxy));
    setArtifactProxyTestResult(null);
    setCustomHCL(member.config?.custom_hcl || '');
    setConfirmSingle(false);
    setDockerInfo(null);
    setErr('');
    const validInitial =
      initialTab &&
      ((isClient && ['plugins', 'storage', 'node', 'proxy', 'advanced'].includes(initialTab)) ||
        (!isClient && ((cluster.tls_enabled && initialTab === 'proxy') || initialTab === 'advanced')));
    setTab(validInitial ? initialTab : isClient ? 'plugins' : cluster.tls_enabled ? 'proxy' : 'advanced');
    setReviewOpen(false);

    if (isClient) {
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
      void refreshDockerInfo();
    }
  }, [open, cluster, member, isClient, initialTab, refreshDockerInfo]);

  const submit = async () => {
    if (!cluster || !member || busy) return;
    if (!validateForm()) {
      setReviewOpen(false);
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const sans = extraSANs
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const clientPayload = isClient
        ? {
            ...buildClientSettingsPayload(draft),
            ...buildProxyPayload(artifactProxy, 'artifact_proxy'),
            ...(hasDefaults ? { overrides } : {}),
          }
        : {};
      const res = await updateNomadNodeConfig(cluster.id, member.node_id, {
        ...clientPayload,
        extra_sans: sans.length > 0 ? sans : undefined,
        custom_hcl: customHCL,
        reinstall_cni: reinstallCNI,
        confirm_single_node: confirmSingle,
      });
      await onSubmitted(res?.task?.id, tr(`更新节点配置: ${member.name}`, `Update Node Config: ${member.name}`));
      setReviewOpen(false);
      onClose();
    } catch (ex: any) {
      setErr(ex?.message || tr('更新节点配置失败', 'Failed to update node config'));
    } finally {
      setBusy(false);
    }
  };

  const handleTestArtifactProxy = async () => {
    if (!cluster || !member) return;
    setTestingArtifactProxy(true);
    setArtifactProxyTestResult(null);
    setErr('');
    try {
      const res = await testNomadArtifactProxy(
        cluster.id, member.node_id,
        buildProxyPayload(artifactProxy, 'artifact_proxy'),
      );
      setArtifactProxyTestResult(res?.result || null);
    } catch (ex: any) {
      setErr(ex?.message || tr('测试 Artifact 代理失败', 'Failed to test Artifact proxy'));
    } finally {
      setTestingArtifactProxy(false);
    }
  };

  const handleRollback = async () => {
    if (!cluster || !member) return;
    if (isInstalled && isSingleServer && !confirmSingle) {
      setErr(tr('单机模式回滚配置会重启唯一节点，请先勾选下方单机维护确认框。', 'Rolling back config in single-node mode restarts the sole node; please check the confirmation box below.'));
      return;
    }
    if (
      !(await askConfirm(tr(`确认将节点「${member.name}」的配置切回上一代际并重启 Nomad 服务吗？`, `Roll back node "${member.name}" to the previous config generation and restart Nomad?`), {
        title: tr('回滚节点配置代际', 'Rollback Node Config Generation'),
        confirmText: tr('确认回滚', 'Rollback'),
      }))
    ) {
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const res = await rollbackNomadNodeConfig(cluster.id, member.node_id, {
        confirm_single_node: confirmSingle,
      });
      toast.success(tr('已发起配置代际回滚任务', 'Config generation rollback started'));
      await onSubmitted(res?.task?.id, tr(`回滚节点配置: ${member.name}`, `Rollback Node Config: ${member.name}`));
      onClose();
    } catch (ex: any) {
      setErr(ex?.message || tr('回滚配置失败', 'Failed to rollback config'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    <Modal
      open={open}
      title={
        <span className="inline-flex items-center gap-2">
          <span>{tr(`节点插件与配置：${member?.name}`, `Node Plugins & Config: ${member?.name}`)}</span>
          {gen > 0 && <Badge>{tr(`配置代际 #${gen}`, `Gen #${gen}`)}</Badge>}
        </span>
      }
      size="xl"
      busy={busy || testingArtifactProxy}
      onClose={() => void handleClose()}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {changes.length > 0 ? <Badge tone="amber">{tr(`${changes.length} 项修改未保存`, `${changes.length} unsaved changes`)}</Badge> : <span className="text-slate-500 dark:text-slate-400">{tr('配置与节点一致', 'Configuration unchanged')}</span>}
            {isInstalled && gen > 1 && (
              <Button type="button" size="sm" variant="ghost" disabled={busy || testingArtifactProxy} onClick={() => void handleRollback()}>
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{tr('回滚上一代际', 'Rollback Previous Gen')}</span>
              </Button>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2 sm:ml-auto">
            <Button type="button" disabled={busy || testingArtifactProxy} onClick={() => void handleClose()}>{tr('取消', 'Cancel')}</Button>
            <Button type="button" disabled={busy || testingArtifactProxy || changes.length === 0} onClick={() => setReviewOpen(true)}>{tr('查看变更', 'Review Changes')}</Button>
            <Button type="button" variant="primary" loading={busy} disabled={testingArtifactProxy || changes.length === 0} onClick={() => formRef.current?.requestSubmit()}>
              {isInstalled ? tr('保存并滚动生效', 'Save & Roll Out') : tr('保存配置', 'Save Config')}
            </Button>
          </div>
        </div>
      }
    >
      <form ref={formRef} noValidate onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !testingArtifactProxy && changes.length > 0 && validateForm()) setReviewOpen(true);
      }} className="space-y-4 text-xs">
        <ErrorAlert message={err} onClose={() => setErr('')} />
        {isClient && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 dark:border-slate-700 dark:bg-slate-950/30 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Container className="h-4 w-4 text-indigo-500 shrink-0" />
                <span className="font-semibold text-slate-800 dark:text-slate-100">
                  <TermLabel
                    term={tr('Docker Engine（容器运行时）', 'Docker Engine (Container Runtime)')}
                    tip={tr('Nomad Client 运行 Docker 类型容器任务所需的宿主机引擎；可直接在此安装、转为托管或配置镜像加速与代理。', 'Host container engine required for Nomad Docker tasks; install, adopt, or configure mirrors & proxy here.')}
                  />
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={dockerInfo?.mode === 'absent' ? 'primary' : 'secondary'}
                  disabled={busy || dockerLoading || !member?.node_id}
                  onClick={async () => {
                    if (!(await confirmDiscard())) return;
                    onClose();
                    navigate(dockerHostPath(member.node_id, 'config'));
                  }}
                >
                  {dockerInfo?.mode === 'absent' ? tr('前往安装 Docker', 'Install Docker in Runtime') : tr('前往配置 / 升级 Docker →', 'Configure / Upgrade Docker →')}
                </Button>
              </div>
            </div>
            {dockerLoading && !dockerInfo ? (
              <div className="text-slate-500">{tr('正在检查节点 Docker 状态…', 'Checking Docker status...')}</div>
            ) : dockerInfo ? (
              <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
                <Badge tone={dockerInfo.mode === 'absent' ? 'amber' : 'blue'}>{dockerModeLabelOf(dockerInfo.mode, locale)}</Badge>
                {dockerInfo.version && <span className="font-mono text-slate-800 dark:text-slate-100">{dockerInfo.version}</span>}
                {dockerInfo.mode !== 'absent' && <StatusBadge value={dockerInfo.status} />}
                {dockerInfo.mode === 'absent' && (
                  <span className="text-amber-700 dark:text-amber-300">
                    {tr('尚未安装 Docker Engine，无法在该节点调度 Docker 容器任务。', 'Docker Engine is not installed; Docker tasks cannot run on this node.')}
                  </span>
                )}
                {dockerInfo.mode !== 'absent' && dockerStatusLabelOf(dockerInfo.status, locale) && (
                  <span className="text-slate-500">({dockerStatusLabelOf(dockerInfo.status, locale)})</span>
                )}
              </div>
            ) : (
              <div className="text-slate-500">{tr('暂未获取到节点 Docker 状态，可点击右侧按钮进入管理或重试。', 'Docker status unavailable; click the button on the right to manage or retry.')}</div>
            )}
          </div>
        )}
        <div className="sticky -top-6 z-10 -mx-6 bg-white px-3 pt-2 dark:bg-slate-900">
          <SectionTabs variant="underline" tabs={tabs} active={tab} onChange={(next) => setTab(next as NodeConfigTab)} />
        </div>
        <div role="tabpanel" aria-label={tabs.find((item) => item.id === tab)?.label} className="min-h-[280px]">
        {isClient ? (
          <ClientPluginFields
            section={tab}
            value={draft}
            onChange={setDraft}
            cniVersions={cniVersions}
            cniVersion={cniVersion}
            onChangeCNIVersion={setCniVersion}
            cniVersionEditable={false}
            nodePools={nodePools}
            showReinstallCNI={isInstalled && Boolean(member?.config?.cni)}
            reinstallCNI={reinstallCNI}
            onChangeReinstallCNI={setReinstallCNI}
            clusterNetworkInterface={cluster?.settings?.client_network_interface || ''}
            clusterPreferredAddressFamily={normalizeClusterPreferredFamily(cluster?.settings?.client_preferred_address_family)}
            customHCL={customHCL}
            resetKey={`${cluster?.id || ''}:${member?.node_id || ''}:${open ? 1 : 0}`}
            inherit={
              hasDefaults
                ? {
                    defaults: defaultsDraft,
                    overrides,
                    onToggle: (group, on) => {
                      const next = toggleOverride(draft, defaultsDraft, overrides, group, on);
                      setDraft(next.draft);
                      setOverrides(next.overrides);
                    },
                  }
                : undefined
            }
          />
        ) : (
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-slate-600 dark:border-slate-700 dark:bg-slate-950/40 dark:text-slate-300">
            {tr('纯 Server 节点不运行任务，仅支持配置 TLS 附加 SAN 与配置代际回滚；CNI、Host Volume、Docker 驱动等仅适用于 Client 或 Server + Client 节点。', 'Server-only nodes do not run tasks; only extra TLS SANs and config rollback apply. CNI, Host Volumes, and Docker apply to Client or Server+Client nodes.')}
          </div>
        )}

        <div hidden={tab !== 'proxy'} data-node-config-section="proxy" className="space-y-4">
        {cluster?.tls_enabled && (
          <Input
            label={tr('节点 TLS 证书附加 SAN（可选，逗号分隔）', 'Extra Node TLS SANs (optional, comma-separated)')}
            placeholder={tr('例：nomad-node.internal, 192.168.10.20', 'e.g. nomad-node.internal, 192.168.10.20')}
            value={extraSANs}
            onChange={(e) => setExtraSANs(e.target.value)}
          />
        )}

        {isClient && (
          <ScopedProxyFields
            title={tr('Artifact 拉取代理（Nomad Client）', 'Artifact Download Proxy (Nomad Client)')}
            tip={tr(
              '为 Nomad Client 配置 systemd HTTP(S) 代理并通过 84-artifact-proxy.hcl 放行环境变量给 artifact 下载器；自动排除回环、集群节点与关联 Vault 地址。raw_exec 任务默认也会继承这些代理变量。',
              'Configures the systemd HTTP(S) proxy drop-in and 84-artifact-proxy.hcl for Nomad artifact downloads, auto-bypassing loopback, cluster nodes and linked Vault hosts. raw_exec tasks also inherit these variables.',
            )}
            level="consumer"
            inheritLabel={tr('跟随主机默认出站代理', 'Follow host default outbound proxy')}
            value={artifactProxy}
            onChange={(next) => {
              setArtifactProxy(next);
              setArtifactProxyTestResult(null);
            }}
            effective={hostProxy?.effective?.artifact}
            inherited={hostProxy?.effective?.host_default}
            clusterName={cluster?.name}
            controlPlane={hostProxy?.control_plane}
            noProxyHint={tr('附加直连例外 no_proxy（逗号分隔，已自动包含回环、集群节点及关联 Vault）', 'Extra no_proxy (comma-separated; loopback, cluster & Vault IPs auto-added)')}
            resetKey={`${member?.node_id || ''}:${open ? 1 : 0}`}
            disabled={busy}
            onTest={() => void handleTestArtifactProxy()}
            testing={testingArtifactProxy}
            testLabel={tr('测试从节点出网', 'Test from Node')}
            testResult={artifactProxyTestResult}
            extraHeaderLinks={
              member?.node_id ? (
                <>
                  <button
                    type="button"
                    className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline"
                    onClick={async () => {
                      if (!(await confirmDiscard())) return;
                      onClose();
                      navigate(infraHostPath(member.node_id, 'proxy'));
                    }}
                  >
                    {tr('主机出站代理', 'Host Outbound Proxy')}
                  </button>
                  {cluster?.id && (
                    <button
                      type="button"
                      className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline"
                      onClick={async () => {
                        if (!(await confirmDiscard())) return;
                        onClose();
                        navigate(`/nomad?id=${encodeURIComponent(cluster.id)}&tab=ops&sub=proxy`);
                      }}
                    >
                      {tr('集群代理', 'Cluster Proxy')}
                    </button>
                  )}
                </>
              ) : undefined
            }
            onRevealPassword={
              member?.node_id
                ? async () => {
                    const r = await revealHostProxyPassword(member.node_id, 'artifact');
                    return r.password || '';
                  }
                : undefined
            }
          />
        )}
        </div>

        <div hidden={tab !== 'advanced'} data-node-config-section="advanced">
        <CustomHCLSection scope="node" value={customHCL} onChange={setCustomHCL} includeClientPresets={isClient} />
        </div>

        {showCNIProxyOption && tab === 'plugins' && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-slate-500 dark:text-slate-400">
            <span>{tr('CNI 插件下载：', 'CNI plugin download: ')}{nomadProxyEnabled ? tr('通过系统代理', 'Via System Proxy') : tr('直连', 'Direct')}</span>
            <Link to="/settings?tab=proxy" className="text-indigo-600 dark:text-indigo-400 hover:underline">
              {tr('前往下载代理设置', 'Proxy Settings')}
            </Link>
          </div>
        )}
        </div>

        {isInstalled && isSingleServer && (
          <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200 cursor-pointer">
            <input
              className="mt-0.5"
              type="checkbox"
              required
              checked={confirmSingle}
              onChange={(e) => setConfirmSingle(e.target.checked)}
            />
            <span>{tr('单机模式更新节点配置会重启唯一节点并短时中断服务，我已知悉并确认继续。', 'Updating node config in single-node mode restarts the sole node and causes brief downtime. Confirm?')}</span>
          </label>
        )}

      </form>
    </Modal>
    <Modal
      open={open && reviewOpen}
      title={tr('确认节点配置变更', 'Confirm Node Configuration Changes')}
      busy={busy}
      onClose={() => setReviewOpen(false)}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" disabled={busy} onClick={() => setReviewOpen(false)}>{tr('继续编辑', 'Continue Editing')}</Button>
          <Button type="button" variant="primary" loading={busy} disabled={changes.length === 0} onClick={() => void submit()}>{tr('确认保存', 'Confirm Save')}</Button>
        </div>
      }
    >
      <div className="space-y-4 text-xs">
        <ErrorAlert message={err} onClose={() => setErr('')} />
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{member?.name}</Badge>
          {gen > 0 && <Badge>{tr(`配置代际 #${gen}`, `Gen #${gen}`)}</Badge>}
          <Badge tone="amber">{tr(`${changes.length} 项修改`, `${changes.length} changes`)}</Badge>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {changes.map((change, index) => (
            <div key={`${change.section}:${index}`} className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-[1fr_1fr_auto_1fr] sm:items-start">
              <span className="font-medium text-slate-800 dark:text-slate-100">{change.label}</span>
              <span className="break-words text-slate-500 dark:text-slate-400">{change.before}</span>
              <span aria-hidden="true" className="text-slate-400">→</span>
              <span className="break-words text-indigo-600 dark:text-indigo-300">{change.after}</span>
            </div>
          ))}
        </div>
        {isInstalled && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">{tr('保存后将下发配置并重启此节点的 Nomad 服务，可在运维任务中查看生效进度。', 'Saving deploys the configuration and restarts Nomad on this node. Track progress in the operations task.')}</div>}
      </div>
    </Modal>
    </>
  );
}
