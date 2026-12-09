import { jobMaintenanceRisks } from '../lib/jobMaintenance';
import { DockerBatchProgress, type DockerBatch } from '../components/DockerBatchProgress';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Container,
  Database,
  Download,
  HardDrive,
  Layers,
  RefreshCw,
  Search,
  Server as ServerIcon,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiGet, apiPost, apiPut, openSSE } from '../lib/api';
import { isTaskActiveStatus } from '../lib/actionLabels';
import {
  buildDockerVolumeExportDownloadPath,
  buildDockerVolumeExportTicketPath,
} from '../lib/volumeTransfer';
import {
  formatDockerBytes,
  formatDockerPortMapping,
  imageTargetRef,
  imageUsageStatus,
  isDanglingImage,
  isImageCleanupSelectable,
  isContainerSelectable,
  isVolumeSelectable,
  summarizeImages,
  summarizeSelectedImages,
  summarizeVolumes,
  volumeLinksHint,
  type ImageUsageKind,
  type InspectImage,
  type InspectResult,
} from '../lib/dockerInspect';
import { buildTabSearchParams, resolveTabParam } from '../lib/selectionMemory';
import { dockerHostPath, dockerMatrixPath, legacyDockerHostPath, type DockerHostTab } from '../lib/dockerNavigation';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useOpsDrawer } from '../lib/opsDrawer';
import { useConfirm } from '../components/ConfirmDialog';
import {
  formatExtraDaemonJSONError,
  parseExtraDaemonJSON,
} from '../lib/dockerConfig';
import {
  DockerDaemonConfigFields,
  DockerManagePanel,
  buildDockerConfigPayload,
  dockerConfigDraftFrom,
  dockerModeLabelOf,
  dockerStatusLabelOf,
  emptyDockerConfigDraft,
  type DockerConfigDraft,
} from '../components/DockerManageModal';
import { HostIdentityLink } from '../components/HostIdentityLink';
import { VolumeExportModal } from '../components/VolumeExportModal';
import { VolumeImportModal } from '../components/VolumeImportModal';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorAlert,
  InfoTip,
  Input,
  LoadingState,
  PageHeader,
  PasswordConfirmModal,
  SectionTabs,
  Select,
  StatusBadge,
  Switch,
} from '../components/UI';

type DockerTab = 'hosts' | 'clusters' | DockerHostTab;
type DiskDetails = 'images' | 'containers' | 'local-volumes' | 'build-cache';

interface CleanupPlan {
  nodeId: string;
  nodeName: string;
  images: string[];
  containers: string[];
  volumes: string[];
  buildCache: boolean;
  description: string;
}

interface CleanupResult {
  kind: string;
  status: string;
  target: string;
  reason: string;
}

interface UpgradePlanItem {
  node_id: string;
  node: string;
  mode: string;
  current_version: string;
  action: 'upgrade' | 'skip';
  kind?: 'in_place' | 'drain';
  reason: string;
}

interface UpgradePlan {
  target_version: string;
  items: UpgradePlanItem[];
}

