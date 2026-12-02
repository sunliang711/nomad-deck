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
  HardDrive,
  Layers,
  RefreshCw,
  Search,
  Server as ServerIcon,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { apiGet, apiPost, apiPut } from '../lib/api';
import {
  formatDockerBytes,
  formatDockerPortMapping,
  imageTargetRef,
  imageUsageStatus,
  isDanglingImage,
  isImageSelectable,
  summarizeImages,
  summarizeSelectedImages,
  summarizeVolumes,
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
  DockerDaemonConfigFields,
  DockerManagePanel,
  buildDockerConfigPayload,
  dockerConfigDraftFrom,
  dockerModeLabelOf,
  dockerStatusLabelOf,
  emptyDockerConfigDraft,
  type DockerConfigDraft,
} from '../components/DockerManageModal';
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
  SectionTabs,
  Select,
  StatusBadge,
  Switch,
} from '../components/UI';

type DockerTab = 'hosts' | 'clusters' | DockerHostTab;
type DiskDetails = 'images' | 'containers' | 'local-volumes';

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
  const { isAdmin } = useAuth();
  const { locale, tr } = useI18n();
  const { openTask } = useOpsDrawer();
  const askConfirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const tab: DockerTab = nodeId
    ? resolveTabParam(searchParams, isAdmin ? (['overview', 'config', 'inspect'] as const) : (['overview', 'inspect'] as const), 'overview')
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
  const [diskDetails, setDiskDetails] = useState<Partial<Record<DiskDetails, boolean>>>({});
  const [pruneOpts, setPruneOpts] = useState({
    build_cache: false,
    stopped_containers: false,
  });
  const [selectedImageRefs, setSelectedImageRefs] = useState<Set<string>>(() => new Set());
  const [imageFilter, setImageFilter] = useState<'all' | 'cleanable' | 'dangling'>('cleanable');
  const [imageQuery, setImageQuery] = useState('');
  const [pruneBusy, setPruneBusy] = useState(false);
  const lastInspectNodeRef = useRef<string>('');
  const stoppedContainersOptRef = useRef<boolean>(false);
  stoppedContainersOptRef.current = pruneOpts.stopped_containers;

  // Cluster policy & rolling upgrade
  const [selectedClusterId, setSelectedClusterId] = useState<string>(() => searchParams.get('cluster') || '');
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
        const allowStopped = stoppedContainersOptRef.current;

        lastInspectNodeRef.current = next?.node_id || targetNodeId;
        setInspectData(next);
        setSelectedImageRefs((cur) => {
          if (!isSameNodeRefresh) {
            return new Set(
              imgs
                .filter((img) => isDanglingImage(img) && isImageSelectable(img, allowStopped))
                .map((img) => imageTargetRef(img))
                .filter(Boolean),
            );
          }
          const validRefs = new Set(
            imgs
              .filter((img) => isImageSelectable(img, allowStopped))
              .map((img) => imageTargetRef(img))
              .filter(Boolean),
          );
          return new Set(Array.from(cur).filter((ref) => validRefs.has(ref)));
        });
        if (!isSameNodeRefresh) {
          setDiskDetails({});
          setImageFilter('cleanable');
          setImageQuery('');
        }
      } catch (ex: any) {
        setInspectErr(ex?.message || tr('采集宿主机 Docker 运行时状态失败', 'Failed to inspect host Docker runtime'));
        setInspectData(null);
      } finally {
        setInspectLoading(false);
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

  const allImagesSummary = useMemo(() => summarizeImages(inspectImages), [inspectImages]);
  const selectedImagesSummary = useMemo(
    () => summarizeSelectedImages(inspectImages, selectedImageRefs),
    [inspectImages, selectedImageRefs],
  );
  const danglingImages = useMemo(
    () => inspectImages.filter((img) => isDanglingImage(img) && isImageSelectable(img, pruneOpts.stopped_containers)),
    [inspectImages, pruneOpts.stopped_containers],
  );
  const cleanableImages = useMemo(
    () => inspectImages.filter((img) => isImageSelectable(img, pruneOpts.stopped_containers)),
    [inspectImages, pruneOpts.stopped_containers],
  );
  const cleanableImagesSummary = useMemo(() => summarizeImages(cleanableImages), [cleanableImages]);
  const volumeSummary = useMemo(() => summarizeVolumes(inspectVolumes), [inspectVolumes]);

  const dfImagesRow = useMemo(
    () => (inspectData?.disk_usage || []).find((r) => r.type.toLowerCase() === 'images'),
    [inspectData?.disk_usage],
  );
  const dfBuildCacheRow = useMemo(
    () => (inspectData?.disk_usage || []).find((r) => r.type.toLowerCase() === 'build cache'),
    [inspectData?.disk_usage],
  );
  const dfContainersRow = useMemo(
    () => (inspectData?.disk_usage || []).find((r) => r.type.toLowerCase() === 'containers'),
    [inspectData?.disk_usage],
  );
  const dfLocalVolumesRow = useMemo(
    () => (inspectData?.disk_usage || []).find((r) => r.type.toLowerCase() === 'local volumes'),
    [inspectData?.disk_usage],
  );

  const stoppedContainerCount = useMemo(
    () => (inspectData?.containers || []).filter((c) => c.state.toLowerCase() !== 'running').length,
    [inspectData?.containers],
  );

  const visibleImages = useMemo(() => {
    const q = imageQuery.trim().toLowerCase();
    return inspectImages.filter((img) => {
      if (imageFilter === 'cleanable' && !isImageSelectable(img, pruneOpts.stopped_containers)) return false;
      if (imageFilter === 'dangling' && !isDanglingImage(img)) return false;
      if (!q) return true;
      return (
        img.repository.toLowerCase().includes(q) ||
        img.tag.toLowerCase().includes(q) ||
        img.id.toLowerCase().includes(q)
      );
    });
  }, [inspectImages, imageFilter, imageQuery, pruneOpts.stopped_containers]);

  const visibleSelectableRefs = useMemo(
    () =>
      visibleImages
        .filter((img) => isImageSelectable(img, pruneOpts.stopped_containers))
        .map((img) => imageTargetRef(img))
        .filter(Boolean),
    [visibleImages, pruneOpts.stopped_containers],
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

  const handleStoppedContainersToggle = (checked: boolean) => {
    setPruneOpts((p) => ({ ...p, stopped_containers: checked }));
    if (!checked) {
      setSelectedImageRefs((prev) => {
        const stoppedOnlyRefs = new Set(
          inspectImages
            .filter((img) => imageUsageStatus(img) === 'stopped')
            .map((img) => imageTargetRef(img)),
        );
        if (stoppedOnlyRefs.size === 0) return prev;
        const next = new Set<string>();
        for (const ref of prev) {
          if (!stoppedOnlyRefs.has(ref)) next.add(ref);
        }
        return next;
      });
    }
  };

  const handlePrune = async () => {
    if (!selectedHost || inspectData?.node_id !== nodeId || pruneBusy) return;
    const selectedTargets = selectedImagesSummary.targets;
    if (selectedTargets.length === 0 && !pruneOpts.build_cache && !pruneOpts.stopped_containers) {
      toast.error(tr('请至少勾选一项清理范围或指定镜像', 'Select at least one cleanup scope or image'));
      return;
    }
    const nodeName = selectedHost.name;
    const partsZh: string[] = [];
    const partsEn: string[] = [];
    if (selectedTargets.length > 0) {
      const sz = formatDockerBytes(selectedImagesSummary.uniqueBytes);
      partsZh.push(`${selectedTargets.length} 个指定镜像（约 ${sz}）`);
      partsEn.push(`${selectedTargets.length} selected image(s) (~${sz})`);
    }
    if (pruneOpts.build_cache) {
      partsZh.push('构建缓存');
      partsEn.push('build cache');
    }
    if (pruneOpts.stopped_containers) {
      partsZh.push('已停止容器');
      partsEn.push('stopped containers');
    }
    const confirmed = await askConfirm(
      tr(
        `即将在主机「${nodeName}」上清理：${partsZh.join('、')}（绝不触碰持久化 Volume）。确认继续？`,
        `Run Docker prune on "${nodeName}" for: ${partsEn.join(', ')} (volumes are never touched). Continue?`,
      ),
      {
        title: tr('确认清理 Docker 冗余资源', 'Confirm Docker Prune'),
        confirmText: tr('开始清理', 'Start Prune'),
        danger: selectedTargets.length > 0 || pruneOpts.stopped_containers,
      },
    );
    if (!confirmed) return;
    setPruneBusy(true);
    try {
      const res = await apiPost(`/api/v1/nodes/${nodeId}/docker/prune`, {
        dangling_images: false,
        unused_images: false,
        build_cache: pruneOpts.build_cache,
        stopped_containers: pruneOpts.stopped_containers,
        images: selectedTargets,
      });
      if (res?.task?.id) {
        openTask(res.task.id, tr(`清理 Docker 资源：${nodeName}`, `Prune Docker: ${nodeName}`));
        toast.info(tr('已发起后台清理任务，完成后可点击「重新巡检」查看释放结果', 'Prune task started; click Re-inspect after completion to see freed space'));
      }
    } catch (ex: any) {
      toast.error(ex?.message || tr('发起 Docker 清理失败', 'Failed to start Docker prune'));
    } finally {
      setPruneBusy(false);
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
      case 'unused': return <Badge tone="green">{tr('可清理', 'Cleanable')}</Badge>;
    }
  };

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
                      ...(isAdmin ? [{ id: 'config', label: tr('配置与升级', 'Config & Upgrade') }] : []),
                      { id: 'inspect', label: tr('巡检与清理', 'Inspect & Prune') },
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
            <div className="grid gap-4 lg:grid-cols-2">
              <Card title={tr('引擎与宿主机信息', 'Engine & Host Information')}>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-3 text-xs">
                  <dt className="text-slate-500">{tr('Docker 版本', 'Docker Version')}</dt>
                  <dd className="m-0 break-all text-right font-mono text-slate-800 dark:text-slate-200">{selectedHost.docker_version || '-'}</dd>
                  <dt className="text-slate-500">{tr('管理模式', 'Management Mode')}</dt>
                  <dd className="m-0 text-right text-slate-800 dark:text-slate-200">{dockerModeLabelOf(selectedHost.docker_mode || 'absent', locale)}</dd>
                  <dt className="text-slate-500">{tr('引擎状态', 'Engine Status')}</dt>
                  <dd className="m-0 text-right text-slate-800 dark:text-slate-200">{!selectedHost.docker_mode || selectedHost.docker_mode === 'absent' ? tr('未安装', 'Not Installed') : dockerStatusLabelOf(selectedHost.docker_status, locale) || tr('待探测', 'Pending Probe')}</dd>
                  <dt className="text-slate-500">{tr('系统环境', 'Operating System')}</dt>
                  <dd className="m-0 break-words text-right text-slate-800 dark:text-slate-200">{selectedHost.os_info || '-'}</dd>
                  <dt className="text-slate-500">{tr('架构 / 包管理器', 'Architecture / Package Manager')}</dt>
                  <dd className="m-0 break-all text-right font-mono text-slate-800 dark:text-slate-200">{[selectedHost.arch, selectedHost.package_manager].filter(Boolean).join(' · ') || '-'}</dd>
                </dl>
              </Card>
              <Card title={tr('管理当前宿主机', 'Manage This Host')}>
                <div className="space-y-5 text-xs">
                  {isAdmin && (
                    <div className="space-y-2">
                      <div className="font-medium text-slate-800 dark:text-slate-200">{tr('配置与升级', 'Config & Upgrade')}</div>
                      <p className="text-slate-500 dark:text-slate-400">{tr('安装、接管或升级当前主机的 Docker，管理镜像加速与拉取代理。', 'Install, adopt or upgrade Docker on this host and manage registry mirrors and pull proxy.')}</p>
                      <Button onClick={() => switchTab('config')}>
                        <Container className="h-3.5 w-3.5" />
                        {selectedHost.docker_mode && selectedHost.docker_mode !== 'absent' ? tr('配置与升级', 'Config & Upgrade') : tr('安装 Docker', 'Install Docker')}
                      </Button>
                    </div>
                  )}
                  <div className="space-y-2">
                    <div className="font-medium text-slate-800 dark:text-slate-200">{tr('巡检与清理', 'Inspect & Prune')}</div>
                    <p className="text-slate-500 dark:text-slate-400">{tr('查看当前主机的磁盘占用、镜像、容器与配置差异。', 'Inspect disk usage, images, containers and config drift on this host.')}</p>
                    <Button onClick={() => switchTab('inspect')}>
                      <HardDrive className="h-3.5 w-3.5" />
                      {tr('查看运行时', 'Inspect Runtime')}
                    </Button>
                  </div>
                </div>
              </Card>
            </div>
          )}

          {tab === 'hosts' && (
            <Card
              title={tr('宿主机 Docker Engine 状态矩阵', 'Host Docker Engine Matrix')}
              description={tr('查看并管理所有纳管 Linux 主机上的容器引擎；业务容器请前往 Nomad Job 中心部署和观测。', 'View and manage Docker Engines across all managed Linux hosts; manage business containers in Nomad Job Center.')}
              actions={
                <div className="flex flex-wrap items-center gap-2">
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
                        <th className="py-2.5 pr-4">{tr('主机 / 地址', 'Host / Address')}</th>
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
                          <td className="py-3 pr-4">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <ServerIcon className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                              <Link to={dockerHostPath(n.id, 'overview', searchParams)} className="text-[13px] font-semibold text-indigo-600 hover:underline dark:text-indigo-400">{n.name}</Link>
                              {n.is_control_plane_host && (
                                <span className="inline-flex items-center gap-0.5">
                                  <Badge tone={n.control_plane_in_docker ? 'amber' : 'neutral'}>
                                    {tr('控制面同机', 'Control Plane Host')}
                                  </Badge>
                                  <InfoTip
                                    text={
                                      n.control_plane_in_docker
                                        ? tr(
                                            '该主机与 NomadDeck 控制面同机，且当前控制面运行在 Docker 容器中：请勿在此重装或重启该主机 Docker，否则会中断控制面服务。',
                                            'Co-located with NomadDeck control plane running inside a Docker container: do not reinstall or restart Docker here, as it will interrupt the control plane.',
                                          )
                                        : tr(
                                            '该主机与 NomadDeck 控制面同机；当前控制面以宿主机进程运行，未运行在 Docker 容器中，操作该主机 Docker 不会中断控制面。',
                                            'Co-located with NomadDeck control plane running natively on the host (not in Docker); Docker operations here will not interrupt the control plane.',
                                          )
                                    }
                                  />
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                              {n.ssh_user}@{n.host}:{n.ssh_port}
                            </div>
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
                              {n.docker_mode && n.docker_mode !== 'absent' && (
                                <Button
                                  size="sm"
                                  onClick={() => {
                                    switchTab('inspect', { node: n.id });
                                  }}
                                >
                                  <HardDrive className="h-3.5 w-3.5" />
                                  <span>{tr('巡检与清理', 'Inspect & Prune')}</span>
                                </Button>
                              )}
                              {isAdmin && (
                                <Button
                                  size="sm"
                                  variant={!n.docker_mode || n.docker_mode === 'absent' ? 'primary' : 'secondary'}
                                  onClick={() => {
                                    switchTab('config', { node: n.id });
                                  }}
                                >
                                  <Container className="h-3.5 w-3.5" />
                                  <span>
                                    {!n.docker_mode || n.docker_mode === 'absent'
                                      ? tr('安装 Docker', 'Install Docker')
                                      : tr('配置与升级', 'Config & Upgrade')}
                                  </span>
                                </Button>
                              )}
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
              description={tr('安装或升级当前宿主机的 Docker Engine、接管外部安装，或配置 daemon.json 镜像加速与拉取代理。', 'Install or upgrade Docker Engine on this host, adopt an existing engine, or configure daemon.json mirrors and pull proxy.')}
            >
              <DockerManagePanel
                node={{ id: selectedHost.id, name: selectedHost.name }}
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
                            const detail = type === 'local volumes' ? 'local-volumes' : type;
                            const counts: Record<DiskDetails, number> = {
                              images: inspectImages.length,
                              containers: inspectData.containers.length,
                              'local-volumes': inspectVolumes.length,
                            };
                            const hasDetails = detail === 'images' || detail === 'containers' || detail === 'local-volumes';
                            const expanded = hasDetails && !!diskDetails[detail];
                            const CardTag = hasDetails ? 'button' : 'div';
                            return (
                              <CardTag
                                key={row.type}
                                {...(hasDetails && {
                                  type: 'button' as const,
                                  'aria-expanded': expanded,
                                  'aria-controls': expanded ? `docker-${detail}-details` : undefined,
                                  onClick: () => setDiskDetails((current) => ({ ...current, [detail]: !current[detail] })),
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

                      {/* Read-only image inventory */}
                      {diskDetails.images && (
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
                          {inspectImages.length === 0 ? (
                            <div className="rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-500 dark:border-slate-700">
                              {tr('当前宿主机没有本地镜像。', 'No local images found on this host.')}
                            </div>
                          ) : (
                            <div className="max-h-72 overflow-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950/60">
                              <table className="w-full min-w-[640px] text-left text-xs">
                                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950">
                                  <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                                    <th className="px-3 py-2">{tr('镜像仓库', 'Repository')}</th>
                                    <th className="px-3 py-2">{tr('标签', 'Tag')}</th>
                                    <th className="px-3 py-2">{tr('状态', 'Status')}</th>
                                    <th className="px-3 py-2">{tr('大小', 'Size')}</th>
                                    <th className="px-3 py-2">{tr('创建时间', 'Created')}</th>
                                    <th className="px-3 py-2">{tr('镜像 ID', 'Image ID')}</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                  {inspectImages.map((img, idx) => (
                                    <tr key={`${img.id}-${img.repository}-${img.tag}-${idx}`}>
                                      <td className="px-3 py-2 font-mono text-slate-800 dark:text-slate-200">{img.repository}</td>
                                      <td className="px-3 py-2">
                                        <Badge tone={img.tag === '<none>' ? 'amber' : 'neutral'}>{img.tag}</Badge>
                                      </td>
                                      <td className="px-3 py-2 whitespace-nowrap">{renderImageUsageBadge(imageUsageStatus(img))}</td>
                                      <td className="px-3 py-2 font-mono tabular-nums text-slate-700 dark:text-slate-300">{img.size}</td>
                                      <td className="px-3 py-2 text-slate-500">{img.created}</td>
                                      <td className="px-3 py-2 font-mono text-[11px] text-slate-500">{img.id}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Containers (Nomad vs Orphan) */}
                      {diskDetails.containers && (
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
                                    <th className="px-3 py-2">{tr('容器名称 / ID', 'Container / ID')}</th>
                                    <th className="px-3 py-2">{tr('镜像', 'Image')}</th>
                                    <th className="px-3 py-2">{tr('状态', 'State')}</th>
                                    <th className="px-3 py-2">{tr('归属来源', 'Ownership')}</th>
                                    <th className="px-3 py-2">{tr('端口映射', 'Port Mappings')}</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                  {inspectData.containers.map((c) => (
                                    <tr key={c.id}>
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

                      {diskDetails['local-volumes'] && (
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
                            <button
                              type="button"
                              onClick={() => setDiskDetails((current) => ({ ...current, 'local-volumes': false }))}
                              className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                            >
                              <span>{tr('收起', 'Collapse')}</span>
                              <ChevronUp className="h-3 w-3" />
                            </button>
                          </div>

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
                                      <th className="px-3 py-2">{tr('Volume 名称', 'Volume Name')}</th>
                                      <th className="px-3 py-2">{tr('驱动 / 挂载路径', 'Driver / Mountpoint')}</th>
                                      <th className="px-3 py-2">{tr('容器关联 (Links)', 'Links')}</th>
                                      <th className="px-3 py-2 text-right">{tr('大小', 'Size')}</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                    {inspectVolumes.map((vol) => (
                                      <tr key={vol.name}>
                                        <td className="px-3 py-2 font-mono text-slate-800 dark:text-slate-200 break-all max-w-[260px]">
                                          {vol.name}
                                        </td>
                                        <td className="px-3 py-2">
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <Badge tone="neutral">{vol.driver || 'local'}</Badge>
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
                                          {vol.links > 0 ? (
                                            <Badge tone="blue">{tr(`已关联 ${vol.links} 个容器`, `${vol.links} linked`)}</Badge>
                                          ) : (
                                            <Badge tone="amber">{tr('未关联 (0)', 'Unlinked (0)')}</Badge>
                                          )}
                                        </td>
                                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                                          {vol.size || '-'}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                  <tfoot className="border-t border-slate-200 bg-slate-50/90 font-medium dark:border-slate-800 dark:bg-slate-900/80">
                                    <tr>
                                      <td colSpan={3} className="px-3 py-2 text-slate-600 dark:text-slate-300">
                                        {tr(`合计 ${volumeSummary.count} 个 Local Volume`, `Total ${volumeSummary.count} local volume(s)`)}
                                        {dfLocalVolumesRow?.reclaimable
                                          ? ` · ${tr('可回收：', 'Reclaimable: ')}${dfLocalVolumesRow.reclaimable}`
                                          : ''}
                                      </td>
                                      <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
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
                    </div>

                    {/* Safe Prune Panel */}
                    {isAdmin && (
                      <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700 space-y-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                            <Trash2 className="h-4 w-4 text-rose-500" />
                            <span>{tr('安全清理', 'Safe Cleanup')}</span>
                          </div>
                          <span className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                            {tr('保留数据卷', 'Data volumes preserved')}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-lg bg-slate-50 px-3 py-2.5 dark:bg-slate-900/70">
                          <span className="inline-flex items-baseline gap-1.5 text-xs text-emerald-700 dark:text-emerald-300">
                            <strong className="text-xl font-semibold tabular-nums">{formatDockerBytes(cleanableImagesSummary.uniqueBytes)}</strong>
                            {tr('预计可回收', 'Estimated reclaimable')}
                          </span>
                          <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                            {tr(
                              `${cleanableImagesSummary.count} 个镜像可清理 · 镜像总大小 ${inspectData.total_images_size || formatDockerBytes(allImagesSummary.uniqueBytes)}`,
                              `${cleanableImagesSummary.count} cleanable · ${inspectData.total_images_size || formatDockerBytes(allImagesSummary.uniqueBytes)} total image size`,
                            )}
                            <InfoTip text={tr(
                              `估算按镜像 ID 去重，实际释放空间取决于共享层。${dfImagesRow ? ` Docker 报告占用 ${dfImagesRow.size}，可回收 ${dfImagesRow.reclaimable}。` : ''}`,
                              `The estimate counts each image ID once. Actual savings depend on shared layers.${dfImagesRow ? ` Docker reports ${dfImagesRow.size} used and ${dfImagesRow.reclaimable} reclaimable.` : ''}`,
                            )} />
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
                              <table className="w-full table-fixed text-left text-xs">
                                <thead className="sticky top-0 z-10 bg-slate-50 text-slate-600 dark:bg-slate-900 dark:text-slate-400">
                                  <tr>
                                    <th scope="col" className="w-8 px-2 py-2 sm:w-10 sm:px-3">
                                      <input
                                        type="checkbox"
                                        aria-label={tr('勾选当前列表的可清理镜像', 'Select cleanable images in the current list')}
                                        checked={allVisibleSelectableChecked}
                                        disabled={visibleSelectableRefs.length === 0}
                                        onChange={(e) => toggleAllVisibleImages(e.target.checked)}
                                      />
                                    </th>
                                    <th scope="col" className="px-2 py-2 font-medium">{tr('镜像 / 标签', 'Image / tag')}</th>
                                    <th scope="col" className="w-20 px-1 py-2 font-medium sm:w-32 sm:px-2">{tr('状态', 'Status')}</th>
                                    <th scope="col" className="w-16 px-2 py-2 text-right font-medium sm:w-24 sm:px-3">{tr('大小', 'Size')}</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                                  {visibleImages.map((img, idx) => {
                                    const ref = imageTargetRef(img);
                                    const usage = imageUsageStatus(img);
                                    const selectable = isImageSelectable(img, pruneOpts.stopped_containers) && Boolean(ref);
                                    const checked = selectable && selectedImageRefs.has(ref);
                                    const disabledHint = usage === 'running'
                                      ? tr('正在被运行容器使用', 'Referenced by a running container')
                                      : usage === 'stopped' && !pruneOpts.stopped_containers
                                        ? tr('被已停止容器引用，请先勾选「已停止容器」', 'Referenced by a stopped container. Enable Stopped containers first.')
                                        : undefined;
                                    const containers = [...(img.running_containers || []), ...(img.stopped_containers || [])];
                                    return (
                                      <tr key={`${ref || img.id}-${idx}`} className={checked ? 'bg-indigo-50/60 dark:bg-indigo-500/10' : undefined}>
                                        <td className="px-2 py-2 align-top sm:px-3">
                                          <input
                                            type="checkbox"
                                            aria-label={tr(`选择镜像 ${ref || img.id}`, `Select image ${ref || img.id}`)}
                                            checked={checked}
                                            disabled={!selectable}
                                            title={disabledHint}
                                            onChange={(e) => toggleImageRef(ref, e.target.checked)}
                                          />
                                        </td>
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

                        <details key={nodeId} open={stoppedContainerCount > 0 || Number.parseFloat(dfBuildCacheRow?.reclaimable || '') > 0}>
                          <summary className="w-fit cursor-pointer rounded-sm text-xs font-medium text-slate-700 dark:text-slate-300">
                            {tr('其他清理项', 'Other cleanup items')}
                          </summary>
                          <div className="grid gap-2 sm:grid-cols-2 mt-2 text-xs">
                            <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 px-3 py-2 dark:border-slate-800 cursor-pointer">
                              <span className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={pruneOpts.build_cache}
                                  onChange={(e) => setPruneOpts((p) => ({ ...p, build_cache: e.target.checked }))}
                                />
                                <span className="font-medium text-slate-800 dark:text-slate-200">
                                  {tr('构建缓存 (build cache)', 'Build cache')}
                                </span>
                              </span>
                              <span className="font-mono text-[11px] text-slate-500">
                                {dfBuildCacheRow
                                  ? tr(`占用 ${dfBuildCacheRow.size} · 可回收 ${dfBuildCacheRow.reclaimable}`, `${dfBuildCacheRow.size} · ${dfBuildCacheRow.reclaimable} reclaimable`)
                                  : tr('按需清理', 'On demand')}
                              </span>
                            </label>
                            <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 px-3 py-2 dark:border-slate-800 cursor-pointer">
                              <span className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={pruneOpts.stopped_containers}
                                  onChange={(e) => handleStoppedContainersToggle(e.target.checked)}
                                />
                                <span className="font-medium text-slate-800 dark:text-slate-200">
                                  {tr('已停止容器', 'Stopped containers')}
                                </span>
                              </span>
                              <span className="font-mono text-[11px] text-slate-500">
                                {tr(`当前 ${stoppedContainerCount} 个`, `${stoppedContainerCount} stopped`)}
                                {dfContainersRow?.reclaimable ? ` · ${dfContainersRow.reclaimable}` : ''}
                              </span>
                            </label>
                          </div>
                        </details>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                            <span aria-live="polite">
                              <strong className="font-medium text-slate-800 dark:text-slate-100">
                                {tr(`已选 ${selectedImagesSummary.count} 个镜像`, `${selectedImagesSummary.count} image(s) selected`)}
                              </strong>
                              {selectedImagesSummary.count > 0 && tr(
                                ` · 预计回收 ${formatDockerBytes(selectedImagesSummary.uniqueBytes)}`,
                                ` · Estimated ${formatDockerBytes(selectedImagesSummary.uniqueBytes)}`,
                              )}
                              {pruneOpts.build_cache && tr(' · 构建缓存', ' · Build cache')}
                              {pruneOpts.stopped_containers && tr(' · 已停止容器', ' · Stopped containers')}
                            </span>
                            {selectedImagesSummary.count > 0 && (
                              <Button variant="ghost" size="sm" onClick={() => setSelectedImageRefs(new Set())}>
                                {tr('清空镜像勾选', 'Clear image selection')}
                              </Button>
                            )}
                          </div>
                          <Button
                            variant="danger-outline"
                            size="sm"
                            loading={pruneBusy}
                            disabled={
                              pruneBusy ||
                              (selectedImagesSummary.targets.length === 0 &&
                                !pruneOpts.build_cache &&
                                !pruneOpts.stopped_containers)
                            }
                            onClick={() => void handlePrune()}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{tr('确认清理', 'Review cleanup')}</span>
                          </Button>
                        </div>
                      </div>
                    )}

                    {/* Config Drift Diff */}
                    <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                          <Layers className="h-4 w-4 text-indigo-500" />
                          <span>{tr('配置一致性对比', 'Daemon Configuration Diff')}</span>
                          {inspectData.config_path && (
                            <span className="font-mono text-[11px] font-normal text-slate-500">{inspectData.config_path}</span>
                          )}
                        </div>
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
                      </div>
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
                    </div>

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
                              placeholder="27.5.1"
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
                    >
                      <div className="space-y-4 text-xs">
                        <div className="grid gap-3 sm:grid-cols-2 items-end">
                          <Input
                            label={tr('集群默认 Docker 版本（可选）', 'Cluster Default Docker Version (optional)')}
                            placeholder={settings['defaults.docker_version'] || '27.5.1'}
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
                                {tr('开启时需填写上方默认版本', 'Requires default version above')}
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
                          systemPullProxyEnabled={Boolean(settings['proxy.use_for_docker_pull'])}
                          inheritLabel={tr('沿用全局系统代理开关', 'Inherit System Pull Proxy Setting')}
                        />

                        {isAdmin && (
                          <div className="flex justify-end pt-1">
                            <Button variant="primary" loading={defaultsBusy} onClick={() => void handleSaveClusterDefaults()}>
                              {tr('保存集群默认模板', 'Save Cluster Defaults')}
                            </Button>
                          </div>
                        )}
                      </div>
                    </Card>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
