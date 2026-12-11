import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download } from 'lucide-react';
import { renameCluster } from '../../api/clusters.ts';
import { listProductVersions } from '../../api/releases.ts';
import { useI18n } from '../../lib/i18n';
import { useOpsDrawer } from '../../lib/opsDrawer';
import { isTaskActiveStatus, isTaskFailureStatus } from '../../lib/actionLabels';
import { useConfirm } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import { Input, Select } from '../../components/ui';

export const CLUSTER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export interface ClusterOpsSectionProps {
  product: 'nomad' | 'vault' | 'consul';
  cluster: any;
  status: any;
  clusterNodes: any[];
  isAdmin: boolean;
  deployVer: string;
  setDeployVer: (v: string) => void;
  upVer: string;
  setUpVer: (v: string) => void;
  proxyEnabled: boolean;
  confirmSwap?: boolean;
  setConfirmSwap?: (v: boolean) => void;
  drainClients?: boolean;
  setDrainClients?: (v: boolean) => void;
  onDeploy: () => Promise<unknown> | void;
  onInitVault?: () => Promise<unknown> | void;
  onUpgrade: () => Promise<unknown> | void;
  onRenewCerts: () => Promise<unknown> | void;
  onRotateCA: () => Promise<unknown> | void;
  onRotateGossip?: () => Promise<unknown> | void;
  onDoctor: () => Promise<unknown> | void;
  onReconcile: () => Promise<unknown> | void;
  onRevealRootToken?: () => Promise<unknown> | void;
  onOpenWebUI?: (targetUrl: string, label?: string) => void;
  onUninstall?: () => Promise<unknown> | void;
  onOpenJoin: () => void;
  onOpenLogs: (node: any) => void;
  onCheckGate?: (node: any) => Promise<unknown> | void;
  onRestartNode: (node: any) => Promise<unknown> | void;
  onRemoveNode: (node: any, force: boolean) => Promise<unknown> | void;
  onOpenClusterSettings?: () => void;
  onConfigureNode?: (node: any) => void;
  nodeConfigs?: Record<string, any>;
  onError: (msg: string) => void;
  quickActions?: React.ReactNode;
  section?: 'all' | 'status' | 'ops';
  onOpenStatusTab?: () => void;
  opsSubTab?: 'actions' | 'config' | 'proxy';
  onOpsSubTabChange?: (sub: 'actions' | 'config' | 'proxy') => void;
  clusterSettingsPanel?: React.ReactNode;
  clusterProxyPanel?: React.ReactNode;
  onOpenConfigTab?: () => void;
  onRenamed?: (newName: string) => Promise<unknown> | void;
}

/**
 * Props of the cluster status and operations section together with its
 * local state (version list, busy actions, dialogs) and derived values.
 */