export function DockerPage() {
  const { nodeId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const legacyPath = !nodeId ? legacyDockerHostPath(searchParams) : null;
  if (legacyPath) return <Navigate to={legacyPath} replace />;

  // 主机变化时隔离表单、巡检结果与清理选择，避免跨主机复用状态。
  return <DockerRuntimePage key={nodeId} nodeId={nodeId} />;
}

function DockerRuntimePage({ nodeId }: { nodeId: string }) {
  const { isAdmin, user } = useAuth();
  const batchKey = `nd_docker_batch:${user?.id || "anonymous"}`;
  const [installBatch, setInstallBatch] = useState<DockerBatch | null>(() => {
    try {
      const batch = JSON.parse(sessionStorage.getItem(batchKey) || "null");
      return batch && Array.isArray(batch.items) && batch.items.length > 0 && batch.items.every((item: any) =>
        item && typeof item.node_id === 'string' && typeof item.node_name === 'string' &&
        (item.task_id === undefined || typeof item.task_id === 'string') &&
        (item.error === undefined || typeof item.error === 'string')) &&
        (batch.version === undefined || typeof batch.version === 'string') ? batch : null;
    } catch { return null; }
  });
  const saveInstallBatch = (batch: DockerBatch | null) => {
    setInstallBatch(batch);
    try { batch ? sessionStorage.setItem(batchKey, JSON.stringify(batch)) : sessionStorage.removeItem(batchKey); } catch { /* 浏览器可能禁用存储。 */ }
  };
  const { locale, tr } = useI18n();
  const { openTask, tasks, refreshTasks } = useOpsDrawer();
  const askConfirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const tab: DockerTab = nodeId
    ? resolveTabParam(searchParams, isAdmin ? (['overview', 'inspect', 'config', 'proxy'] as const) : (['overview', 'inspect'] as const), 'overview')
    : resolveTabParam(searchParams, ['hosts', 'clusters'] as const, 'hosts');
  const [nodes, setNodes] = useState<any[]>([]);
  const [clusters, setClusters] = useState<any[]>([]);
  const [settings, setSettings] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  // Host matrix filters & per-host config selection
  const hostQuery = searchParams.get('q') || '';
  const modeParam = searchParams.get('mode') || '';
  const modeFilter = ['managed', 'external', 'absent'].includes(modeParam) ? modeParam : 'all';
  const [syncProxyBusy, setSyncProxyBusy] = useState(false);

  // Runtime inspector & prune
  const [inspectData, setInspectData] = useState<InspectResult | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectErr, setInspectErr] = useState('');
  // 四类磁盘详情共用一个展开项，切换时保留各类资源的清理选择。
  const [diskDetail, setDiskDetail] = useState<DiskDetails | null>(null);
  const [pruneOpts, setPruneOpts] = useState({
    build_cache: false,
  });
  const [selectedImageRefs, setSelectedImageRefs] = useState<Set<string>>(() => new Set());
  const [imageFilter, setImageFilter] = useState<'all' | 'cleanable' | 'dangling'>('all');
  const [imageQuery, setImageQuery] = useState('');
  const [pruneBusy, setPruneBusy] = useState(false);
  const lastInspectNodeRef = useRef<string>('');
  const [selectedContainerIDs, setSelectedContainerIDs] = useState<Set<string>>(() => new Set());
  const [selectedVolumeNames, setSelectedVolumeNames] = useState<Set<string>>(() => new Set());
  const [pendingPrune, setPendingPrune] = useState<CleanupPlan | null>(null);
  const [pruneTask, setPruneTask] = useState<{ id: string; nodeId: string } | null>(null);
  const [lastCleanup, setLastCleanup] = useState<{ id: string; nodeId: string; status: string; results: CleanupResult[]; error?: string } | null>(null);
  const [exportVolumeTarget, setExportVolumeTarget] = useState<{ name: string; mountpoint?: string; size?: string; runningContainers: string[] } | null>(null);
  const [importVolumeTarget, setImportVolumeTarget] = useState<{ name: string; allowEditName: boolean; mountpoint?: string; nonEmpty: boolean; runningContainers: string[] } | null>(null);
  const [volumeImportTask, setVolumeImportTask] = useState<{ id: string; nodeId: string } | null>(null);
  const activeNodeRef = useRef(nodeId);
  activeNodeRef.current = nodeId;

  // Cluster policy & rolling upgrade
  const queryCluster = searchParams.get('cluster') || '';
  const [selectedClusterId, setSelectedClusterId] = useState<string>(() => queryCluster);
  useEffect(() => {
    if (queryCluster) setSelectedClusterId(queryCluster);
  }, [queryCluster]);
  const [upgradeTargetVer, setUpgradeTargetVer] = useState('');
  const [upgradePlan, setUpgradePlan] = useState<UpgradePlan | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [upgradeBusy, setUpgradeBusy] = useState(false);
  const [upgradeDrain, setUpgradeDrain] = useState(true);
  const [upgradeConfirm, setUpgradeConfirm] = useState(false);
  const [upgradeAllowInt, setUpgradeAllowInt] = useState(false);

  const [clusterDefaultVer, setClusterDefaultVer] = useState('');
  const [clusterAutoInstall, setClusterAutoInstall] = useState(false);
  const [clusterCfg, setClusterCfg] = useState<DockerConfigDraft>(emptyDockerConfigDraft);
  const [defaultsBusy, setDefaultsBusy] = useState(false);

  const nomadClusters = useMemo(() => clusters.filter((c) => c.type === 'nomad'), [clusters]);
  const selectedCluster = useMemo(
    () => nomadClusters.find((c) => c.id === selectedClusterId) || nomadClusters[0] || null,
    [nomadClusters, selectedClusterId],
  );
  const selectedHost = useMemo(
    () => nodes.find((n) => n.id === nodeId) || null,
    [nodes, nodeId],
  );

  const switchTab = (next: DockerTab, extra?: Record<string, string>) => {
    if (next === 'hosts' || next === 'clusters') {
      const params = buildTabSearchParams(searchParams, next, 'hosts', { deleteKeys: ['node'], extra });
      navigate({ pathname: '/docker', search: params.toString() });
    } else {
      const targetNodeId = extra?.node || nodeId;
      if (targetNodeId) navigate(dockerHostPath(targetNodeId, next, searchParams));
    }
  };

  const updateHostFilter = (key: 'q' | 'mode', value: string) => {
    const params = new URLSearchParams(searchParams);
    if (value && (key !== 'mode' || value !== 'all')) params.set(key, value);
    else params.delete(key);
    setSearchParams(params, { replace: true });
  };

  const load = useCallback(async () => {
    setErr('');
    try {
      const [nRes, cRes, sRes] = await Promise.all([
        apiGet('/api/v1/nodes'),
        apiGet('/api/v1/clusters'),
        apiGet('/api/v1/settings'),
      ]);
      const nextNodes = nRes.nodes || [];
      const nextClusters = (cRes.clusters || []).filter((c: any) => c.type === 'nomad');
      const nextSettings = sRes.settings || {};
      setNodes(nextNodes);
      setClusters(cRes.clusters || []);
      setSettings(nextSettings);

      setSelectedClusterId((cur) => {
        if (cur && nextClusters.some((c: any) => c.id === cur)) return cur;
        return nextClusters[0]?.id || '';
      });

      setUpgradeTargetVer((cur) => cur || nextSettings['defaults.docker_version'] || '');
    } catch (ex: any) {
      setErr(ex?.message || tr('加载容器运行时状态失败', 'Failed to load container runtime state'));
    } finally {
      setLoading(false);
    }
  }, [tr]);

  useEffect(() => {
    void load();
  }, [load]);

  // 集群内各 Client 的 Docker 安装与配置同步状态（模板保存后据此提示下发或补装）。
  const [clusterDockerHosts, setClusterDockerHosts] = useState<
    Array<{ node_id: string; node: string; mode: string; version: string; config_state: string }>
  >([]);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncDrain, setSyncDrain] = useState(true);
  const loadClusterDockerHosts = useCallback(async () => {
    if (!selectedCluster?.id) {
      setClusterDockerHosts([]);
      return;
    }
    try {
      const r = await apiGet(`/api/v1/clusters/${selectedCluster.id}/docker/status`);
      setClusterDockerHosts(r.hosts || []);
    } catch {
      setClusterDockerHosts([]);
    }
  }, [selectedCluster?.id]);
  useEffect(() => {
    void loadClusterDockerHosts();
  }, [loadClusterDockerHosts, selectedCluster?.settings]);
  const refreshCompletedBatch = useCallback(() => {
    void load();
    void loadClusterDockerHosts();
  }, [load, loadClusterDockerHosts]);
  const [batchSelected, setBatchSelected] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const handleBatchInstall = async () => {
    if (batchSelected.length === 0 || batchBusy) return;
    const ok = await askConfirm(
      tr(
        `将为选中的 ${batchSelected.length} 台主机安装 Docker（版本按各主机所属集群的默认版本，未设置时安装仓库最新版），各主机并行执行。确认继续？`,
        `Install Docker on ${batchSelected.length} selected host(s) in parallel (cluster default version, or the newest). Continue?`,
      ),
      { title: tr('批量安装 Docker', 'Batch Install Docker'), confirmText: tr('开始安装', 'Install') },
    );
    if (!ok) return;
    setBatchBusy(true);
    setErr('');
    try {
      const res = await apiPost('/api/v1/docker/install-batch', { node_ids: batchSelected });
      const results: Array<{ node_id: string; task_id?: string; error?: string }> = res?.results || [];
      const started = results.filter((r) => r.task_id);
      const failed = results.filter((r) => r.error);
      saveInstallBatch({ items: results.map((item) => ({ ...item, node_name: nodes.find((node: any) => node.id === item.node_id)?.name || item.node_id })) });
      if (started.length) toast.success(tr(`已提交 ${started.length} 台主机的 Docker 安装任务，可在「后台任务」中查看全部进度`, `Started ${started.length} install task(s); see Background Tasks`));
      if (failed.length) setErr(failed.map((f) => `${nodes.find((n: any) => n.id === f.node_id)?.name || f.node_id}：${f.error}`).join('；'));
      setBatchSelected([]);
      void load();
    } catch (ex: any) {
      setErr(ex?.message || tr('批量安装 Docker 失败', 'Batch install failed'));
    } finally {
      setBatchBusy(false);
    }
  };
  const pendingDockerHosts = clusterDockerHosts.filter((h) => h.config_state === 'pending' || h.config_state === 'unknown');
  const absentDockerHosts = clusterDockerHosts.filter((h) => h.mode === 'absent');

  const confirmMaintenanceRisks = async () => {
    if (!selectedCluster) return false;
    try {
      const response = await apiGet(`/api/v1/nomad/${selectedCluster.id}/jobs?namespace=*`);
      const activeJobs = (response.jobs || []).filter((job: any) => !job.stop && job.status !== 'dead');
      const risks: string[] = [];
      // 限制并发请求，完整读取每个 Job 后再允许进入维护确认。
      for (let offset = 0; offset < activeJobs.length; offset += 6) {
        const details = await Promise.all(activeJobs.slice(offset, offset + 6).map((job: any) => apiGet(`/api/v1/nomad/${selectedCluster.id}/namespaces/${encodeURIComponent(job.namespace || 'default')}/jobs/${encodeURIComponent(job.id)}`)));
        for (const detail of details) risks.push(...jobMaintenanceRisks(detail, locale === 'en'));
      }
      if (!risks.length) return true;
      return await askConfirm(tr('以下为集群内运行 Job 的维护风险。任务重新运行不能证明数据和连接恢复；请核对备份及目标节点存储后继续。\n\n', 'Running Jobs have the following maintenance risks. A running allocation does not prove data or connection recovery. Verify backups and destination storage before continuing.\n\n') + risks.join('\n\n'), {
        title: tr('维护前工作负载风险', 'Workload maintenance risks'),
        confirmText: tr('已核对，继续选择维护方案', 'Reviewed; continue'),
        danger: true,
      });
    } catch (ex: any) {
      setErr(tr('维护风险检查失败，请重试：', 'Maintenance risk check failed; retry: ') + ex.message);
      return false;
    }
  };

  const handleApplyClusterDocker = async () => {
    if (!selectedCluster || syncBusy) return;
    if (!(await confirmMaintenanceRisks())) return;
    const ok = await askConfirm(
      tr(
        syncDrain
          ? `将按集群模板逐台下发 ${pendingDockerHosts.length} 台主机的 daemon.json：每台先疏散工作负载、重启 Docker、等待 Nomad Docker 驱动恢复健康后恢复调度，再处理下一台。确认继续？`
          : `将按集群模板逐台下发 ${pendingDockerHosts.length} 台主机的 daemon.json。未勾选疏散：Docker 重启时 Nomad 会原地重启这些主机上的容器任务，单副本服务会短暂中断。确认继续？`,
        syncDrain
          ? `Apply daemon.json on ${pendingDockerHosts.length} host(s) one at a time, draining each first. Continue?`
          : `Apply daemon.json on ${pendingDockerHosts.length} host(s) without draining; containers on each host restart. Continue?`,
      ),
      { title: tr('下发 Docker 配置', 'Apply Docker Config'), confirmText: tr('开始下发', 'Apply') },
    );
    if (!ok) return;
    setSyncBusy(true);
    setErr('');
    try {
      const res = await apiPost(`/api/v1/clusters/${selectedCluster.id}/docker/apply`, { drain: syncDrain });
      if (res?.task?.id) openTask(res.task.id, tr(`下发 Docker 配置：${selectedCluster.name}`, `Apply Docker Config: ${selectedCluster.name}`));
    } catch (ex: any) {
      setErr(ex?.message || tr('下发 Docker 配置失败', 'Failed to apply Docker config'));
    } finally {
      setSyncBusy(false);
    }
  };

  const handleInstallMissingDocker = async () => {
    if (!selectedCluster || syncBusy || absentDockerHosts.length === 0) return;
    setSyncBusy(true);
    setErr('');
    try {
      const res = await apiPost('/api/v1/docker/install-batch', {
        node_ids: absentDockerHosts.map((h) => h.node_id),
        version: clusterDefaultVer.trim(),
      });
      const results: Array<{ node_id: string; task_id?: string; error?: string }> = res?.results || [];
      const failed = results.filter((r) => r.error);
      const started = results.filter((r) => r.task_id);
      saveInstallBatch({ version: clusterDefaultVer.trim(), items: results.map((item) => ({ ...item, node_name: clusterDockerHosts.find((host) => host.node_id === item.node_id)?.node || item.node_id })) });
      if (started.length) toast.success(tr(`已提交 ${started.length} 台主机的 Docker 安装任务`, `Started Docker install on ${started.length} host(s)`));
      if (failed.length) setErr(failed.map((f) => `${clusterDockerHosts.find((h) => h.node_id === f.node_id)?.node || f.node_id}：${f.error}`).join('；'));
    } catch (ex: any) {
      setErr(ex?.message || tr('批量安装 Docker 失败', 'Failed to install Docker'));
    } finally {
      setSyncBusy(false);
    }
  };

  // Sync cluster defaults form when selected cluster changes
  useEffect(() => {
    if (!selectedCluster) return;
    const dd = selectedCluster.settings?.docker_defaults || {};
    setClusterDefaultVer(dd.version || '');
    setClusterAutoInstall(Boolean(dd.auto_install));
    setClusterCfg(dockerConfigDraftFrom(dd, Boolean(dd.pull_proxy?.password_set)));
    setUpgradePlan(null);
    if (!upgradeTargetVer) {
      setUpgradeTargetVer(dd.version || settings['defaults.docker_version'] || '');
    }
  }, [selectedCluster?.id, selectedCluster?.settings]);

  const runInspect = useCallback(
    async (targetNodeId: string) => {
      if (!targetNodeId) return;
      setInspectErr('');
      setInspectLoading(true);
      try {
        const res = await apiGet(`/api/v1/nodes/${targetNodeId}/docker/inspect`);
        const next: InspectResult | null = res.inspect || null;
        const imgs = next?.images || [];
        const isSameNodeRefresh = lastInspectNodeRef.current === targetNodeId;
        if (activeNodeRef.current !== targetNodeId) return;

        lastInspectNodeRef.current = next?.node_id || targetNodeId;
        setInspectData(next);
        setSelectedImageRefs((cur) => {
          if (!isSameNodeRefresh) return new Set();
          const validRefs = new Set(imgs.map(imageTargetRef));
          return new Set(Array.from(cur).filter((ref) => validRefs.has(ref)));
        });
        setSelectedContainerIDs((cur) => new Set(isSameNodeRefresh
          ? (next?.containers || []).filter((c) => cur.has(c.id) && isContainerSelectable(c)).map((c) => c.id)
          : []));
        setSelectedVolumeNames((cur) => new Set(isSameNodeRefresh
          ? (next?.volumes || []).filter((v) => cur.has(v.name) && isVolumeSelectable(v)).map((v) => v.name)
          : []));
        if (!isSameNodeRefresh) {
          setDiskDetail(null);
          setImageFilter('all');
          setPruneOpts({ build_cache: false });
          setPendingPrune(null);
          setLastCleanup(null);
          setImageQuery('');
        }
      } catch (ex: any) {
        if (activeNodeRef.current !== targetNodeId) return;
        setInspectErr(ex?.message || tr('采集宿主机 Docker 运行时状态失败', 'Failed to inspect host Docker runtime'));
        setInspectData(null);
      } finally {
        if (activeNodeRef.current === targetNodeId) setInspectLoading(false);
      }
    },
    [tr],
  );

  // Auto-inspect when switching into inspect tab for an installed node
  useEffect(() => {
    if (tab !== 'inspect' || !selectedHost || !selectedHost.docker_mode || selectedHost.docker_mode === 'absent') return;
    if (inspectData?.node_id === nodeId) return;
    void runInspect(nodeId);
  }, [tab, nodeId, selectedHost, inspectData?.node_id, runInspect]);

  useEffect(() => {
    if (!volumeImportTask) return;
    let active = true;
    const { id: taskId, nodeId: targetNodeId } = volumeImportTask;
    const finish = () => {
      if (!active) return;
      setVolumeImportTask(null);
      if (activeNodeRef.current === targetNodeId) {
        void runInspect(targetNodeId);
      }
    };
    const stop = openSSE(`/api/v1/operations/${taskId}/stream`, {
      onEvent: (ev, data) => {
        if (!active) return;
        if (ev === 'done' && data) {
          stop();
          finish();
        }
      },
    });
    const timer = window.setInterval(() => {
      void apiGet<{ operation?: { status?: string } }>(`/api/v1/operations/${taskId}`)
        .then((res) => {
          const st = res.operation?.status || '';
          if (st && !isTaskActiveStatus(st)) {
            window.clearInterval(timer);
            stop();
            finish();
          }
        })
        .catch(() => {});
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
      stop();
    };
  }, [volumeImportTask, runInspect]);

  const runningVolumeContainers = useCallback(
    (volContainers?: string[]) => {
      if (!volContainers || volContainers.length === 0) return [];
      const runningNames = new Set(
        (inspectData?.containers || [])
          .filter((c) => {
            const st = String(c.state || '').toLowerCase();
            return st === 'running' || st === 'restarting' || st === 'paused';
          })
          .map((c) => c.name || c.id),
      );
      return volContainers.filter((name) => runningNames.has(name));
    },
    [inspectData?.containers],
  );

  const stats = useMemo(() => {
    const total = nodes.length;
    const online = nodes.filter((n) => n.status === 'online').length;
    const managed = nodes.filter((n) => n.docker_mode === 'managed').length;
    const external = nodes.filter((n) => n.docker_mode === 'external').length;
    const absent = nodes.filter((n) => !n.docker_mode || n.docker_mode === 'absent').length;
    const running = nodes.filter((n) => n.docker_status === 'running' || n.docker_status === 'active').length;
    const verCounts = new Map<string, number>();
    for (const n of nodes) {
      if (n.docker_version) {
        verCounts.set(n.docker_version, (verCounts.get(n.docker_version) || 0) + 1);
      }
    }
    const topVersions = Array.from(verCounts.entries()).sort((a, b) => b[1] - a[1]);
    return { total, online, managed, external, absent, running, verCount: verCounts.size, topVersion: topVersions[0]?.[0] || '-' };
  }, [nodes]);

  const filteredNodes = useMemo(() => {
    const q = hostQuery.trim().toLowerCase();
    return nodes.filter((n) => {
      const mode = n.docker_mode || 'absent';
      if (modeFilter !== 'all' && mode !== modeFilter) return false;
      if (!q) return true;
      return (
        String(n.name || '').toLowerCase().includes(q) ||
        String(n.host || '').toLowerCase().includes(q) ||
        String(n.docker_version || '').toLowerCase().includes(q)
      );
    });
  }, [nodes, hostQuery, modeFilter]);

  const selectableHosts = useMemo(
    () => filteredNodes.filter((n) => !n.docker_mode || n.docker_mode === 'absent'),
    [filteredNodes],
  );
  // 当前列表没有待安装主机时，隐藏批量安装勾选列。
  const showBatchSelection = isAdmin && selectableHosts.length > 0;

  const handleSyncPullProxy = async () => {
    if (syncProxyBusy) return;
    const confirmed = await askConfirm(
      tr(
        '将向所有沿用系统代理的 Docker 宿主机重新下发拉取代理配置并重启 Docker 守护进程（托管容器保持 live-restore）。确认继续？',
        'Reapply the system pull proxy configuration to all Docker hosts inheriting system proxy and restart Docker daemons (live-restore keeps managed containers running). Continue?',
      ),
      {
        title: tr('同步全局拉取代理', 'Sync Global Pull Proxy'),
        confirmText: tr('立即同步', 'Sync Now'),
      },
    );
    if (!confirmed) return;
    setSyncProxyBusy(true);
    try {
      const res = await apiPost('/api/v1/settings/proxy/sync-docker', {});
      const count = Number(res?.count || 0);
      if (count > 0) {
        toast.success(tr(`已向 ${count} 台 Docker 主机下发代理同步任务`, `Submitted proxy sync tasks to ${count} Docker host(s)`));
        if (Array.isArray(res?.task_ids) && res.task_ids[0]) {
          openTask(res.task_ids[0], tr('同步 Docker 全局拉取代理', 'Sync Docker Pull Proxy'));
        }
      } else {
        toast.info(tr('没有需要同步的主机（所有主机已处于最新配置或使用自定义/直连策略）', 'No hosts needed proxy sync'));
      }
    } catch (ex: any) {
      toast.error(ex?.message || tr('同步拉取代理失败', 'Failed to sync pull proxy'));
    } finally {
      setSyncProxyBusy(false);
    }
  };

  const inspectImages = inspectData?.images || [];
  const inspectVolumes = inspectData?.volumes || [];

  const selectedContainers = useMemo(
    () => (inspectData?.containers || []).filter((c) => selectedContainerIDs.has(c.id) && isContainerSelectable(c)),
    [inspectData?.containers, selectedContainerIDs],
  );
  const selectedVolumes = useMemo(
    () => inspectVolumes.filter((v) => selectedVolumeNames.has(v.name) && isVolumeSelectable(v)),
    [inspectVolumes, selectedVolumeNames],
  );
  const cleanupLocked = pruneBusy || !!pruneTask || !!pendingPrune || inspectLoading || !!inspectData?.inspect_error;
  const imageSelectable = (img: InspectImage) => isImageCleanupSelectable(img, selectedContainers);

  // 取消容器选择后，同时取消依赖这些容器的镜像选择。
  useEffect(() => {
    const refs = new Set(inspectImages.filter((img) => isImageCleanupSelectable(img, selectedContainers)).map(imageTargetRef));
    setSelectedImageRefs((cur) => {
      const next = new Set([...cur].filter((ref) => refs.has(ref)));
      return next.size === cur.size ? cur : next;
    });
  }, [inspectData?.images, selectedContainers]);

  useEffect(() => {
    if (!pruneTask) return;
    const task = tasks.find((t) => t.id === pruneTask.id);
    if (!task || ['pending', 'running', 'scheduled'].includes(task.status)) return;
    setPruneTask(null);
    if (activeNodeRef.current === pruneTask.nodeId) {
      setSelectedImageRefs(new Set());
      setSelectedContainerIDs(new Set());
      setSelectedVolumeNames(new Set());
      setPruneOpts({ build_cache: false });
      void runInspect(pruneTask.nodeId);
      setLastCleanup({ ...pruneTask, status: task.status, results: [], error: task.error_message });
      void apiGet(`/api/v1/operations/${pruneTask.id}`).then((res) => {
        if (activeNodeRef.current === pruneTask.nodeId) setLastCleanup({ ...pruneTask, status: task.status, results: res.operation?.intent?.cleanup_results || [], error: res.operation?.error_message });
      }).catch(() => {});
    }
  }, [tasks, pruneTask, runInspect]);

  const allImagesSummary = useMemo(() => summarizeImages(inspectImages), [inspectImages]);
  const selectedImagesSummary = useMemo(
    () => summarizeSelectedImages(inspectImages, selectedImageRefs),
    [inspectImages, selectedImageRefs],
  );
  const danglingImages = useMemo(
    () => inspectImages.filter((img) => isDanglingImage(img) && isImageCleanupSelectable(img, selectedContainers)),
    [inspectImages, selectedContainers],
  );
  const cleanableImages = useMemo(
    () => inspectImages.filter((img) => isImageCleanupSelectable(img, selectedContainers)),
    [inspectImages, selectedContainers],
  );
  const volumeSummary = useMemo(() => summarizeVolumes(inspectVolumes), [inspectVolumes]);

  const dfBuildCacheRow = useMemo(
    () => (inspectData?.disk_usage || []).find((r) => r.type.toLowerCase() === 'build cache'),
    [inspectData?.disk_usage],
  );
  const dfLocalVolumesRow = useMemo(
    () => (inspectData?.disk_usage || []).find((r) => r.type.toLowerCase() === 'local volumes'),
    [inspectData?.disk_usage],
  );

  const visibleImages = useMemo(() => {
    const q = imageQuery.trim().toLowerCase();
    return inspectImages.filter((img) => {
      if (imageFilter === 'cleanable' && !isImageCleanupSelectable(img, selectedContainers)) return false;
      if (imageFilter === 'dangling' && !isDanglingImage(img)) return false;
      if (!q) return true;
      return (
        img.repository.toLowerCase().includes(q) ||
        img.tag.toLowerCase().includes(q) ||
        img.id.toLowerCase().includes(q)
      );
    });
  }, [inspectImages, imageFilter, imageQuery, selectedContainers]);

  const visibleSelectableRefs = useMemo(
    () =>
      visibleImages
        .filter((img) => isImageCleanupSelectable(img, selectedContainers))
        .map((img) => imageTargetRef(img))
        .filter(Boolean),
    [visibleImages, selectedContainers],
  );

  const allVisibleSelectableChecked =
    visibleSelectableRefs.length > 0 && visibleSelectableRefs.every((ref) => selectedImageRefs.has(ref));

  const toggleImageRef = (ref: string, checked: boolean) => {
    if (!ref) return;
    setSelectedImageRefs((prev) => {
      const next = new Set(prev);
      if (checked) next.add(ref);
      else next.delete(ref);
      return next;
    });
  };

  const toggleAllVisibleImages = (checked: boolean) => {
    setSelectedImageRefs((prev) => {
      const next = new Set(prev);
      for (const ref of visibleSelectableRefs) {
        if (checked) next.add(ref);
        else next.delete(ref);
      }
      return next;
    });
  };

  const submitPrune = async (plan: CleanupPlan, password?: string) => {
    if (activeNodeRef.current !== plan.nodeId) throw new Error(tr('宿主机已切换，请重新选择资源', 'Host changed; select resources again'));
    setPruneBusy(true);
    try {
      const res = await apiPost(`/api/v1/nodes/${plan.nodeId}/docker/prune`, {
        images: plan.images,
        containers: plan.containers,
        volumes: plan.volumes,
        build_cache: plan.buildCache,
        ...(plan.volumes.length > 0 ? { current_password: password } : {}),
      });
      if (res?.task?.id) {
        setPruneTask({ id: res.task.id, nodeId: plan.nodeId });
        openTask(res.task.id, tr(`清理 Docker 资源：${plan.nodeName}`, `Prune Docker: ${plan.nodeName}`));
        void refreshTasks();
        toast.info(tr('已提交清理任务，任务日志分别记录成功、跳过和失败，完成后自动刷新。', 'Cleanup submitted. Logs report removed, skipped and failed items; usage refreshes on completion.'));
      }
    } finally {
      setPruneBusy(false);
    }
  };

  const handlePrune = async () => {
    if (!selectedHost || inspectData?.node_id !== nodeId || cleanupLocked) return;
    const images = selectedImagesSummary.targets.filter((ref) => inspectImages.some((img) => imageTargetRef(img) === ref && imageSelectable(img)));
    if (!images.length && !selectedContainers.length && !selectedVolumes.length && !pruneOpts.build_cache) return;
    const parts = [
      images.length ? tr(`${images.length} 个镜像`, `${images.length} image(s)`) : '',
      selectedContainers.length ? tr(`${selectedContainers.length} 个已停止容器`, `${selectedContainers.length} stopped container(s)`) : '',
      selectedVolumes.length ? tr(`${selectedVolumes.length} 个数据卷`, `${selectedVolumes.length} volume(s)`) : '',
      pruneOpts.build_cache ? tr('未使用的构建缓存', 'unused build cache') : '',
    ].filter(Boolean);
    const nomadContainers = selectedContainers.filter((c) => c.is_nomad_managed);
    const description = tr(`主机「${selectedHost.name}」：`, `Host "${selectedHost.name}": `) + parts.join('、')
      + (nomadContainers.length ? tr(`。包含 Nomad 容器 ${nomadContainers.map((c) => c.name).join('、')}，删除后其日志和可写层将丢失。`, `. Includes Nomad containers ${nomadContainers.map((c) => c.name).join(', ')}; their logs and writable layers will be lost.`) : '')
      + (selectedVolumes.length ? tr(`。删除以下数据卷后数据不可恢复，未关联容器不代表数据已无用：${selectedVolumes.map((v) => `${v.name} (${v.size})`).join('、')}。请输入当前登录 nomad-deck 账号的密码确认。`, `. Volume data cannot be recovered. Unlinked volumes may still contain useful data: ${selectedVolumes.map((v) => `${v.name} (${v.size})`).join(', ')}. Confirm with your current nomad-deck account password.`) : tr('。容器清理不删除关联数据卷。', '. Container cleanup preserves associated volumes.'));
    const plan: CleanupPlan = { nodeId, nodeName: selectedHost.name, images, containers: selectedContainers.map((c) => c.id), volumes: selectedVolumes.map((v) => v.name), buildCache: pruneOpts.build_cache, description };
    if (plan.volumes.length) {
      setPendingPrune(plan);
      return;
    }
    const confirmed = await askConfirm(description, { title: tr('确认清理 Docker 资源', 'Confirm Docker Cleanup'), confirmText: tr('开始清理', 'Start Cleanup'), danger: true });
    if (!confirmed) return;
    try {
      await submitPrune(plan);
    } catch (ex: any) {
      toast.error(ex?.message || tr('发起 Docker 清理失败', 'Failed to start Docker cleanup'));
    }
  };

  const handlePlanClusterUpgrade = async () => {
    if (!selectedCluster || !upgradeTargetVer.trim() || planBusy) return;
    setPlanBusy(true);
    setErr('');
    try {
      const res = await apiPost(`/api/v1/clusters/${selectedCluster.id}/docker/upgrade/plan`, {
        version: upgradeTargetVer.trim(),
      });
      setUpgradePlan(res.plan || null);
    } catch (ex: any) {
      setErr(ex?.message || tr('生成升级预演失败', 'Failed to generate upgrade plan'));
    } finally {
      setPlanBusy(false);
    }
  };

  const handleStartClusterUpgrade = async () => {
    if (!selectedCluster || !upgradeTargetVer.trim() || upgradeBusy) return;
    if (!(await confirmMaintenanceRisks())) return;
    const upgradeTargets = upgradePlan?.items?.filter((i) => i.action === 'upgrade').length;
    const confirmed = await askConfirm(
      tr(
        `将对集群「${selectedCluster.name}」内符合条件的托管 Docker Client 逐台滚动升级到 ${upgradeTargetVer.trim()}${upgradeTargets !== undefined ? `（预计 ${upgradeTargets} 台主机）` : ''}，任一节点失败将自动熔断。确认继续？`,
        `Roll out Docker ${upgradeTargetVer.trim()} across managed Client nodes in cluster "${selectedCluster.name}"${upgradeTargets !== undefined ? ` (${upgradeTargets} host(s))` : ''}, aborting on first failure. Continue?`,
      ),
      {
        title: tr('确认集群 Docker 滚动升级', 'Confirm Cluster Docker Rolling Upgrade'),
        confirmText: tr('开始滚动升级', 'Start Rolling Upgrade'),
      },
    );
    if (!confirmed) return;
    setUpgradeBusy(true);
    setErr('');
    try {
      const res = await apiPost(`/api/v1/clusters/${selectedCluster.id}/docker/upgrade`, {
        version: upgradeTargetVer.trim(),
        drain: upgradeDrain,
        confirm: upgradeConfirm,
        allow_interruption: upgradeAllowInt,
      });
      if (res?.task?.id) {
        openTask(res.task.id, tr(`集群滚动升级 Docker：${selectedCluster.name}`, `Cluster Docker Upgrade: ${selectedCluster.name}`));
        void load();
      }
    } catch (ex: any) {
      setErr(ex?.message || tr('发起集群 Docker 滚动升级失败', 'Failed to start cluster Docker upgrade'));
    } finally {
      setUpgradeBusy(false);
    }
  };

  const handleSaveClusterDefaults = async () => {
    if (!selectedCluster || defaultsBusy) return;
    const parsedExtra = parseExtraDaemonJSON(clusterCfg.extra_daemon_json);
    if (!parsedExtra.ok) {
      setErr(formatExtraDaemonJSONError(parsedExtra.error, tr));
      return;
    }
    setDefaultsBusy(true);
    setErr('');
    try {
      const cfgPayload = buildDockerConfigPayload(clusterCfg, { includeDataRoot: true });
      await apiPut(`/api/v1/clusters/${selectedCluster.id}/docker/defaults`, {
        version: clusterDefaultVer.trim(),
        auto_install: clusterAutoInstall,
        ...cfgPayload,
      });
      toast.success(tr(`已保存集群「${selectedCluster.name}」的 Docker 默认模板`, `Saved Docker defaults for "${selectedCluster.name}"`));
      await load();
      await loadClusterDockerHosts();
    } catch (ex: any) {
      setErr(ex?.message || tr('保存集群 Docker 默认配置失败', 'Failed to save cluster Docker defaults'));
    } finally {
      setDefaultsBusy(false);
    }
  };

  const normalizeText = (s?: string) => (s || '').trim();
  const configInSync =
    inspectData &&
    inspectData.mode !== 'absent' &&
    normalizeText(inspectData.actual_config) !== '' &&
    normalizeText(inspectData.actual_config) === normalizeText(inspectData.expected_config);

  const renderImageUsageBadge = (usage: ImageUsageKind) => {
    switch (usage) {
      case 'running': return <Badge tone="neutral">{tr('使用中', 'In use')}</Badge>;
      case 'stopped': return <Badge tone="amber">{tr('停止容器引用', 'Stopped ref.')}</Badge>;
      case 'dangling': return <Badge tone="amber">{tr('悬空', 'Dangling')}</Badge>;
      case 'unused': return <Badge tone="neutral">{tr('未使用', 'Unused')}</Badge>;
    }
  };

  const cleanupReasonLabel = (reason: string) => ({
    deleted: tr('已删除', 'Deleted'),
    pruned: tr('未使用缓存已清理', 'Unused cache pruned'),
    referenced: tr('执行时仍被容器引用', 'Still referenced at execution'),
    unsupported_driver: tr('仅支持 local 驱动卷', 'Only local driver volumes are supported'),
    active_or_unknown_state: tr('执行时容器处于活动或未知状态', 'Container was active or its state was unknown'),
    inspection_failed: tr('资源检查失败，未执行删除', 'Inspection failed; deletion was not attempted'),
    reference_check_failed: tr('引用检查失败，未执行删除', 'Reference check failed; deletion was not attempted'),
    remove_failed: tr('删除失败，请查看任务日志', 'Deletion failed; see task logs'),
    prune_failed: tr('缓存清理失败，请查看任务日志', 'Cache cleanup failed; see task logs'),
  } as Record<string, string>)[reason] || reason;

  const orphanContainers = useMemo(
    () => (inspectData?.containers || []).filter((c) => !c.is_nomad_managed),
    [inspectData?.containers],
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('容器运行时 (Docker)', 'Container Runtime (Docker)')}
        subtitle={nodeId ? tr('查看当前宿主机的 Docker 状态，管理配置、升级、巡检与资源清理。', 'View Docker status and manage configuration, upgrades, inspection and cleanup for this host.') : tr(
          '管理宿主机 Docker Engine、集群默认模板、滚动升级、磁盘空间与镜像缓存；容器工作负载编排与运行态请前往 Nomad Job 中心。',
          'Manage host Docker Engines, cluster default templates, rolling upgrades, disk usage, and image cache; manage container workloads in Nomad Job Center.',
        )}
        actions={
          <>
            <Link
              to="/jobs"
              className="inline-flex items-center gap-1.5 rounded-[10px] border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700/90 dark:bg-slate-800/90 dark:text-slate-200 dark:hover:bg-slate-700/90 transition"
            >
              <span>{tr('Nomad Job 中心', 'Nomad Job Center')}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            {isAdmin && !nodeId && (
              <Button loading={syncProxyBusy} disabled={nodes.length === 0} onClick={() => void handleSyncPullProxy()}>
                <RefreshCw className="h-4 w-4" />
                <span>{tr('同步全局拉取代理', 'Sync Pull Proxy')}</span>
              </Button>
            )}
            <Button onClick={() => void load()}>
              <RefreshCw className="h-4 w-4" />
              <span>{tr('刷新', 'Refresh')}</span>
            </Button>
          </>
        }
      />

      {installBatch && <DockerBatchProgress batch={installBatch} onChange={saveInstallBatch} onClose={() => saveInstallBatch(null)} onCompleted={refreshCompletedBatch} />}
      <ErrorAlert message={err} onClose={() => setErr('')} />

      {loading ? (
        <LoadingState label={tr('正在加载容器运行时数据...', 'Loading container runtime data...')} />
      ) : (
        <>
          {!nodeId && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-[#e3e8f1] bg-white px-4 py-3 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('Docker 就绪节点', 'Docker Ready Hosts')}</div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{stats.running}</span>
                <span className="text-xs text-slate-400">{tr(`/ ${stats.total} 台主机`, `/ ${stats.total} hosts`)}</span>
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                {tr(`在线主机 ${stats.online} 台`, `${stats.online} hosts online`)}
              </div>
            </div>
            <div className="rounded-xl border border-[#e3e8f1] bg-white px-4 py-3 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('托管分布', 'Management Mode')}</div>
              <div className="mt-1 flex flex-wrap items-baseline gap-2 text-xs">
                <span className="text-lg font-semibold tabular-nums text-indigo-600 dark:text-indigo-400">{stats.managed}</span>
                <span className="text-slate-500">{tr('托管', 'Managed')}</span>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span className="font-medium tabular-nums text-slate-700 dark:text-slate-300">{stats.external}</span>
                <span className="text-slate-500">{tr('外部', 'External')}</span>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span className="font-medium tabular-nums text-slate-700 dark:text-slate-300">{stats.absent}</span>
                <span className="text-slate-500">{tr('未装', 'Absent')}</span>
              </div>
            </div>
            <div className="rounded-xl border border-[#e3e8f1] bg-white px-4 py-3 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('版本一致性', 'Version Spread')}</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{stats.verCount}</span>
                <span className="text-xs text-slate-400">{tr('个版本', 'version(s)')}</span>
              </div>
              <div className="mt-1 truncate font-mono text-[11px] text-slate-500">
                {tr('主版本：', 'Primary: ')}{stats.topVersion}
              </div>
            </div>
            <div className="rounded-xl border border-[#e3e8f1] bg-white px-4 py-3 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('Nomad 集群策略', 'Nomad Clusters')}</div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{nomadClusters.length}</span>
                <span className="text-xs text-slate-400">{tr('个集群', 'cluster(s)')}</span>
              </div>
              <div className="mt-1 truncate font-mono text-[11px] text-slate-500">
                {tr('默认版本：', 'Default: ')}{settings['defaults.docker_version'] || tr('仓库最新版', 'Latest')}
              </div>
            </div>
          </div>
          )}

          <SectionTabs
            tabs={[
              { id: 'hosts', label: tr('宿主机矩阵', 'Host Engines'), badge: nodes.length },
              {
                id: 'clusters',
                label: tr('集群策略与滚动升级', 'Cluster Policy & Upgrade'),
                badge: nomadClusters.length,
                tip: tr('配置 Nomad 集群级 Docker 默认模板，以及按序疏散升级集群内托管节点。', 'Configure Nomad cluster Docker default templates and run rolling upgrades across managed Clients.'),
              },
            ]}
            active={nodeId ? 'hosts' : tab}
            onChange={(id) => switchTab(id as DockerTab)}
          />

          {nodeId && (
            <>
              <nav aria-label={tr('宿主机详情导航', 'Host Detail Navigation')} className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <Link to={dockerMatrixPath(searchParams)} className="inline-flex items-center gap-1.5 text-indigo-600 hover:underline dark:text-indigo-400">
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  {tr('返回宿主机矩阵', 'Back to Host Matrix')}
                </Link>
                <span aria-hidden="true">/</span>
                <span aria-current="page">{selectedHost?.name || nodeId}</span>
              </nav>
              {selectedHost ? (
                <div className="space-y-4 rounded-2xl border border-[#e3e8f1] bg-white p-5 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold text-slate-900 dark:text-slate-100">
                        <ServerIcon className="h-5 w-5 shrink-0 text-indigo-500" aria-hidden="true" />
                        <span className="break-all">{selectedHost.name}</span>
                        {selectedHost.is_control_plane_host && (
                          <Badge tone={selectedHost.control_plane_in_docker ? 'amber' : 'neutral'}>{tr('控制面同机', 'Control Plane Host')}</Badge>
                        )}
                      </h2>
                      <div className="mt-1 break-all font-mono text-xs text-slate-500 dark:text-slate-400">
                        {selectedHost.ssh_user}@{selectedHost.host}:{selectedHost.ssh_port}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge value={selectedHost.status || 'unknown'} />
                      <Badge tone={selectedHost.docker_mode === 'managed' ? 'blue' : selectedHost.docker_mode === 'external' ? 'amber' : 'neutral'}>
                        {dockerModeLabelOf(selectedHost.docker_mode || 'absent', locale)}
                      </Badge>
                      {selectedHost.docker_mode && selectedHost.docker_mode !== 'absent' && <StatusBadge value={selectedHost.docker_status || 'unknown'} />}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <span>Docker <span className="font-mono text-slate-800 dark:text-slate-200">{selectedHost.docker_version || '-'}</span></span>
                    <span>{selectedHost.os_info || tr('系统信息待探测', 'OS Not Probed')}</span>
                    <span className="font-mono">{selectedHost.arch || '-'}</span>
                  </div>
                  <SectionTabs
                    variant="underline"
                    tabs={[
                      { id: 'overview', label: tr('概览', 'Overview') },
                      { id: 'inspect', label: tr('巡检与清理', 'Inspect & Prune') },
                      ...(isAdmin
                        ? [
                            { id: 'config', label: tr('配置与升级', 'Config & Upgrade') },
                            { id: 'proxy', label: tr('镜像拉取代理', 'Pull Proxy') },
                          ]
                        : []),
                    ]}
                    active={tab}
                    onChange={(id) => switchTab(id as DockerHostTab)}
                  />
                </div>
              ) : (
                <Card>
                  <EmptyState
                    title={tr('未找到该宿主机', 'Host Not Found')}
                    description={err || tr('该宿主机可能已被移除，请返回矩阵选择现有主机。', 'This host may have been removed. Return to the matrix and select an existing host.')}
                    action={<Button onClick={() => navigate(dockerMatrixPath(searchParams))}>{tr('返回宿主机矩阵', 'Back to Host Matrix')}</Button>}
                  />
                </Card>
              )}
            </>
          )}

          {nodeId && selectedHost && tab === 'overview' && (
            <div>
              <Card title={tr('引擎与宿主机信息', 'Engine & Host Information')}>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-3 text-xs">
                  <dt className="text-slate-500">{tr('Docker 版本', 'Docker Version')}</dt>
                  <dd className="m-0 break-all font-mono text-slate-800 dark:text-slate-200">{selectedHost.docker_version || '-'}</dd>
                  <dt className="text-slate-500">{tr('管理模式', 'Management Mode')}</dt>
                  <dd className="m-0 text-slate-800 dark:text-slate-200">{dockerModeLabelOf(selectedHost.docker_mode || 'absent', locale)}</dd>
                  <dt className="text-slate-500">{tr('引擎状态', 'Engine Status')}</dt>
                  <dd className="m-0 text-slate-800 dark:text-slate-200">{!selectedHost.docker_mode || selectedHost.docker_mode === 'absent' ? tr('未安装', 'Not Installed') : dockerStatusLabelOf(selectedHost.docker_status, locale) || tr('待探测', 'Pending Probe')}</dd>
                  <dt className="text-slate-500">{tr('系统环境', 'Operating System')}</dt>
                  <dd className="m-0 break-words text-slate-800 dark:text-slate-200">{selectedHost.os_info || '-'}</dd>
                  <dt className="text-slate-500">{tr('架构 / 包管理器', 'Architecture / Package Manager')}</dt>
                  <dd className="m-0 break-all font-mono text-slate-800 dark:text-slate-200">{[selectedHost.arch, selectedHost.package_manager].filter(Boolean).join(' · ') || '-'}</dd>
                </dl>
              </Card>
            </div>
          )}

          {tab === 'hosts' && (
            <Card
              title={tr('宿主机 Docker Engine 状态矩阵', 'Host Docker Engine Matrix')}
              description={tr('查看并管理所有纳管 Linux 主机上的容器引擎；业务容器请前往 Nomad Job 中心部署和观测。', 'View and manage Docker Engines across all managed Linux hosts; manage business containers in Nomad Job Center.')}
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  {isAdmin && batchSelected.length > 0 && (
                    <Button size="sm" variant="primary" loading={batchBusy} onClick={() => void handleBatchInstall()}>
                      {tr(`为选中的 ${batchSelected.length} 台安装 Docker`, `Install Docker on ${batchSelected.length} selected`)}
                    </Button>
                  )}
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="search"
                      value={hostQuery}
                      onChange={(e) => updateHostFilter('q', e.target.value)}
                      aria-label={tr('搜索宿主机', 'Search Hosts')}
                      placeholder={tr('搜索主机 / IP / 版本...', 'Filter host / IP / version...')}
                      className="h-8 w-48 rounded-lg border border-slate-200 bg-white pl-8 pr-2.5 text-xs text-slate-800 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="w-36">
                    <Select
                      size="sm"
                      aria-label={tr('筛选 Docker 模式', 'Filter Docker Mode')}
                      value={modeFilter}
                      onChange={(e) => updateHostFilter('mode', e.target.value)}
                    >
                      <option value="all">{tr('全部模式', 'All Modes')}</option>
                      <option value="managed">{tr('平台托管', 'Managed')}</option>
                      <option value="external">{tr('外部安装', 'External')}</option>
                      <option value="absent">{tr('未安装', 'Not Installed')}</option>
                    </Select>
                  </div>
                </div>
              }
            >
              {nodes.length === 0 ? (
                <EmptyState
                  title={tr('尚未纳管 Linux 主机', 'No Linux Hosts Registered')}
                  description={tr('请先在「基础设施」中添加并探测 Linux 主机，再回到此页面安装与治理 Docker。', 'Add and probe Linux hosts in Infrastructure first, then manage Docker here.')}
                  action={
                    <Link
                      to="/infra"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
                    >
                      <span>{tr('前往基础设施', 'Go to Infrastructure')}</span>
                    </Link>
                  }
                />
              ) : filteredNodes.length === 0 ? (
                <EmptyState
                  title={tr('没有匹配的主机', 'No Matching Hosts')}
                  description={tr('尝试清空搜索关键字或切换 Docker 模式筛选条件。', 'Try clearing the search query or switching the Docker mode filter.')}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[780px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                        {showBatchSelection && (
                          <th className="w-8 py-2.5 pl-2 align-middle">
                            <input
                              type="checkbox"
                              className="block cursor-pointer"
                              aria-label={tr('选择全部未安装 Docker 的主机', 'Select all hosts without Docker')}
                              title={tr('全选当前列表中未安装 Docker 的主机，用于批量安装', 'Select all hosts without Docker in the current list for batch installation')}
                              checked={selectableHosts.every((n) => batchSelected.includes(n.id))}
                              onChange={(e) =>
                                setBatchSelected(
                                  e.target.checked
                                    ? selectableHosts.map((n) => n.id)
                                    : [],
                                )
                              }
                            />
                          </th>
                        )}
                        <th className="py-2.5 pl-2 pr-4">{tr('主机 / 地址', 'Host / Address')}</th>
                        <th className="py-2.5 pr-4">{tr('主机连通性', 'Host Status')}</th>
                        <th className="py-2.5 pr-4">{tr('Docker 模式', 'Docker Mode')}</th>
                        <th className="py-2.5 pr-4">{tr('引擎版本与状态', 'Version & Status')}</th>
                        <th className="py-2.5 pr-4">{tr('系统环境', 'OS / Arch')}</th>
                        <th className="py-2.5 text-right">{tr('操作', 'Actions')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {filteredNodes.map((n) => (
                        <tr key={n.id}>
                          {showBatchSelection && (
                            <td className="py-1.5 pl-2 align-middle">
                              {(!n.docker_mode || n.docker_mode === 'absent') && (
                                <input
                                  type="checkbox"
                                  className="block cursor-pointer"
                                  aria-label={tr(`选择 ${n.name} 批量安装 Docker`, `Select ${n.name} for batch install`)}
                                  checked={batchSelected.includes(n.id)}
                                  onChange={(e) =>
                                    setBatchSelected((cur) => (e.target.checked ? [...cur, n.id] : cur.filter((id) => id !== n.id)))
                                  }
                                />
                              )}
                            </td>
                          )}
                          <td className="py-1.5 pr-3">
                            <HostIdentityLink
                              to={dockerHostPath(n.id, 'overview', searchParams)}
                              name={n.name}
                              address={`${n.ssh_user}@${n.host}:${n.ssh_port}`}
                              controlPlaneBadge={
                                n.is_control_plane_host
                                  ? {
                                      label: tr('控制面同机', 'Control Plane Host'),
                                      tone: n.control_plane_in_docker ? 'amber' : 'neutral',
                                      tip: n.control_plane_in_docker
                                        ? tr(
                                            '该主机与 NomadDeck 控制面同机，且当前控制面运行在 Docker 容器中：请勿在此重装或重启该主机 Docker，否则会中断控制面服务。',
                                            'Co-located with NomadDeck control plane running inside a Docker container: do not reinstall or restart Docker here, as it will interrupt the control plane.',
                                          )
                                        : tr(
                                            '该主机与 NomadDeck 控制面同机；当前控制面以宿主机进程运行，未运行在 Docker 容器中，操作该主机 Docker 不会中断控制面。',
                                            'Co-located with NomadDeck control plane running natively on the host (not in Docker); Docker operations here will not interrupt the control plane.',
                                          ),
                                    }
                                  : null
                              }
                            />
                          </td>
                          <td className="py-3 pr-4 whitespace-nowrap">
                            <StatusBadge value={n.status || 'unknown'} />
                          </td>
                          <td className="py-3 pr-4 whitespace-nowrap">
                            <Badge tone={!n.docker_mode || n.docker_mode === 'absent' ? 'neutral' : n.docker_mode === 'managed' ? 'blue' : 'amber'}>
                              {dockerModeLabelOf(n.docker_mode, locale)}
                            </Badge>
                          </td>
                          <td className="py-3 pr-4 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-slate-800 dark:text-slate-200">{n.docker_version || '-'}</span>
                              {n.docker_mode && n.docker_mode !== 'absent' && <StatusBadge value={n.docker_status || 'unknown'} />}
                            </div>
                            {dockerStatusLabelOf(n.docker_status, locale) && (
                              <div className="mt-0.5 text-[11px] text-slate-500">{dockerStatusLabelOf(n.docker_status, locale)}</div>
                            )}
                          </td>
                          <td className="py-3 pr-4">
                            <div className="truncate max-w-[200px] text-slate-700 dark:text-slate-300" title={n.os_info || ''}>
                              {n.os_info || '-'}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500">
                              {[n.arch, n.package_manager].filter(Boolean).join(' · ') || '-'}
                            </div>
                          </td>
                          <td className="py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                size="sm"
                                onClick={() => {
                                  switchTab('overview', { node: n.id });
                                }}
                              >
                                <ArrowRight className="h-3.5 w-3.5" />
                                <span>{tr('详情', 'Details')}</span>
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          )}

          {nodeId && selectedHost && tab === 'config' && isAdmin && (
            <Card
              title={tr('宿主机 Docker 安装、配置与升级', 'Host Docker Install, Config & Upgrade')}
              description={tr('安装或升级当前宿主机的 Docker Engine、接管外部安装，或配置 daemon.json 镜像加速与自定义参数。', 'Install or upgrade Docker Engine on this host, adopt an existing engine, or configure daemon.json mirrors and custom options.')}
            >
              <DockerManagePanel
                key={`${selectedHost.id}:config`}
                node={{ id: selectedHost.id, name: selectedHost.name }}
                section="config"
                onTaskSubmitted={load}
              />
            </Card>
          )}

          {nodeId && selectedHost && tab === 'proxy' && isAdmin && (
            <Card
              title={tr('宿主机 Docker 镜像拉取代理', 'Host Docker Image Pull Proxy')}
              description={tr('单独配置或覆盖本机 Docker 拉取镜像使用的 HTTP(S) 代理；未设置时自动继承主机默认出站代理或 Nomad 集群代理。', 'Configure or override the HTTP(S) proxy used by Docker image pulls on this host; unset inherits the host default outbound proxy or Nomad cluster proxy.')}
            >
              <DockerManagePanel
                key={`${selectedHost.id}:proxy`}
                node={{ id: selectedHost.id, name: selectedHost.name }}
                section="proxy"
                onTaskSubmitted={load}
              />
            </Card>
          )}

          {nodeId && selectedHost && tab === 'inspect' && (
            <div className="space-y-4">
              <Card
                title={tr('宿主机运行时实时巡检', 'Live Host Runtime Inspector')}
                description={tr('只读探测当前主机的磁盘占用、本地镜像、容器归属（识别非 Nomad 孤儿容器）与配置文件差异。', 'Read-only probe for this host’s disk usage, local images, container ownership (detect non-Nomad containers), and config drift.')}
                actions={
                    <Button
                      variant="primary"
                      size="sm"
                      loading={inspectLoading}
                      disabled={!selectedHost.docker_mode || selectedHost.docker_mode === 'absent'}
                      onClick={() => void runInspect(nodeId)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>{tr('重新巡检', 'Re-inspect')}</span>
                    </Button>
                }
              >
                <ErrorAlert message={inspectErr} onClose={() => setInspectErr('')} />
                {!selectedHost.docker_mode || selectedHost.docker_mode === 'absent' || inspectData?.mode === 'absent' ? (
                  <EmptyState
                    title={tr('该主机尚未安装 Docker Engine', 'Docker Engine Not Installed on This Host')}
                    description={tr('安装 Docker Engine 后即可查看空间占用、镜像列表并执行安全清理。', 'Install Docker Engine to inspect disk usage, images, and run safe pruning.')}
                    action={isAdmin ? <Button variant="primary" onClick={() => switchTab('config')}>{tr('安装 Docker', 'Install Docker')}</Button> : undefined}
                  />
                ) : inspectLoading && !inspectData ? (
                  <LoadingState label={tr('正在通过 SSH 采集节点 Docker 运行时状态...', 'Collecting host Docker runtime state over SSH...')} />
                ) : !inspectData ? (
                  <EmptyState
                    title={tr('尚未采集节点信息', 'Not Inspected Yet')}
                    action={
                      <Button variant="primary" onClick={() => void runInspect(nodeId)}>
                        {tr('开始巡检', 'Inspect Now')}
                      </Button>
                    }
                  />
                ) : (
                  <div className="space-y-5">
                    {inspectData.inspect_error && (
                      <ErrorAlert
                        message={tr(`部分巡检命令返回异常：${inspectData.inspect_error}`, `Runtime probe reported an error: ${inspectData.inspect_error}`)}
                      />
                    )}

                    {/* Disk Usage Cards and Details */}
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                          <HardDrive className="h-3.5 w-3.5 text-indigo-500" />
                          <span>{tr('磁盘空间占用 (docker system df)', 'Disk Usage (docker system df)')}</span>
                        </div>
                        <div className="flex items-center gap-2 text-xs">
                          <Badge tone="blue">{dockerModeLabelOf(inspectData.mode, locale)}</Badge>
                          <span className="font-mono text-slate-600 dark:text-slate-300">{inspectData.version || '-'}</span>
                        </div>
                      </div>
                      {inspectData.disk_usage.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-500 dark:border-slate-700">
                          {tr('暂未采集到空间统计数据。', 'No disk usage data returned.')}
                        </div>
                      ) : (
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                          {inspectData.disk_usage.map((row) => {
                            const type = row.type.toLowerCase();
                            const detail = type === 'local volumes' ? 'local-volumes' : type === 'build cache' ? 'build-cache' : type;
                            const counts: Record<DiskDetails, number> = {
                              images: inspectImages.length,
                              containers: inspectData.containers.length,
                              'local-volumes': inspectVolumes.length,
                              'build-cache': Number(row.total_count) || 0,
                            };
                            const hasDetails = detail === 'images' || detail === 'containers' || detail === 'local-volumes' || detail === 'build-cache';
                            const expanded = hasDetails && diskDetail === detail;
                            const CardTag = hasDetails ? 'button' : 'div';
                            return (
                              <CardTag
                                key={row.type}
                                {...(hasDetails && {
                                  type: 'button' as const,
                                  'aria-expanded': expanded,
                                  'aria-controls': expanded ? `docker-${detail}-details` : undefined,
                                  onClick: () => setDiskDetail((current) => current === detail ? null : detail),
                                })}
                                className={`rounded-xl border p-3 ${hasDetails ? 'cursor-pointer text-left transition hover:border-indigo-300 dark:hover:border-indigo-500/40' : ''} ${
                                  expanded
                                    ? 'border-indigo-300 bg-indigo-50/40 dark:border-indigo-500/50 dark:bg-indigo-500/10'
                                    : 'border-slate-200/80 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/50'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{row.type}</span>
                                  {hasDetails && (
                                    <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                                      <span>{expanded ? tr('收起详情', 'Hide details') : tr(`查看详情 (${counts[detail]})`, `Details (${counts[detail]})`)}</span>
                                      {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                                    </span>
                                  )}
                                </div>
                                <div className="mt-1 text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100">{row.size || '0B'}</div>
                                <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500">
                                  <span>
                                    {tr(`总数 ${row.total_count} · 活跃 ${row.active}`, `Total ${row.total_count} · Active ${row.active}`)}
                                  </span>
                                  <span className="font-medium text-emerald-700 dark:text-emerald-300">
                                    {tr('可回收：', 'Reclaimable: ')}{row.reclaimable || '0B'}
                                  </span>
                                </div>
                              </CardTag>
                            );
                          })}
                        </div>
                      )}

                      {/* 可查看与选择清理的镜像清单 */}
                      {diskDetail === 'images' && (
                        <div id="docker-images-details" className="min-w-0 rounded-xl border border-indigo-200/80 bg-indigo-50/20 p-3.5 dark:border-indigo-500/30 dark:bg-indigo-950/15 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {tr(`本地镜像清单（${inspectImages.length}）`, `Local Images (${inspectImages.length})`)}
                            </div>
                            <span className="font-mono text-xs text-slate-600 dark:text-slate-300">
                              {tr('总大小：', 'Total: ')}
                              {inspectData.total_images_size || formatDockerBytes(allImagesSummary.uniqueBytes)}
                            </span>
                          </div>
                          {/* Interactive Image List for Selective Prune */}
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex flex-wrap gap-1.5" role="group" aria-label={tr('筛选镜像状态', 'Filter by image status')}>
                                {(
                                  [
                                    { id: 'cleanable', label: tr(`可清理 (${cleanableImages.length})`, `Cleanable (${cleanableImages.length})`) },
                                    { id: 'all', label: tr(`全部 (${inspectImages.length})`, `All (${inspectImages.length})`) },
                                    { id: 'dangling', label: tr(`悬空 (${danglingImages.length})`, `Dangling (${danglingImages.length})`) },
                                  ] as const
                                ).map((filter) => (
                                  <button
                                    key={filter.id}
                                    type="button"
                                    aria-pressed={imageFilter === filter.id}
                                    onClick={() => setImageFilter(filter.id)}
                                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                                      imageFilter === filter.id
                                        ? 'border-indigo-600 bg-indigo-600 text-white'
                                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
                                    }`}
                                  >
                                    {filter.label}
                                  </button>
                                ))}
                              </div>
                              <div className="relative w-full sm:w-48">
                                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                                <input
                                  type="search"
                                  value={imageQuery}
                                  onChange={(e) => setImageQuery(e.target.value)}
                                  aria-label={tr('按仓库、标签或 ID 搜索镜像', 'Search by repository, tag, or image ID')}
                                  placeholder={tr('搜索仓库 / 标签 / ID', 'Search repo / tag / ID')}
                                  className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-7 pr-2 text-xs text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                />
                              </div>
                            </div>

                            {visibleImages.length === 0 ? (
                              <div className="rounded-lg border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-600 dark:border-slate-700 dark:text-slate-400">
                                {imageFilter === 'cleanable' && !imageQuery.trim()
                                  ? tr('当前没有可清理的镜像', 'No cleanable images')
                                  : tr('没有符合条件的镜像', 'No matching images')}
                              </div>
                            ) : (
                              <div className="max-h-[420px] overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
                                <table className="w-full min-w-[680px] table-fixed text-left text-xs">
                                  <thead className="sticky top-0 z-10 bg-slate-50 text-slate-600 dark:bg-slate-900 dark:text-slate-400">
                                    <tr>
                                      {isAdmin && <th scope="col" className="w-8 px-2 py-2 sm:w-10 sm:px-3">
                                        <input
                                          type="checkbox"
                                          aria-label={tr('勾选当前列表的可清理镜像', 'Select cleanable images in the current list')}
                                          checked={allVisibleSelectableChecked}
                                          disabled={cleanupLocked || visibleSelectableRefs.length === 0}
                                          onChange={(e) => toggleAllVisibleImages(e.target.checked)}
                                        />
                                      </th>}
                                      <th scope="col" className="px-2 py-2 font-medium">{tr('镜像 / 标签', 'Image / tag')}</th>
                                      <th scope="col" className="w-20 px-1 py-2 font-medium sm:w-32 sm:px-2">{tr('状态', 'Status')}</th>
                                      <th scope="col" className="w-32 px-2 py-2 font-medium">{tr('是否可清理', 'Cleanable')}</th>
                                      <th scope="col" className="w-16 px-2 py-2 text-right font-medium sm:w-24 sm:px-3">{tr('大小', 'Size')}</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                                    {visibleImages.map((img, idx) => {
                                      const ref = imageTargetRef(img);
                                      const usage = imageUsageStatus(img);
                                      const selectable = !inspectData.inspect_error && isImageCleanupSelectable(img, selectedContainers) && Boolean(ref);
                                      const checked = selectable && selectedImageRefs.has(ref);
                                      const disabledHint = usage === 'running'
                                        ? tr('正在被运行容器使用', 'Referenced by a running container')
                                        : usage === 'stopped' && !imageSelectable(img)
                                          ? tr('被已停止容器引用，请先选择所有引用它的停止容器', 'Referenced by a stopped container. Select all stopped containers referencing it first.')
                                          : undefined;
                                      const containers = [...(img.running_containers || []), ...(img.stopped_containers || [])];
                                      return (
                                        <tr key={`${ref || img.id}-${idx}`} className={checked ? 'bg-indigo-50/60 dark:bg-indigo-500/10' : undefined}>
                                          {isAdmin && <td className="px-2 py-2 align-top sm:px-3">
                                            <input
                                              type="checkbox"
                                              aria-label={tr(`选择镜像 ${ref || img.id}`, `Select image ${ref || img.id}`)}
                                              checked={checked}
                                              disabled={cleanupLocked || !selectable}
                                              title={disabledHint}
                                              onChange={(e) => toggleImageRef(ref, e.target.checked)}
                                            />
                                          </td>}
                                          <td className="px-2 py-2 align-top">
                                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 [&>span]:min-w-0">
                                              <span className="break-all font-mono text-slate-800 dark:text-slate-200">{img.repository}</span>
                                              <Badge tone={img.tag === '<none>' ? 'amber' : 'neutral'}>
                                                <span className="min-w-0 break-all whitespace-normal">{img.tag}</span>
                                              </Badge>
                                            </div>
                                            <details className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
                                              <summary className="w-fit cursor-pointer rounded-sm" aria-label={tr(`查看镜像 ${ref || img.id} 的详情`, `Details for image ${ref || img.id}`)}>
                                                {tr('详情', 'Details')}
                                              </summary>
                                              <dl className="mt-1.5 space-y-1 break-words">
                                                <div><dt className="inline">{tr('镜像 ID', 'Image ID')} · </dt><dd className="inline break-all font-mono">{img.id}</dd></div>
                                                <div><dt className="inline">{tr('创建时间', 'Created')} · </dt><dd className="inline">{img.created}</dd></div>
                                                {containers.length > 0 && (
                                                  <div><dt className="inline">{tr('引用容器', 'Containers')} · </dt><dd className="inline break-all">{containers.join(', ')}</dd></div>
                                                )}
                                              </dl>
                                            </details>
                                          </td>
                                          <td className="px-1 py-2 align-top sm:px-2">
                                            {renderImageUsageBadge(usage)}
                                          </td>
                                          <td className="px-2 py-2 align-top">
                                            <Badge tone={selectable ? 'green' : 'neutral'}>{inspectData.inspect_error ? tr('无法判断', 'Unknown') : selectable ? tr('可清理', 'Yes') : tr('不可清理', 'No')}</Badge>
                                            {!selectable && <div className="mt-1 text-[11px] text-slate-500">{disabledHint || tr('引用状态未知', 'Unknown references')}</div>}
                                          </td>
                                          <td className="whitespace-nowrap px-2 py-2 text-right align-top font-mono tabular-nums text-slate-700 sm:px-3 dark:text-slate-300">
                                            {img.size}
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Containers (Nomad vs Orphan) */}
                      {diskDetail === 'containers' && (
                        <div id="docker-containers-details" className="min-w-0 rounded-xl border border-indigo-200/80 bg-indigo-50/20 p-3.5 dark:border-indigo-500/30 dark:bg-indigo-950/15 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {tr(`宿主机容器清单（${inspectData.containers.length}）`, `Host Containers (${inspectData.containers.length})`)}
                            </div>
                            {orphanContainers.length > 0 && (
                              <Badge tone="amber">
                                <span className="inline-flex items-center gap-1">
                                  <ShieldAlert className="h-3 w-3" />
                                  {tr(`发现 ${orphanContainers.length} 个非 Nomad 容器`, `${orphanContainers.length} non-Nomad container(s)`)}
                                </span>
                              </Badge>
                            )}
                          </div>
                          {inspectData.containers.length === 0 ? (
                            <div className="rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-500 dark:border-slate-700">
                              {tr('当前宿主机没有任何容器（运行中或已停止）。', 'No containers found on this host.')}
                            </div>
                          ) : (
                            <div className="max-h-72 overflow-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950/60">
                              <table className="w-full min-w-[800px] text-left text-xs">
                                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950">
                                  <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                                    {isAdmin && <th className="w-10 px-3 py-2">{tr('选择', 'Select')}</th>}
                                    <th className="px-3 py-2">{tr('容器名称 / ID', 'Container / ID')}</th>
                                    <th className="px-3 py-2">{tr('镜像', 'Image')}</th>
                                    <th className="px-3 py-2">{tr('状态', 'State')}</th>
                                    <th className="px-3 py-2">{tr('是否可清理', 'Cleanable')}</th>
                                    <th className="px-3 py-2">{tr('归属来源', 'Ownership')}</th>
                                    <th className="px-3 py-2">{tr('端口映射', 'Port Mappings')}</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                  {inspectData.containers.map((c) => (
                                    <tr key={c.id}>
                                      {isAdmin && <td className="px-3 py-2.5"><input type="checkbox" aria-label={tr(`选择容器 ${c.name || c.id}`, `Select container ${c.name || c.id}`)} checked={selectedContainerIDs.has(c.id)} disabled={cleanupLocked || !isContainerSelectable(c)} onChange={(e) => setSelectedContainerIDs((cur) => { const next = new Set(cur); if (e.target.checked) next.add(c.id); else next.delete(c.id); return next; })} /></td>}
                                      <td className="px-3 py-2.5">
                                        <div className="font-medium text-slate-900 dark:text-slate-100">{c.name || '-'}</div>
                                        <div className="font-mono text-[11px] text-slate-500">{c.id}</div>
                                      </td>
                                      <td className="px-3 py-2.5 font-mono text-slate-700 dark:text-slate-300">{c.image}</td>
                                      <td className="px-3 py-2.5">
                                        <StatusBadge value={c.state} />
                                        <div className="mt-0.5 text-[11px] text-slate-500">{c.status}</div>
                                      </td>
                                      <td className="px-3 py-2.5">
                                        <Badge tone={!inspectData.inspect_error && isContainerSelectable(c) ? 'green' : 'neutral'}>{inspectData.inspect_error ? tr('无法判断', 'Unknown') : isContainerSelectable(c) ? tr('可清理', 'Yes') : tr('不可清理', 'No')}</Badge>
                                        <div className="mt-1 text-[11px] text-slate-500">{isContainerSelectable(c) ? c.is_nomad_managed ? tr('Nomad 管理；删除将丢失日志和可写层', 'Nomad managed; logs and writable layer will be lost') : tr('删除将丢失日志和可写层', 'Logs and writable layer will be lost') : tr('运行中或状态不允许清理', 'Active or unsupported state')}</div>
                                      </td>
                                      <td className="px-3 py-2.5">
                                        {c.is_nomad_managed ? (
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <Badge tone="blue">Nomad</Badge>
                                            {c.nomad_job_id && (
                                              <Link to="/jobs" className="font-mono text-indigo-600 hover:underline dark:text-indigo-400">
                                                {c.nomad_job_id}
                                              </Link>
                                            )}
                                          </div>
                                        ) : (
                                          <Badge tone="amber">{tr('非 Nomad / 外部容器', 'Non-Nomad / External')}</Badge>
                                        )}
                                      </td>
                                      <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                                        {c.port_mappings?.length ? c.port_mappings.map((mapping, idx) => (
                                          <div key={idx}>{formatDockerPortMapping(mapping)}</div>
                                        )) : '—'}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      )}

                      {diskDetail === 'local-volumes' && (
                        <div id="docker-local-volumes-details" className="rounded-xl border border-indigo-200/80 bg-indigo-50/20 p-3.5 dark:border-indigo-500/30 dark:bg-indigo-950/15 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                                <Database className="h-3.5 w-3.5 text-indigo-500" />
                                <span>{tr('Local Volumes 空间详情', 'Local Volumes Breakdown')}</span>
                              </span>
                              <Badge tone="neutral">{tr(`${volumeSummary.count} 个卷`, `${volumeSummary.count} volume(s)`)}</Badge>
                              {volumeSummary.unlinkedCount > 0 && (
                                <Badge tone="amber">
                                  {tr(`未关联容器 ${volumeSummary.unlinkedCount} 个`, `${volumeSummary.unlinkedCount} unlinked`)}
                                </Badge>
                              )}
                              <span className="font-mono font-semibold text-indigo-700 dark:text-indigo-300">
                                {tr('总大小：', 'Total: ')}
                                {inspectData.total_volumes_size || formatDockerBytes(volumeSummary.totalBytes)}
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              {isAdmin && (
                                <Button
                                  size="sm"
                                  disabled={cleanupLocked}
                                  onClick={() =>
                                    setImportVolumeTarget({
                                      name: '',
                                      allowEditName: true,
                                      nonEmpty: false,
                                      runningContainers: [],
                                    })
                                  }
                                >
                                  <Upload className="h-3 w-3" />
                                  <span>{tr('导入为新卷', 'Import New Volume')}</span>
                                </Button>
                              )}
                              <button
                                type="button"
                                onClick={() => setDiskDetail(null)}
                                className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                              >
                                <span>{tr('收起', 'Collapse')}</span>
                                <ChevronUp className="h-3 w-3" />
                              </button>
                            </div>
                          </div>

                          <p className="text-xs text-amber-700 dark:text-amber-300">{tr('未关联的卷仍可能保存业务数据。卷需逐个选择，删除前验证当前账号密码，删除后不可恢复。', 'Unlinked volumes may retain business data. Select volumes individually; deletion requires your current account password and cannot be undone.')}</p>
                          {inspectVolumes.length === 0 ? (
                            <div className="rounded-lg border border-dashed border-slate-200 bg-white/70 p-3 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950/40">
                              {tr('当前宿主机没有任何 Docker Local Volume。', 'No Docker local volumes found on this host.')}
                            </div>
                          ) : (
                            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950/60">
                              <div className="max-h-72 overflow-y-auto">
                                <table className="w-full min-w-[640px] text-left text-xs">
                                  <thead className="sticky top-0 bg-slate-50/95 dark:bg-slate-950/95">
                                    <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                                      {isAdmin && <th className="w-10 px-3 py-2">{tr('选择', 'Select')}</th>}
                                      <th className="px-3 py-2">{tr('Volume 名称', 'Volume Name')}</th>
                                      <th className="px-3 py-2">{tr('驱动 / 挂载路径', 'Driver / Mountpoint')}</th>
                                      <th className="px-3 py-2">{tr('容器关联 (Links)', 'Links')}</th>
                                      <th className="px-3 py-2">{tr('是否可清理', 'Cleanable')}</th>
                                      <th className="px-3 py-2 text-right">{tr('大小', 'Size')}</th>
                                      {isAdmin && <th className="px-3 py-2 text-right">{tr('导入导出', 'Transfer')}</th>}
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                    {inspectVolumes.map((vol) => {
                                      const isLocalVol = vol.driver === 'local';
                                      const activeVolContainers = runningVolumeContainers(vol.linked_containers);
                                      return (
                                        <tr key={vol.name}>
                                          {isAdmin && <td className="px-3 py-2"><input type="checkbox" aria-label={tr(`选择数据卷 ${vol.name}`, `Select volume ${vol.name}`)} checked={selectedVolumeNames.has(vol.name)} disabled={cleanupLocked || !isVolumeSelectable(vol)} onChange={(e) => setSelectedVolumeNames((cur) => { const next = new Set(cur); if (e.target.checked) next.add(vol.name); else next.delete(vol.name); return next; })} /></td>}
                                          <td className="px-3 py-2 font-mono text-slate-800 dark:text-slate-200 break-all max-w-[260px]">
                                            {vol.name}
                                          </td>
                                          <td className="px-3 py-2">
                                            <div className="flex flex-wrap items-center gap-1.5">
                                              <Badge tone="neutral">{vol.driver || tr('未知', 'Unknown')}</Badge>
                                              {vol.mountpoint && (
                                                <span
                                                  className="truncate max-w-[260px] font-mono text-[11px] text-slate-500"
                                                  title={vol.mountpoint}
                                                >
                                                  {vol.mountpoint}
                                                </span>
                                              )}
                                            </div>
                                          </td>
                                          <td className="px-3 py-2 whitespace-nowrap">
                                            {!vol.links_known ? <Badge tone="neutral">{tr('未知', 'Unknown')}</Badge> : vol.links > 0 ? (
                                              <Badge tone="blue">{tr(`已关联 ${vol.links} 个容器`, `${vol.links} linked`)}</Badge>
                                            ) : (
                                              <Badge tone="amber">{tr('未关联 (0)', 'Unlinked (0)')}</Badge>
                                            )}
                                            <InfoTip text={volumeLinksHint(vol, locale)} multiline />
                                          </td>
                                          <td className="px-3 py-2">
                                            <Badge tone={!inspectData.inspect_error && isVolumeSelectable(vol) ? 'amber' : 'neutral'}>{inspectData.inspect_error || !vol.links_known ? tr('无法判断', 'Unknown') : isVolumeSelectable(vol) ? tr('需密码确认', 'Password required') : tr('不可清理', 'No')}</Badge>
                                            <div className="mt-1 text-[11px] text-slate-500">{!vol.links_known ? tr('容器引用采集不完整', 'Reference data is incomplete') : vol.links > 0 ? tr('仍被容器引用，含停止容器', 'Referenced by containers, including stopped ones') : vol.driver !== 'local' ? tr('仅支持 local 驱动卷', 'Only local driver volumes are supported') : tr('未关联容器；请确认数据不再需要', 'Unlinked; confirm data is no longer needed')}</div>
                                          </td>
                                          <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                                            {vol.size || '-'}
                                          </td>
                                          {isAdmin && (
                                            <td className="px-3 py-2 text-right whitespace-nowrap">
                                              {isLocalVol ? (
                                                <div className="inline-flex items-center justify-end gap-1">
                                                  <Button
                                                    size="sm"
                                                    disabled={cleanupLocked}
                                                    onClick={() =>
                                                      setExportVolumeTarget({
                                                        name: vol.name,
                                                        mountpoint: vol.mountpoint,
                                                        size: vol.size,
                                                        runningContainers: activeVolContainers,
                                                      })
                                                    }
                                                  >
                                                    <Download className="h-3 w-3" />
                                                    <span>{tr('导出', 'Export')}</span>
                                                  </Button>
                                                  <Button
                                                    size="sm"
                                                    disabled={cleanupLocked}
                                                    onClick={() =>
                                                      setImportVolumeTarget({
                                                        name: vol.name,
                                                        allowEditName: false,
                                                        mountpoint: vol.mountpoint,
                                                        nonEmpty: (vol.size_bytes || 0) > 0,
                                                        runningContainers: activeVolContainers,
                                                      })
                                                    }
                                                  >
                                                    <Upload className="h-3 w-3" />
                                                    <span>{tr('导入', 'Import')}</span>
                                                  </Button>
                                                </div>
                                              ) : (
                                                <span className="text-[11px] text-slate-400">{tr('仅支持 local', 'local only')}</span>
                                              )}
                                            </td>
                                          )}
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                  <tfoot className="border-t border-slate-200 bg-slate-50/90 font-medium dark:border-slate-800 dark:bg-slate-900/80">
                                    <tr>
                                      <td colSpan={isAdmin ? 5 : 4} className="px-3 py-2 text-slate-600 dark:text-slate-300">
                                        {tr(`合计 ${volumeSummary.count} 个 Local Volume`, `Total ${volumeSummary.count} local volume(s)`)}
                                        {dfLocalVolumesRow?.reclaimable
                                          ? ` · ${tr('可回收：', 'Reclaimable: ')}${dfLocalVolumesRow.reclaimable}`
                                          : ''}
                                      </td>
                                      <td colSpan={isAdmin ? 2 : 1} className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                        {tr('总大小：', 'Total: ')}
                                        {inspectData.total_volumes_size || formatDockerBytes(volumeSummary.totalBytes)}
                                      </td>
                                    </tr>
                                  </tfoot>
                                </table>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                      {diskDetail === 'build-cache' && (
                        <div id="docker-build-cache-details" className="rounded-xl border border-indigo-200/80 bg-indigo-50/20 p-3.5 text-xs dark:border-indigo-500/30 dark:bg-indigo-950/15 space-y-2.5">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">{tr('构建缓存', 'Build Cache')}</div>
                          <div>{tr(`占用 ${dfBuildCacheRow?.size || '0B'} · 可回收 ${dfBuildCacheRow?.reclaimable || '0B'}`, `${dfBuildCacheRow?.size || '0B'} used · ${dfBuildCacheRow?.reclaimable || '0B'} reclaimable`)}</div>
                          <p className="text-slate-500">{tr('仅清理未使用的构建缓存，后续构建可能需要重新下载或重新构建。', 'Only unused build cache is removed; subsequent builds may need to download or rebuild layers.')}</p>
                          {isAdmin && <label className="inline-flex items-center gap-2"><input type="checkbox" aria-label={tr('清理未使用的构建缓存', 'Clean unused build cache')} checked={pruneOpts.build_cache} disabled={cleanupLocked || !(Number.parseFloat(dfBuildCacheRow?.reclaimable || '') > 0)} onChange={(e) => setPruneOpts({ build_cache: e.target.checked })} />{tr('选择清理构建缓存', 'Select build cache cleanup')}</label>}
                        </div>
                      )}
                    </div>

                    {isAdmin && (selectedImagesSummary.count > 0 || selectedContainers.length > 0 || selectedVolumes.length > 0 || pruneOpts.build_cache) && (
                      <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
                        <div className="space-y-1 text-xs text-slate-600 dark:text-slate-300" aria-live="polite">
                          <div className="font-medium">{tr(`已选 ${selectedImagesSummary.count} 个镜像 · ${selectedContainers.length} 个容器 · ${selectedVolumes.length} 个卷`, `${selectedImagesSummary.count} images · ${selectedContainers.length} containers · ${selectedVolumes.length} volumes selected`)}{pruneOpts.build_cache && tr(' · 构建缓存', ' · Build cache')}</div>
                          <div className="flex items-center gap-1.5">
                            {tr(`镜像与卷预计可回收 ${formatDockerBytes(selectedImagesSummary.uniqueBytes + selectedVolumes.reduce((sum, v) => sum + v.size_bytes, 0))}`, `Estimated image and volume savings: ${formatDockerBytes(selectedImagesSummary.uniqueBytes + selectedVolumes.reduce((sum, v) => sum + v.size_bytes, 0))}`)}
                            <InfoTip text={tr('镜像按 ID 去重，实际释放空间取决于共享层；不含容器可写层及构建缓存。', 'Images are counted once per ID; actual savings depend on shared layers. Container writable layers and build cache are excluded.')} />
                          </div>
                          {inspectData.inspect_error && <div className="text-amber-600">{tr('巡检不完整，请重新巡检后再清理。', 'Inspection is incomplete. Re-inspect before cleanup.')}</div>}
                          {pruneTask && <div>{tr('清理任务执行中，完成后自动刷新。', 'Cleanup is running; usage will refresh automatically.')}</div>}
                        </div>
                        <div className="flex gap-2">
                          <Button size="sm" disabled={cleanupLocked} onClick={() => { setSelectedImageRefs(new Set()); setSelectedContainerIDs(new Set()); setSelectedVolumeNames(new Set()); setPruneOpts({ build_cache: false }); }}>{tr('清空选择', 'Clear Selection')}</Button>
                          <Button size="sm" variant="danger-outline" loading={pruneBusy || !!pruneTask} disabled={cleanupLocked || (!selectedImagesSummary.count && !selectedContainers.length && !selectedVolumes.length && !pruneOpts.build_cache)} onClick={() => void handlePrune()}>
                            <Trash2 className="h-3.5 w-3.5" />{tr('确认清理', 'Review Cleanup')}
                          </Button>
                        </div>
                      </div>
                    )}

                    {lastCleanup?.nodeId === nodeId && (
                      <div className="rounded-xl border border-slate-200 p-4 text-xs dark:border-slate-700 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold">{tr('上次清理结果', 'Last Cleanup Results')} · {lastCleanup.results.length > 0 ? tr(`成功 ${lastCleanup.results.filter((r) => r.status === 'removed').length} · 跳过 ${lastCleanup.results.filter((r) => r.status === 'skipped').length} · 失败 ${lastCleanup.results.filter((r) => r.status === 'failed').length}`, `Removed ${lastCleanup.results.filter((r) => r.status === 'removed').length} · Skipped ${lastCleanup.results.filter((r) => r.status === 'skipped').length} · Failed ${lastCleanup.results.filter((r) => r.status === 'failed').length}`) : tr('请查看任务日志获取详情', 'See task logs for details')}</span>
                          <Button size="sm" onClick={() => openTask(lastCleanup.id, tr('Docker 清理结果', 'Docker Cleanup Results'))}>{tr('查看任务日志', 'View Task Logs')}</Button>
                        </div>
                        {lastCleanup.error && <ErrorAlert message={lastCleanup.error} />}
                        <ul className="max-h-48 overflow-auto space-y-1.5">
                          {lastCleanup.results.map((result, index) => (
                            <li key={index} className="flex flex-wrap gap-2 break-all">
                              <Badge tone={result.status === 'removed' ? 'green' : result.status === 'skipped' ? 'amber' : 'red'}>{result.status === 'removed' ? tr('成功', 'Removed') : result.status === 'skipped' ? tr('跳过', 'Skipped') : tr('失败', 'Failed')}</Badge>
                              <span className="font-mono">{result.target}</span>
                              <span className="text-slate-500">{cleanupReasonLabel(result.reason)}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* Config Drift Diff */}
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

                  </div>
                )}
              </Card>
            </div>
          )}

          {tab === 'clusters' && (
            <div className="space-y-4">
              {nomadClusters.length === 0 ? (
                <Card>
                  <EmptyState
                    title={tr('尚未创建 Nomad 集群', 'No Nomad Clusters Created')}
                    description={tr('创建 Nomad 集群后，可在此统一管理集群默认 Docker 配置模板和 Client 节点滚动升级。', 'Create a Nomad cluster to manage cluster-wide Docker defaults and rolling Client upgrades here.')}
                    action={
                      <Link
                        to="/nomad"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
                      >
                        <span>{tr('前往 Nomad 集群', 'Go to Nomad Clusters')}</span>
                      </Link>
                    }
                  />
                </Card>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#e3e8f1] bg-white px-5 py-3.5 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {tr('选择目标 Nomad 集群', 'Target Nomad Cluster')}
                    </div>
                    <div className="w-64">
                      <Select
                        size="sm"
                        aria-label={tr('选择 Nomad 集群', 'Select Nomad Cluster')}
                        value={selectedCluster?.id || ''}
                        onChange={(e) => {
                          setSelectedClusterId(e.target.value);
                          switchTab('clusters', { cluster: e.target.value });
                        }}
                      >
                        {nomadClusters.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.mode})
                          </option>
                        ))}
                      </Select>
                    </div>
                  </div>

                  <div className="grid gap-5 xl:grid-cols-2">
                    {/* Cluster Rolling Docker Upgrade */}
                    <Card
                      title={tr('集群级 Docker 滚动升级', 'Cluster Rolling Docker Upgrade')}
                      description={tr('先生成预演计划确认升级方式（原地热升 vs 疏散后升级），再逐台滚动执行，遇错自动熔断。', 'Preview upgrade strategy (in-place vs drain) per Client node, then roll out sequentially with fail-fast circuit breaking.')}
                    >
                      <div className="space-y-4 text-xs">
                        <div className="flex flex-wrap items-end gap-2">
                          <div className="w-56">
                            <Input
                              label={tr('目标 Docker 版本', 'Target Docker Version')}
                              placeholder={tr('例：27.5.1', 'e.g. 27.5.1')}
                              value={upgradeTargetVer}
                              onChange={(e) => {
                                setUpgradeTargetVer(e.target.value);
                                setUpgradePlan(null);
                              }}
                            />
                          </div>
                          {isAdmin && (
                            <Button loading={planBusy} disabled={!upgradeTargetVer.trim()} onClick={() => void handlePlanClusterUpgrade()}>
                              {tr('生成升级预演', 'Preview Upgrade Plan')}
                            </Button>
                          )}
                        </div>

                        {upgradePlan && (
                          <div className="space-y-3">
                            <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                              {tr(`预演结果（目标版本 ${upgradePlan.target_version}）`, `Upgrade Plan (Target: ${upgradePlan.target_version})`)}
                            </div>
                            {upgradePlan.items.length === 0 ? (
                              <div className="rounded-xl border border-dashed border-slate-200 p-3 text-slate-500 dark:border-slate-700">
                                {tr('该集群暂无 Client 节点。', 'No Client nodes in this cluster.')}
                              </div>
                            ) : (
                              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                                <table className="w-full text-left text-xs">
                                  <thead className="bg-slate-50 dark:bg-slate-950/60">
                                    <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                                      <th className="px-3 py-2">{tr('节点', 'Node')}</th>
                                      <th className="px-3 py-2">{tr('当前版本', 'Current')}</th>
                                      <th className="px-3 py-2">{tr('动作 / 方式', 'Action / Strategy')}</th>
                                      <th className="px-3 py-2">{tr('说明', 'Reason')}</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                    {upgradePlan.items.map((it) => (
                                      <tr key={it.node_id}>
                                        <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100">{it.node}</td>
                                        <td className="px-3 py-2 font-mono text-slate-600 dark:text-slate-300">
                                          {it.current_version || '-'} ({dockerModeLabelOf(it.mode, locale)})
                                        </td>
                                        <td className="px-3 py-2 whitespace-nowrap">
                                          {it.action === 'upgrade' ? (
                                            <Badge tone={it.kind === 'in_place' ? 'green' : 'amber'}>
                                              {it.kind === 'in_place' ? tr('升级 · 原地', 'Upgrade · In-place') : tr('升级 · 需疏散', 'Upgrade · Drain')}
                                            </Badge>
                                          ) : (
                                            <Badge tone="neutral">{tr('跳过', 'Skip')}</Badge>
                                          )}
                                        </td>
                                        <td className="px-3 py-2 text-slate-500">{it.reason}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        )}

                        {isAdmin && (
                          <div className="space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/60 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                            <label className="flex items-center gap-2">
                              <input type="checkbox" checked={upgradeDrain} onChange={(e) => setUpgradeDrain(e.target.checked)} />
                              <span>{tr('升级前强制疏散 Client 工作负载（推荐）', 'Drain Client workloads before upgrade (recommended)')}</span>
                            </label>
                            <label className="flex items-center gap-2">
                              <input type="checkbox" checked={upgradeConfirm} onChange={(e) => setUpgradeConfirm(e.target.checked)} />
                              <span>{tr('确认允许跨主版本升级', 'Confirm major version upgrade')}</span>
                            </label>
                            <label className="flex items-center gap-2">
                              <input type="checkbox" checked={upgradeAllowInt} onChange={(e) => setUpgradeAllowInt(e.target.checked)} />
                              <span>{tr('单机或无法疏散时允许容器短时中断', 'Allow brief container interruption when drain is impossible')}</span>
                            </label>
                            <div className="pt-1">
                              <Button
                                variant="primary"
                                loading={upgradeBusy}
                                disabled={!upgradeTargetVer.trim()}
                                onClick={() => void handleStartClusterUpgrade()}
                              >
                                {tr('执行集群滚动升级', 'Start Cluster Rolling Upgrade')}
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    </Card>

                    {/* Cluster Docker Defaults Template */}
                    <Card
                      title={tr('集群默认 Docker 配置模板', 'Cluster Docker Default Template')}
                      description={tr('作为该集群所有节点的基础默认配置；单台主机未显式覆盖的字段将继承此处配置。', 'Base configuration inherited by all hosts in this cluster unless overridden per host.')}
                      actions={
                        isAdmin && selectedCluster ? (
                          <Link
                            to={`/nomad?id=${encodeURIComponent(selectedCluster.id)}&tab=ops&sub=proxy`}
                            className="text-xs text-indigo-600 hover:underline dark:text-indigo-400"
                          >
                            {tr('配置集群代理 →', 'Cluster Proxy →')}
                          </Link>
                        ) : undefined
                      }
                    >
                      <div className="space-y-4 text-xs">
                        <div className="grid gap-3 sm:grid-cols-2 items-end">
                          <Input
                            label={tr('集群默认 Docker 版本（可选）', 'Cluster Default Docker Version (optional)')}
                            placeholder={tr('默认：最新版', 'Default: latest')}
                            disabled={!isAdmin || defaultsBusy}
                            value={clusterDefaultVer}
                            onChange={(e) => setClusterDefaultVer(e.target.value)}
                          />
                          <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-3 py-2 dark:border-slate-700">
                            <div>
                              <div className="font-medium text-slate-800 dark:text-slate-100">
                                {tr('缺失时自动安装 Docker', 'Auto-install when missing')}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {tr('部署或扩容 Nomad 时为缺少 Docker 的 Client 自动安装；版本留空则装最新版', 'Installs Docker on clients that lack it during Nomad deploys and joins; blank version installs the newest')}
                              </div>
                            </div>
                            <Switch
                              checked={clusterAutoInstall}
                              disabled={!isAdmin || defaultsBusy}
                              label={tr('缺失时自动安装 Docker', 'Auto-install when missing')}
                              onChange={setClusterAutoInstall}
                            />
                          </div>
                        </div>

                        <DockerDaemonConfigFields
                          value={clusterCfg}
                          onChange={setClusterCfg}
                          disabled={!isAdmin || defaultsBusy}
                          dataRootEditable
                          showPullProxy={false}
                        />

                        {isAdmin && (
                          <div className="flex justify-end pt-1">
                            <Button variant="primary" loading={defaultsBusy} onClick={() => void handleSaveClusterDefaults()}>
                              {tr('保存集群默认模板', 'Save Cluster Defaults')}
                            </Button>
                          </div>
                        )}

                        <div className="space-y-2.5 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-medium text-slate-800 dark:text-slate-100">{tr('节点同步状态', 'Host Sync Status')}</div>
                            <Button size="sm" variant="ghost" onClick={() => void loadClusterDockerHosts()}>
                              {tr('刷新', 'Refresh')}
                            </Button>
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {tr('保存模板只更新配置，不会自动改动主机。下面列出与模板不一致或缺少 Docker 的主机，可在此一次性处理。', 'Saving the template does not touch hosts. Hosts out of sync or without Docker are listed below.')}
                          </p>
                          {clusterDockerHosts.length === 0 ? (
                            <div className="text-slate-500">{tr('该集群暂无 Client 节点。', 'No Client nodes in this cluster.')}</div>
                          ) : (
                            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                              {clusterDockerHosts.map((h) => (
                                <li key={h.node_id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                                  <span className="font-medium text-slate-800 dark:text-slate-100">
                                    {h.node} <span className="font-mono text-slate-500">{h.version || ''}</span>
                                  </span>
                                  {h.mode === 'absent' ? (
                                    <Badge tone="amber">{tr('未安装 Docker', 'Docker missing')}</Badge>
                                  ) : h.config_state === 'synced' ? (
                                    <Badge tone="green">{tr('与模板一致', 'In sync')}</Badge>
                                  ) : h.config_state === 'pending' ? (
                                    <Badge tone="amber">{tr('待下发', 'Pending')}</Badge>
                                  ) : (
                                    <Badge tone="neutral">{tr('未记录', 'Unknown')}</Badge>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                          {isAdmin && pendingDockerHosts.length > 0 && (
                            <label className="flex items-center gap-2 pt-1 text-slate-700 dark:text-slate-200">
                              <input type="checkbox" checked={syncDrain} onChange={(e) => setSyncDrain(e.target.checked)} />
                              <span>{tr('下发前先疏散该节点上的工作负载（推荐，需要有其他可调度节点）', 'Drain workloads before restarting Docker (recommended; needs other schedulable nodes)')}</span>
                            </label>
                          )}
                          {isAdmin && (pendingDockerHosts.length > 0 || absentDockerHosts.length > 0) && (
                            <div className="flex flex-wrap gap-2 pt-1">
                              {pendingDockerHosts.length > 0 && (
                                <Button size="sm" variant="primary" loading={syncBusy} onClick={() => void handleApplyClusterDocker()}>
                                  {tr(`下发到 ${pendingDockerHosts.length} 台待同步主机`, `Apply to ${pendingDockerHosts.length} host(s)`)}
                                </Button>
                              )}
                              {absentDockerHosts.length > 0 && (
                                <Button size="sm" loading={syncBusy} onClick={() => void handleInstallMissingDocker()}>
                                  {tr(`为 ${absentDockerHosts.length} 台缺少 Docker 的节点安装`, `Install Docker on ${absentDockerHosts.length} host(s)`)}
                                </Button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </Card>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}
      <PasswordConfirmModal
        open={!!pendingPrune && pendingPrune.nodeId === nodeId}
        title={tr('确认删除 Docker 数据卷', 'Confirm Docker Volume Deletion')}
        description={pendingPrune?.description}
        onClose={() => setPendingPrune(null)}
        onConfirm={async (password) => { if (pendingPrune) await submitPrune(pendingPrune, password); }}
      />
      {selectedHost && exportVolumeTarget && (
        <VolumeExportModal
          open={Boolean(exportVolumeTarget)}
          title={tr(`导出 Local Volume：${exportVolumeTarget.name}`, `Export Local Volume: ${exportVolumeTarget.name}`)}
          targetLabel={selectedHost.name}
          volumeName={exportVolumeTarget.name}
          volumePath={exportVolumeTarget.mountpoint}
          sizeLabel={exportVolumeTarget.size}
          inUseItems={exportVolumeTarget.runningContainers}
          ticketEndpoint={buildDockerVolumeExportTicketPath(selectedHost.id, exportVolumeTarget.name)}
          downloadEndpoint={buildDockerVolumeExportDownloadPath(selectedHost.id, exportVolumeTarget.name)}
          onClose={() => setExportVolumeTarget(null)}
        />
      )}
      {selectedHost && importVolumeTarget && (
        <VolumeImportModal
          open={Boolean(importVolumeTarget)}
          kind="docker_local"
          title={
            importVolumeTarget.allowEditName
              ? tr('导入为新的 Docker Local Volume', 'Import into New Docker Local Volume')
              : tr(`导入 Local Volume：${importVolumeTarget.name}`, `Import Local Volume: ${importVolumeTarget.name}`)
          }
          nodeId={selectedHost.id}
          targetLabel={selectedHost.name}
          initialVolumeName={importVolumeTarget.name}
          allowEditVolumeName={importVolumeTarget.allowEditName}
          existingVolumes={inspectVolumes.map((v) => ({ name: v.name, nonEmpty: (v.size_bytes || 0) > 0 }))}
          volumePath={importVolumeTarget.mountpoint}
          nonEmpty={importVolumeTarget.nonEmpty}
          inUseItems={importVolumeTarget.runningContainers}
          buildImportEndpoint={() => `/api/v1/nodes/${encodeURIComponent(selectedHost.id)}/docker/volumes/import`}
          onClose={() => setImportVolumeTarget(null)}
          onSubmitted={(taskId, volName) => {
            setVolumeImportTask({ id: taskId, nodeId: selectedHost.id });
            openTask(taskId, tr(`导入 Local Volume: ${volName}`, `Import Local Volume: ${volName}`));
          }}
        />
      )}
    </div>
  );
}
