import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  listClusters,
  getCluster,
  deleteCluster,
  planClusterUninstall,
  type Cluster,
  type ClusterGate,
  type ClusterMember,
} from '../../api/clusters.ts';
import { getConsulStatus, listConsulSnapshots, type ConsulSnapshot } from '../../api/consul.ts';
import { listNodes, type Node as HostNode } from '../../api/nodes.ts';
import { getSettings } from '../../api/settings.ts';
import { useConfirm } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { useOpsDrawer } from '../../lib/opsDrawer';
import { isTaskActiveStatus } from '../../lib/actionLabels';
import {
  buildTabSearchParams,
  CONSUL_CLUSTER_KEY,
  readStoredSelection,
  resolveClusterSelection,
  resolveTabParam,
  writeStoredSelection,
} from '../../lib/selectionMemory';
import type { UninstallPlan } from '../../components/UninstallClusterModal';

export function useConsulPage() {
  const { isAdmin } = useAuth();
  const { locale, isEn, tr } = useI18n();
  const { openTask, openNodeLogs, tasks } = useOpsDrawer();
  const toast = useToast();
  const askConfirm = useConfirm();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryId = searchParams.get('id') || '';

  const [clusters, setClusters] = useState<Cluster[]>([]);
  const [nodes, setNodes] = useState<HostNode[]>([]);
  const [selectedId, setSelectedId] = useState(() => queryId || readStoredSelection(CONSUL_CLUSTER_KEY));
  const [loadingList, setLoadingList] = useState(true);
  const selectionRef = useRef(selectedId);
  selectionRef.current = selectedId;

  const tab = resolveTabParam(
    searchParams,
    isAdmin
      ? (['status', 'ops', 'services', 'kv', 'governance', 'snapshots'] as const)
      : (['status', 'services', 'kv', 'governance', 'snapshots'] as const),
    'status',
  );
  const setTab = useCallback(
    (nextTab: string) => {
      const next = buildTabSearchParams(searchParams, nextTab, 'status');
      if (next.toString() !== searchParams.toString()) {
        setSearchParams(next);
      }
    },
    [searchParams, setSearchParams],
  );
  const [opsSubTab, setOpsSubTab] = useState<'actions' | 'config' | 'proxy'>('actions');

  useEffect(() => {
    if (queryId && clusters.some((c) => c.id === queryId)) {
      setSelectedId(queryId);
    }
  }, [queryId, clusters]);

  useEffect(() => {
    if (selectedId && clusters.some((c) => c.id === selectedId)) {
      writeStoredSelection(CONSUL_CLUSTER_KEY, selectedId);
    }
  }, [selectedId, clusters]);

  const [clusterDetail, setClusterDetail] = useState<Cluster | null>(null);
  const [status, setStatus] = useState<Record<string, unknown> | null>(null);
  const [members, setMembers] = useState<ClusterMember[]>([]);
  const [snapshots, setSnapshots] = useState<ConsulSnapshot[]>([]);
  const [err, setErr] = useState('');

  const [deployVer, setDeployVer] = useState('latest');
  const [upVer, setUpVer] = useState('latest');
  const [proxyEnabled, setProxyEnabled] = useState(false);
  const [confirmSwap, setConfirmSwap] = useState(false);

  const [showCreate, setShowCreate] = useState(false);
  const [showJoin, setShowJoin] = useState(false);
  const [nodeConfigTarget, setNodeConfigTarget] = useState<ClusterMember | null>(null);
  const [gateView, setGateView] = useState<ClusterGate | null>(null);
  const [uninstallPlan, setUninstallPlan] = useState<UninstallPlan | null>(null);
  const [uiLogin, setUiLogin] = useState<{ url: string; secret_id: string; label?: string } | null>(null);
  const [revealedToken, setRevealedToken] = useState('');
  const [pwAction, setPwAction] = useState<null | { title: string; onSubmit: (pw: string) => Promise<void> }>(null);
  const [dlModal, setDlModal] = useState<null | { title: string; run: (pw: string, passphrase: string) => Promise<void> }>(null);
  const [dlPw, setDlPw] = useState('');
  const [dlPass, setDlPass] = useState('');
  const [dlErr, setDlErr] = useState('');
  const [snapPass, setSnapPass] = useState('');
  const [snapFile, setSnapFile] = useState<File | null>(null);

  const loadList = useCallback(async () => {
    try {
      const [cr, nr, sr] = await Promise.all([
        listClusters({ type: 'consul' }),
        listNodes().catch(() => ({ nodes: [] })),
        getSettings().catch(() => ({ settings: {} })),
      ]);
      const list = cr.clusters || [];
      setClusters(list);
      setNodes(nr.nodes || []);
      const s = (sr.settings || {}) as Record<string, unknown>;
      const defVer = String(s['defaults.consul_version'] || '').trim();
      if (defVer) {
        setDeployVer(defVer);
        setUpVer(defVer);
      }
      setProxyEnabled(Boolean(s['proxy.enabled'] && (s['proxy.use_for_consul'] ?? s['proxy.use_for_releases'])));
      const next = resolveClusterSelection(list, queryId, selectionRef.current, readStoredSelection(CONSUL_CLUSTER_KEY));
      if (next !== selectionRef.current) setSelectedId(next);
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : tr('加载 Consul 集群列表失败', 'Failed to load Consul clusters'));
    } finally {
      setLoadingList(false);
    }
  }, [queryId, tr]);

  const loadDetail = useCallback(async () => {
    if (!selectedId) {
      setClusterDetail(null);
      setMembers([]);
      setStatus(null);
      setSnapshots([]);
      return;
    }
    try {
      const [detailRes, statusRes, snapRes] = await Promise.all([
        getCluster(selectedId),
        getConsulStatus(selectedId).catch(() => ({ status: null })),
        listConsulSnapshots(selectedId).catch(() => ({ snapshots: [] })),
      ]);
      setClusterDetail(detailRes.cluster || null);
      setMembers(detailRes.nodes || []);
      setStatus(statusRes.status || null);
      setSnapshots(snapRes.snapshots || []);
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : tr('加载 Consul 集群详情失败', 'Failed to load Consul cluster detail'));
    }
  }, [selectedId, tr]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const prevActiveCount = useRef(0);
  useEffect(() => {
    const activeCount = tasks.filter((t) => t.target_id === selectedId && isTaskActiveStatus(t.status)).length;
    if (prevActiveCount.current > 0 && activeCount === 0) {
      void loadList();
      void loadDetail();
    }
    prevActiveCount.current = activeCount;
  }, [tasks, selectedId, loadList, loadDetail]);

  useEffect(() => {
    if (!selectedId) return;
    const timer = window.setInterval(() => {
      void loadDetail();
    }, 30000);
    return () => window.clearInterval(timer);
  }, [selectedId, loadDetail]);

  const cluster = clusterDetail || clusters.find((c) => c.id === selectedId) || null;
  const clusterNodes = (() => {
    const liveMap = new Map<string, Record<string, unknown>>();
    const statusMembers = Array.isArray(status?.members) ? (status.members as Array<Record<string, unknown>>) : [];
    for (const m of statusMembers) liveMap.set(String(m.node_id || ''), m);
    return members.map((m) => ({
      ...m,
      ...(liveMap.get(m.node_id) || {}),
    }));
  })();

  const nodeConfigs = (() => {
    const out: Record<string, unknown> = {};
    for (const m of members) {
      out[m.node_id] = m.config || {};
    }
    return out;
  })();

  const onUninstall = async () => {
    if (!cluster) return;
    try {
      const hasAnyInstalled = clusterNodes.some((n) => Boolean(n.installed_version) || n.install_state === 'installed');
      if (cluster.init_state === 'uninitialized' && !hasAnyInstalled) {
        const ok = await askConfirm(
          tr(`确定删除未部署的 Consul 集群「${cluster.name}」吗？`, `Delete undeployed Consul cluster "${cluster.name}"?`),
          { title: tr('删除未部署集群', 'Delete Cluster'), danger: true },
        );
        if (!ok) return;
        await deleteCluster(cluster.id);
        toast.success(tr('集群已删除', 'Cluster deleted'));
        await loadList();
        return;
      }
      const planRes = await planClusterUninstall(cluster.id);
      setUninstallPlan(planRes.plan);
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : tr('加载卸载计划失败', 'Failed to plan uninstall'));
    }
  };

  return {
    isAdmin,
    locale,
    isEn,
    tr,
    toast,
    askConfirm,
    openTask,
    openNodeLogs,
    tasks,
    clusters,
    nodes,
    selectedId,
    setSelectedId,
    loadingList,
    tab,
    setTab,
    opsSubTab,
    setOpsSubTab,
    cluster,
    status,
    clusterNodes,
    nodeConfigs,
    snapshots,
    err,
    setErr,
    deployVer,
    setDeployVer,
    upVer,
    setUpVer,
    proxyEnabled,
    confirmSwap,
    setConfirmSwap,
    showCreate,
    setShowCreate,
    showJoin,
    setShowJoin,
    nodeConfigTarget,
    setNodeConfigTarget,
    gateView,
    setGateView,
    uninstallPlan,
    setUninstallPlan,
    uiLogin,
    setUiLogin,
    revealedToken,
    setRevealedToken,
    pwAction,
    setPwAction,
    dlModal,
    setDlModal,
    dlPw,
    setDlPw,
    dlPass,
    setDlPass,
    dlErr,
    setDlErr,
    snapPass,
    setSnapPass,
    snapFile,
    setSnapFile,
    loadList,
    loadDetail,
    onUninstall,
  };
}

export type ConsulPageState = ReturnType<typeof useConsulPage>;