export function useClusterOps(props: ClusterOpsSectionProps) {
  const {
    product,
    cluster,
    status,
    clusterNodes,
    isAdmin,
    deployVer,
    setDeployVer,
    upVer,
    setUpVer,
    proxyEnabled,
    confirmSwap = false,
    setConfirmSwap,
    drainClients = true,
    setDrainClients,
    onDeploy,
    onInitVault,
    onUpgrade,
    onRenewCerts,
    onRotateCA,
    onRotateGossip,
    onDoctor,
    onReconcile,
    onRevealRootToken,
    onOpenWebUI,
    onUninstall,
    onOpenJoin,
    onOpenLogs,
    onCheckGate,
    onRestartNode,
    onRemoveNode,
    onOpenClusterSettings,
    onConfigureNode,
    nodeConfigs,
    onError,
    quickActions,
    section = 'all',
    onOpenStatusTab,
    opsSubTab = 'actions',
    onOpsSubTabChange,
    clusterSettingsPanel,
    clusterProxyPanel,
    onOpenConfigTab,
    onRenamed,
  } = props;
  const showStatusSection = section === 'all' || section === 'status';
  const showOpsSection = section === 'all' || section === 'ops';
  const hasClusterConfigTab = Boolean(clusterSettingsPanel);
  const hasClusterProxyTab = Boolean(clusterProxyPanel);
  const hasOpsSubTabs = hasClusterConfigTab || hasClusterProxyTab;
  const showOpsConfigView = section === 'ops' && hasClusterConfigTab && opsSubTab === 'config';
  const showOpsProxyView = section === 'ops' && hasClusterProxyTab && opsSubTab === 'proxy';
  const showOpsSubPanel = showOpsConfigView || showOpsProxyView;
  const openClusterConfig = onOpenConfigTab || onOpenClusterSettings;
  const { locale, tr } = useI18n();
  const askConfirm = useConfirm();
  const toast = useToast();
  const [availableVersions, setAvailableVersions] = useState<string[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [busyKey, setBusyKey] = useState('');
  const [removeTarget, setRemoveTarget] = useState<any | null>(null);
  const [forceRemove, setForceRemove] = useState(false);
  const [showCACert, setShowCACert] = useState(false);
  const [credentialsClusterID, setCredentialsClusterID] = useState('');
  const [volumesNode, setVolumesNode] = useState<{ node_id: string; name: string } | null>(null);
  const [addrOpen, setAddrOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameErr, setRenameErr] = useState('');
  const busyRef = useRef(false);
  const { tasks, openTask } = useOpsDrawer();
  const activeTask = tasks.find((task) => task.target_id === cluster.id && isTaskActiveStatus(task.status));
  // 最近一次针对该集群的任务若失败，在页面上直接说明原因，避免用户误以为没发生过。
  const lastTask = tasks.find((task) => task.target_id === cluster.id);
  const lastFailed = !activeTask && lastTask && isTaskFailureStatus(lastTask.status) ? lastTask : null;

  const runBusy = async (key: string, fn: () => Promise<unknown> | void) => {
    if (busyRef.current || activeTask) return;
    busyRef.current = true;
    setBusyKey(key);
    try {
      await fn();
    } catch (ex: any) {
      onError(ex?.message || tr('集群操作失败', 'Cluster operation failed'));
    } finally {
      busyRef.current = false;
      setBusyKey('');
    }
  };

  const openRename = () => {
    if (blocked) return;
    setRenameValue(cluster?.name || '');
    setRenameErr('');
    setRenameOpen(true);
  };

  const submitRename = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (renameBusy) return;
    const trimmed = renameValue.trim();
    if (!CLUSTER_NAME_RE.test(trimmed)) {
      setRenameErr(tr('集群名称需由字母或数字开头，仅允许字母、数字、.、_、-，长度 1–63', 'Name must start with a letter or digit and use only letters, digits, ., _, - (1–63 chars)'));
      return;
    }
    if (trimmed === cluster?.name) {
      setRenameOpen(false);
      return;
    }
    setRenameBusy(true);
    setRenameErr('');
    try {
      await renameCluster(cluster.id, trimmed);
      setRenameOpen(false);
      toast.success(tr(`集群已重命名为「${trimmed}」`, `Cluster renamed to "${trimmed}"`));
      await onRenamed?.(trimmed);
    } catch (ex: any) {
      setRenameErr(ex?.message || tr('重命名集群失败', 'Failed to rename cluster'));
    } finally {
      setRenameBusy(false);
    }
  };

  const fetchVersions = async () => {
    setLoadingVersions(true);
    try {
      const res = await listProductVersions(product);
      setAvailableVersions((res.versions || []).slice(0, 25));
    } catch (ex: any) {
      onError(ex?.message || tr(`获取 ${product} 版本列表失败`, `Failed to fetch ${product} versions`));
    } finally {
      setLoadingVersions(false);
    }
  };

  const clusterVersion =
    cluster.settings?.version ||
    clusterNodes.find((n: any) => n.installed_version)?.installed_version ||
    '-';

  const isVault = product === 'vault';
  const isNomad = product === 'nomad';
  const isConsul = product === 'consul';
  const serverCount = clusterNodes.filter((n: any) => n.role === 'server' || n.role === 'server_client').length;
  const clientCount = clusterNodes.filter((n: any) => n.role === 'client' || n.role === 'server_client').length;

  const initState = status?.init_state || cluster.init_state;
  const needsDeploy = initState === 'uninitialized';
  const initialized = initState === 'initialized';
  const healthy = (status?.health_status || cluster.health_status) === 'healthy';
  const anyInstalled = clusterNodes.some(
    (n: any) => Boolean(n.installed_version) || (n.install_state && n.install_state !== 'pending') || n.service_status === 'active',
  );
  const isNotDeployed = needsDeploy && !anyInstalled;
  // Nomad and Consul bootstrap ACLs inside the deploy task, so installed members
  // on an uninitialized cluster mean that deploy failed midway: keep offering it.
  // Vault members are installed before the separate init step.
  const needsRedeploy = needsDeploy && anyInstalled && !isVault;
  const isVaultAwaitInit = isVault && needsDeploy && anyInstalled;
  const blocked = Boolean(busyKey || activeTask);
  const productName = isVault ? 'Vault' : isConsul ? 'Consul' : 'Nomad';
  const isSingleMode = cluster.mode === 'single';

  const versionPicker = (value: string, onChange: (v: string) => void, label: string) => (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-slate-700 dark:text-slate-300">{label}</span>
        <button
          type="button"
          onClick={() => void fetchVersions()}
          disabled={loadingVersions}
          className="text-indigo-600 dark:text-indigo-400 hover:underline disabled:opacity-50"
        >
          {loadingVersions ? tr('获取中…', 'Fetching...') : tr('获取官方版本列表', 'Fetch Official Versions')}
        </button>
      </div>
      <Input aria-label={label} placeholder={tr('latest 或具体版本号', 'latest or specific version')} value={value} onChange={(e) => onChange(e.target.value)} />
      {availableVersions.length > 0 && (
        <Select
          aria-label={tr('选择官方版本', 'Select official version')}
          value=""
          onChange={(e) => e.target.value && onChange(e.target.value)}
        >
          <option value="">{tr('从官方版本列表选择…', 'Choose from official versions...')}</option>
          <option value="latest">{tr('latest（最新稳定版）', 'latest (Latest Stable)')}</option>
          {availableVersions.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </Select>
      )}
      <p className="text-xs leading-5 text-slate-500">{tr('填写 latest 自动安装最新稳定版，也可指定具体版本号。', 'Use "latest" for the latest stable release or enter an exact version.')}</p>
    </div>
  );

  const proxyOption = (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
      <span>{tr('下载网络：', 'Download network: ')}{proxyEnabled ? tr('通过系统代理', 'Via System Proxy') : tr('直连', 'Direct')}</span>
      <Link to="/settings?tab=proxy" className="text-indigo-600 dark:text-indigo-400 hover:underline">
        {tr('前往下载代理设置', 'Proxy Settings')}
      </Link>
    </div>
  );

  const headerStatusValue = isNotDeployed
    ? 'uninitialized'
    : isVaultAwaitInit
      ? 'sealed'
      : status?.health_status || cluster.health_status;

  const progressSteps = isVault
    ? [
        { label: tr('配置已创建', 'Config Created'), done: true },
        { label: tr('部署并启动服务', 'Deploy & Start Service'), done: anyInstalled || initialized },
        { label: tr('初始化托管与健康就绪', 'Init Custody & Ready'), done: initialized && healthy },
      ]
    : [
        { label: tr('配置已创建', 'Config Created'), done: true },
        { label: tr('部署与 ACL 初始化', 'Deploy & Init ACL'), done: initialized },
        { label: tr('集群健康就绪', 'Cluster Healthy'), done: initialized && healthy },
      ];


  return {
    product,
    cluster,
    status,
    clusterNodes,
    isAdmin,
    deployVer,
    setDeployVer,
    upVer,
    setUpVer,
    proxyEnabled,
    confirmSwap,
    setConfirmSwap,
    drainClients,
    setDrainClients,
    onDeploy,
    onInitVault,
    onUpgrade,
    onRenewCerts,
    onRotateCA,
    onRotateGossip,
    onDoctor,
    onReconcile,
    onRevealRootToken,
    onOpenWebUI,
    onUninstall,
    onOpenJoin,
    onOpenLogs,
    onCheckGate,
    onRestartNode,
    onRemoveNode,
    onOpenClusterSettings,
    onConfigureNode,
    nodeConfigs,
    onError,
    quickActions,
    section,
    onOpenStatusTab,
    opsSubTab,
    onOpsSubTabChange,
    clusterSettingsPanel,
    clusterProxyPanel,
    onOpenConfigTab,
    onRenamed,
    availableVersions,
    setAvailableVersions,
    loadingVersions,
    setLoadingVersions,
    busyKey,
    setBusyKey,
    removeTarget,
    setRemoveTarget,
    forceRemove,
    setForceRemove,
    showCACert,
    setShowCACert,
    credentialsClusterID,
    setCredentialsClusterID,
    volumesNode,
    setVolumesNode,
    addrOpen,
    setAddrOpen,
    renameOpen,
    setRenameOpen,
    renameValue,
    setRenameValue,
    renameBusy,
    setRenameBusy,
    renameErr,
    setRenameErr,
    showStatusSection,
    showOpsSection,
    hasClusterConfigTab,
    hasClusterProxyTab,
    hasOpsSubTabs,
    showOpsConfigView,
    showOpsProxyView,
    showOpsSubPanel,
    openClusterConfig,
    askConfirm,
    toast,
    busyRef,
    activeTask,
    lastTask,
    lastFailed,
    runBusy,
    openRename,
    submitRename,
    fetchVersions,
    clusterVersion,
    isVault,
    isNomad,
    isConsul,
    serverCount,
    clientCount,
    initState,
    needsDeploy,
    initialized,
    healthy,
    anyInstalled,
    isNotDeployed,
    needsRedeploy,
    isVaultAwaitInit,
    blocked,
    productName,
    isSingleMode,
    versionPicker,
    proxyOption,
    headerStatusValue,
    progressSteps,
    locale,
    tr,
    tasks,
    openTask,
  };
}

export type ClusterOpsState = ReturnType<typeof useClusterOps>;
