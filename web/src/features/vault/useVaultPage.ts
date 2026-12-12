import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { listClusters, getCluster, deleteCluster, planClusterUninstall, type ClusterMember } from '../../api/clusters.ts';
import { listNodes } from '../../api/nodes.ts';
import { getSettings } from '../../api/settings.ts';
import { getVaultStatus, listVaultSnapshots, listKeyGenerations, generateVaultRootToken, createVaultUILogin, listVaultAuth, listVaultPolicies, getVaultPolicy, listKVMounts } from '../../api/vault.ts';
import { useConfirm } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { useOpsDrawer } from '../../lib/opsDrawer';
import {
  buildTabSearchParams,
  readStoredSelection,
  resolveClusterSelection,
  resolveTabParam,
  VAULT_CLUSTER_KEY,
  writeStoredSelection,
} from '../../lib/selectionMemory';
import type { UninstallPlan } from '../../components/UninstallClusterModal';

/**
 * State of the Vault clusters page: cluster list and selection, the live
 * detail of the selected cluster, the Auth / Policy / KV data and the state
 * of the page's dialogs. Tabs and dialogs read it; it stays with the page so
 * drafts survive switching tabs.
 */
export function useVaultPage() {
  const { isAdmin } = useAuth();
  const { locale, isEn, tr } = useI18n();
  const { openTask, openNodeLogs, tasks } = useOpsDrawer();
  const toast = useToast();
  const askConfirm = useConfirm();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryId = searchParams.get('id') || '';
  const [clusters, setClusters] = useState<any[]>([]);
  const [nodes, setNodes] = useState<any[]>([]);
  const [selectedId, setSelectedId] = useState(() => queryId || readStoredSelection(VAULT_CLUSTER_KEY));
  const [loadingList, setLoadingList] = useState(true);
  const selectionRef = useRef(selectedId);
  selectionRef.current = selectedId;
  const tab = resolveTabParam(
    searchParams,
    isAdmin
      ? (['status', 'ops', 'custody', 'snapshots', 'manage'] as const)
      : (['status', 'custody', 'snapshots', 'manage'] as const),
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

  useEffect(() => {
    if (queryId && clusters.some((c: any) => c.id === queryId)) {
      setSelectedId(queryId);
    }
  }, [queryId, clusters]);

  useEffect(() => {
    if (selectedId && clusters.some((c: any) => c.id === selectedId)) {
      writeStoredSelection(VAULT_CLUSTER_KEY, selectedId);
    }
  }, [selectedId, clusters]);
  const [status, setStatus] = useState<any>(null);
  const [custodyData, setCustodyData] = useState<any>(null);
  // Members as stored by the control plane; unlike the live status they carry the install state.
  const [members, setMembers] = useState<ClusterMember[]>([]);
  const [snapshots, setSnapshots] = useState<any[]>([]);
  const [gens, setGens] = useState<any[]>([]);
  const [auths, setAuths] = useState<any[]>([]);
  const [showAuth, setShowAuth] = useState(false);
  const [authForm, setAuthForm] = useState({ path: '', type: 'userpass', description: '' });
  const [policies, setPolicies] = useState<any[]>([]);
  const [selectedPolicy, setSelectedPolicy] = useState('');
  const [policyIsNew, setPolicyIsNew] = useState(false);
  const [policyLoading, setPolicyLoading] = useState(false);
  const [policyEdit, setPolicyEdit] = useState({ name: '', rules: '' });
  const [mounts, setMounts] = useState<any[]>([]);
  const [manageTab, setManageTab] = useState<'kv' | 'policies' | 'auth'>('kv');
  const [kvMount, setKvMount] = useState('');
  const [showKVMount, setShowKVMount] = useState(false);
  const [kvMountForm, setKvMountForm] = useState({ path: '', description: '' });
  const [gateView, setGateView] = useState<any>(null);
  const [err, setErr] = useState('');
  const [rootToken, setRootToken] = useState('');
  const [revokingRootToken, setRevokingRootToken] = useState(false);
  const [uiLoginModal, setUiLoginModal] = useState<{ url: string; targetLabel: string; wrapTTL: number; tokenTTL: string } | null>(null);
  const [uninstallPlan, setUninstallPlan] = useState<UninstallPlan | null>(null);

  // Create wizard
  const [showCreate, setShowCreate] = useState(false);
  const [deployVer, setDeployVer] = useState('latest');
  const [proxyEnabled, setProxyEnabled] = useState(false);
  const [joinBusy, setJoinBusy] = useState(false);
  const [deployConfirmSwap, setDeployConfirmSwap] = useState(false);
  const [upVer, setUpVer] = useState('');
  const [showJoin, setShowJoin] = useState(false);
  const [joinNodeId, setJoinNodeId] = useState('');
  const [joinAdvertiseAddr, setJoinAdvertiseAddr] = useState('');
  const [joinClusterAddr, setJoinClusterAddr] = useState('');
  const [confirmSwap, setConfirmSwap] = useState(false);
  const [snapPass, setSnapPass] = useState('');
  const [snapFile, setSnapFile] = useState<File | null>(null);
  const [pwAction, setPwAction] = useState<{ title: string; run: (pw: string) => Promise<void> } | null>(null);
  const [dlModal, setDlModal] = useState<{ title: string; run: (pw: string, passphrase: string) => Promise<void> } | null>(null);
  const [dlPw, setDlPw] = useState('');
  const [dlPass, setDlPass] = useState('');
  const [dlBusy, setDlBusy] = useState(false);
  const [dlErr, setDlErr] = useState('');

  const loadList = useCallback(async () => {
    try {
      const [cRes, nRes] = await Promise.all([listClusters({ type: 'vault' }), listNodes()]);
      const list = cRes.clusters || [];
      setClusters(list);
      setNodes(nRes.nodes || []);
      setSelectedId((prev) =>
        resolveClusterSelection(list, queryId, prev, readStoredSelection(VAULT_CLUSTER_KEY)),
      );
    } catch (ex: any) {
      setErr(ex?.message || tr('加载 Vault 集群列表失败', 'Failed to load Vault clusters'));
    } finally {
      setLoadingList(false);
    }
  }, [queryId, tr]);

  const loadDetail = useCallback(async () => {
    if (!selectedId) return;
    setErr('');
    try {
      // Members come from the database and answer at once; live status
      // probes every node and can take seconds, so show members first.
      const clusterReq = getCluster(selectedId).then((res) => {
        if (selectionRef.current === selectedId) setMembers(res.nodes || []);
        return res;
      });
      const [clRes, stRes, snRes, gRes] = await Promise.all([
        clusterReq,
        getVaultStatus(selectedId),
        listVaultSnapshots(selectedId),
        listKeyGenerations(selectedId),
      ]);
      if (selectionRef.current !== selectedId) return;
      setCustodyData(clRes.custody || null);
      setMembers(clRes.nodes || []);
      setStatus(stRes.status);
      // Keep the summary in sync with live status after initialization and maintenance.
      setClusters((prev) => prev.map((c) => c.id === selectedId ? {
        ...c, ...clRes.cluster,
        health_status: stRes.status.health_status,
        init_state: stRes.status.init_state,
      } : c));
      setSnapshots(snRes.snapshots || []);
      setGens(gRes.generations || []);
    } catch (ex: any) {
      if (selectionRef.current !== selectedId) return;
      setErr(ex?.message || tr('加载 Vault 集群详情失败', 'Failed to load Vault cluster details'));
    }
  }, [selectedId, tr]);

  const selectPolicy = useCallback(async (name: string) => {
    if (!selectedId || !name) return;
    setPolicyIsNew(false);
    setSelectedPolicy(name);
    setPolicyLoading(true);
    try {
      const r = await getVaultPolicy(selectedId, name);
      setPolicyEdit({ name, rules: r.policy || '' });
    } catch (ex: any) {
      setErr(ex?.message || tr('读取 Policy 内容失败', 'Failed to load policy rules'));
    } finally {
      setPolicyLoading(false);
    }
  }, [selectedId, tr]);

  const startNewPolicy = () => {
    setPolicyIsNew(true);
    setSelectedPolicy('');
    setPolicyEdit({
      name: '',
      rules: isEn
        ? `# Example: grant read-only access to a KV v2 secret (adjust path as needed)\npath "secret/data/apps/demo" {\n  capabilities = ["read"]\n}\n`
        : `# 示例：允许只读指定 KV v2 密钥（请按需修改路径）\npath "secret/data/apps/demo" {\n  capabilities = ["read"]\n}\n`,
    });
  };

  const loadManage = useCallback(async () => {
    if (!selectedId) return;
    try {
      const [aRes, pRes, mRes] = await Promise.all([
        listVaultAuth(selectedId),
        listVaultPolicies(selectedId),
        listKVMounts(selectedId),
      ]);
      if (selectionRef.current !== selectedId) return;
      setAuths(aRes.auth || []);
      const pList: string[] = pRes.policies || [];
      setPolicies(pList);
      const ms = mRes.mounts || [];
      setMounts(ms);
      if (!policyIsNew && pList.length > 0 && (!selectedPolicy || !pList.includes(selectedPolicy))) {
        const first = pList.find((p) => p !== 'root') || pList[0];
        void selectPolicy(first);
      }
    } catch (ex: any) {
      if (selectionRef.current !== selectedId) return;
      setErr(ex?.message || tr('加载 Vault 管理数据失败', 'Failed to load Vault management data'));
    }
  }, [selectedId, policyIsNew, selectedPolicy, selectPolicy, tr]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    void getSettings().then((r) => {
      setDeployVer((r.settings?.['defaults.vault_version'] as string | undefined) || 'latest');
      setProxyEnabled(Boolean(r.settings?.['proxy.use_for_vault'] ?? r.settings?.['proxy.use_for_releases']));
    }).catch((ex) => setErr(ex.message));
  }, []);

  const clusterTaskState = tasks.filter((task) => task.target_id === selectedId)
    .map((task) => `${task.id}:${task.status}`).join(',');

  useEffect(() => {
    if (!clusterTaskState) return;
    void loadList();
    const uninstallDone = tasks.some((task) => task.target_id === selectedId && task.action === 'cluster.uninstall' && task.status === 'success');
    if (!uninstallDone) void loadDetail();
  }, [clusterTaskState, loadList, loadDetail]);

  useEffect(() => {
    setStatus(null);
    setMembers([]);
  }, [selectedId]);

  const cluster = clusters.find((c) => c.id === selectedId);

  useEffect(() => {
    setRootToken('');
    setUiLoginModal(null);
    setUninstallPlan(null);
    setPolicyEdit({ name: '', rules: '' });
    setSelectedPolicy('');
    setPolicyIsNew(false);
    setKvMount('');
    setGateView(null);
    setAuths([]);
    setPolicies([]);
    setMounts([]);
    setCustodyData(null);
    setMembers([]);
  }, [selectedId]);

  useEffect(() => {
    void loadDetail();
    if (!selectedId) return;
    const t = window.setInterval(() => void loadDetail(), 30000);
    return () => window.clearInterval(t);
  }, [selectedId, loadDetail]);

  useEffect(() => {
    if (selectedId && (tab === 'status' || tab === 'ops')) void loadDetail();
    if (selectedId && tab === 'manage') void loadManage();
  }, [selectedId, tab, loadDetail, loadManage]);

  // Until live status answers, list the member records so the hosts show at once.
  const clusterNodes = status?.nodes || members;
  const custody = custodyData || {};

  const handleIssueRootToken = () => {
    setPwAction({
      title: tr('签发临时 Root Token（使用托管解封密钥重建）', 'Issue Temporary Root Token (reconstructed from custodied unseal keys)'),
      run: async (pw) => {
        const r = await generateVaultRootToken(selectedId, pw);
        setRootToken(r.root_token || '');
      },
    });
  };

  const handleOpenWebUI = (targetUrl: string, label?: string) => {
    setPwAction({
      title: tr(`快捷登录UI · Vault${label ? ` · ${label}` : ''}`, `Quick UI Login · Vault${label ? ` · ${label}` : ''}`),
      run: async (pw) => {
        const r = await createVaultUILogin(selectedId, {
          current_password: pw,
          target_url: targetUrl,
        });
        setUiLoginModal({
          url: r.login_url,
          targetLabel: label || targetUrl,
          wrapTTL: Number(r.wrap_ttl_seconds || 120),
          tokenTTL: r.token_ttl || '1h',
        });
      },
    });
  };

  const handleUninstall = async () => {
    if (!cluster) return;
    const canDeleteUndeployed =
      cluster.init_state === 'uninitialized' && members.every((m) => m.install_state === 'pending');
    if (canDeleteUndeployed) {
      if (
        !(await askConfirm(tr(`确认删除未部署集群「${cluster.name}」吗？仅清除控制面记录，不会改动主机。`, `Delete undeployed cluster "${cluster.name}"? Only the control-plane record is removed; hosts are untouched.`), {
          title: tr('删除未部署集群', 'Delete Undeployed Cluster'),
          confirmText: tr('确认删除', 'Delete'),
          danger: true,
        }))
      ) {
        return;
      }
      try {
        await deleteCluster(selectedId);
        toast.success(tr('集群记录已删除', 'Cluster record deleted'));
        await loadList();
        return;
      } catch (ex: any) {
        if (!String(ex?.message || '').includes('已部署')) {
          setErr(ex?.message || tr('删除集群失败', 'Failed to delete cluster'));
          return;
        }
      }
    }
    try {
      const r = await planClusterUninstall(selectedId);
      setUninstallPlan(r.plan || { warnings: [] });
    } catch (ex: any) {
      setErr(ex?.message || tr('获取卸载计划失败', 'Failed to load uninstall plan'));
    }
  };

  return {
    searchParams,
    setSearchParams,
    clusters,
    setClusters,
    nodes,
    setNodes,
    selectedId,
    setSelectedId,
    loadingList,
    setLoadingList,
    status,
    setStatus,
    custodyData,
    setCustodyData,
    members,
    setMembers,
    snapshots,
    setSnapshots,
    gens,
    setGens,
    auths,
    setAuths,
    showAuth,
    setShowAuth,
    authForm,
    setAuthForm,
    policies,
    setPolicies,
    selectedPolicy,
    setSelectedPolicy,
    policyIsNew,
    setPolicyIsNew,
    policyLoading,
    setPolicyLoading,
    policyEdit,
    setPolicyEdit,
    mounts,
    setMounts,
    manageTab,
    setManageTab,
    kvMount,
    setKvMount,
    showKVMount,
    setShowKVMount,
    kvMountForm,
    setKvMountForm,
    gateView,
    setGateView,
    err,
    setErr,
    rootToken,
    setRootToken,
    revokingRootToken,
    setRevokingRootToken,
    uiLoginModal,
    setUiLoginModal,
    uninstallPlan,
    setUninstallPlan,
    showCreate,
    setShowCreate,
    deployVer,
    setDeployVer,
    proxyEnabled,
    setProxyEnabled,
    joinBusy,
    setJoinBusy,
    deployConfirmSwap,
    setDeployConfirmSwap,
    upVer,
    setUpVer,
    showJoin,
    setShowJoin,
    joinNodeId,
    setJoinNodeId,
    joinAdvertiseAddr,
    setJoinAdvertiseAddr,
    joinClusterAddr,
    setJoinClusterAddr,
    confirmSwap,
    setConfirmSwap,
    snapPass,
    setSnapPass,
    snapFile,
    setSnapFile,
    pwAction,
    setPwAction,
    dlModal,
    setDlModal,
    dlPw,
    setDlPw,
    dlPass,
    setDlPass,
    dlBusy,
    setDlBusy,
    dlErr,
    setDlErr,
    toast,
    askConfirm,
    queryId,
    selectionRef,
    tab,
    setTab,
    loadList,
    loadDetail,
    selectPolicy,
    startNewPolicy,
    loadManage,
    clusterTaskState,
    cluster,
    clusterNodes,
    custody,
    handleIssueRootToken,
    handleOpenWebUI,
    handleUninstall,
    isAdmin,
    locale,
    isEn,
    tr,
    openTask,
    openNodeLogs,
    tasks,
  };
}

export type VaultPageState = ReturnType<typeof useVaultPage>;
