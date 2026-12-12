import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { deleteCluster, getCluster, listClusters, planClusterUninstall } from '../../api/clusters.ts';
import { listNodes } from '../../api/nodes.ts';
import { createNomadUILogin, getNomadStatus, listACLPolicies, listACLRoles, listACLTokens, listNamespaces, listNodePools, listNomadSnapshots, revealACLToken, revealManagementToken } from '../../api/nomad.ts';
import { getSettings } from '../../api/settings.ts';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { buildTabSearchParams, NOMAD_CLUSTER_KEY, readStoredSelection, resolveClusterSelection, resolveTabParam, writeStoredSelection } from '../../lib/selectionMemory';
import { useOpsDrawer } from '../../lib/opsDrawer';
import { useJobComposer } from '../../lib/jobComposer';
import { useToast } from '../../components/Toast';
import { useConfirm } from '../../components/ConfirmDialog';
import { type UninstallPlan } from '../../components/UninstallClusterModal';
import type { NodeConfigTab } from './ClientPluginFields';

/**
 * State of the Nomad clusters page: cluster list and selection, the live
 * detail of the selected cluster, governance data (namespaces, node pools,
 * ACL) and the state of the page's dialogs. It stays with the page so
 * drafts survive switching tabs.
 */
export function useNomadPage() {
  const { isAdmin } = useAuth();
  const { locale, tr } = useI18n();
  const navigate = useNavigate();
  const { openTask, openNodeLogs, tasks } = useOpsDrawer();
  const { syncClusterName } = useJobComposer();
  const toast = useToast();
  const askConfirm = useConfirm();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryId = searchParams.get('id') || '';
  const queryNs = searchParams.get('ns') || '';
  const queryJob = searchParams.get('job') || '';
  const querySub = searchParams.get('sub') || '';
  const queryNode = searchParams.get('node') || '';
  const queryNodeTab = searchParams.get('node_tab') || '';
  const [clusters, setClusters] = useState<any[]>([]);
  const [nodes, setNodes] = useState<any[]>([]);
  const [selectedId, setSelectedId] = useState(() => queryId || readStoredSelection(NOMAD_CLUSTER_KEY));
  const [loadingList, setLoadingList] = useState(true);
  const selectionRef = useRef(selectedId);
  selectionRef.current = selectedId;
  const tab = resolveTabParam(
    searchParams,
    isAdmin
      ? (['status', 'ops', 'workbench', 'snapshots', 'governance'] as const)
      : (['status', 'workbench', 'snapshots', 'governance'] as const),
    'status',
  );
  const setTab = useCallback(
    (nextTab: string) => {
      const next = buildTabSearchParams(searchParams, nextTab, 'status', {
        deleteKeys: nextTab === 'ops' ? undefined : ['sub'],
      });
      if (next.toString() !== searchParams.toString()) {
        setSearchParams(next);
      }
    },
    [searchParams, setSearchParams],
  );
  const opsSubTab: 'actions' | 'config' | 'proxy' =
    querySub === 'config' ? 'config' : querySub === 'proxy' ? 'proxy' : 'actions';
  const setOpsSubTab = useCallback(
    (nextSub: 'actions' | 'config' | 'proxy') => {
      const next = buildTabSearchParams(
        searchParams,
        'ops',
        'status',
        nextSub === 'actions' ? { deleteKeys: ['sub'] } : { extra: { sub: nextSub } },
      );
      if (next.toString() !== searchParams.toString()) {
        setSearchParams(next);
      }
    },
    [searchParams, setSearchParams],
  );
  const [govSubTab, setGovSubTab] = useState<'tenants' | 'policies' | 'tokens'>('tenants');
  const [tokenModal, setTokenModal] = useState<{ name: string; policies: string[]; roles: string[]; ttl: string } | null>(null);

  // Redirect legacy /nomad?id=X&tab=workbench&job=Y links directly to Job Center runtime view
  useEffect(() => {
    if (!queryJob) return;
    const cid = queryId || selectedId;
    if (!cid) return;
    const ns = queryNs || 'default';
    navigate(
      `/jobs?cluster_id=${encodeURIComponent(cid)}&namespace=${encodeURIComponent(ns)}&job=${encodeURIComponent(queryJob)}&tab=runtime`,
      { replace: true },
    );
  }, [queryJob, queryId, queryNs, selectedId, navigate]);

  useEffect(() => {
    if (queryId && clusters.some((c: any) => c.id === queryId)) {
      setSelectedId(queryId);
    }
  }, [queryId, clusters]);

  useEffect(() => {
    if (selectedId && clusters.some((c: any) => c.id === selectedId)) {
      writeStoredSelection(NOMAD_CLUSTER_KEY, selectedId);
    }
  }, [selectedId, clusters]);
  const [status, setStatus] = useState<any>(null);
  const [snapshots, setSnapshots] = useState<any[]>([]);
  const [namespaces, setNamespaces] = useState<any[]>([]);
  const [pools, setPools] = useState<any[]>([]);
  const [policies, setPolicies] = useState<any[]>([]);
  const [policyTemplates, setPolicyTemplates] = useState<Array<{
    name: string;
    label: string;
    label_en?: string;
    description: string;
    description_en?: string;
    rules: string;
  }>>([]);
  const [tokens, setTokens] = useState<any[]>([]);
  const [roles, setRoles] = useState<any[]>([]);
  const [governanceEdit, setGovernanceEdit] = useState<{ kind: 'namespaces' | 'node-pools'; name: string; description: string; meta: Record<string, string>; creating: boolean } | null>(null);
  const [roleEdit, setRoleEdit] = useState<{ id: string; name: string; description: string; policies: string[] } | null>(null);
  const [policyEdit, setPolicyEdit] = useState<{ name: string; description: string; rules: string; editingName?: string }>({
    name: '',
    description: '',
    rules: '',
  });
  const [revealedToken, setRevealedToken] = useState<{
    accessor_id: string;
    name: string;
    type?: string;
    policies?: string[];
    roles?: string[];
    expiration_time?: string;
    secret_id: string;
    newlyIssued?: boolean;
  } | null>(null);
  const [mgmtToken, setMgmtToken] = useState('');
  const [uiLoginModal, setUiLoginModal] = useState<{ url: string; targetLabel: string; ottTTL: number; tokenTTL: string } | null>(null);
  const [uninstallPlan, setUninstallPlan] = useState<UninstallPlan | null>(null);
  const [err, setErr] = useState('');

  const [showCreate, setShowCreate] = useState(false);
  const [memberRecords, setMemberRecords] = useState<any[]>([]);
  const [configMember, setConfigMember] = useState<any>(null);
  const [configMemberTab, setConfigMemberTab] = useState<NodeConfigTab | undefined>(undefined);
  const [deployVer, setDeployVer] = useState('latest');
  const [upVer, setUpVer] = useState('');
  const [showJoin, setShowJoin] = useState(false);
  const [joinNodeId, setJoinNodeId] = useState('');
  const [joinAdvertiseAddr, setJoinAdvertiseAddr] = useState('');
  const [joinClusterAddr, setJoinClusterAddr] = useState('');
  const [joinRole, setJoinRole] = useState('server_client');
  const [proxyEnabled, setProxyEnabled] = useState(false);
  const [joinBusy, setJoinBusy] = useState(false);
  const [drainClients, setDrainClients] = useState(true);
  const [gateView, setGateView] = useState<any>(null);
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
      const [cRes, nRes] = await Promise.all([listClusters({ type: 'nomad' }), listNodes()]);
      const list = cRes.clusters || [];
      setClusters(list);
      setNodes(nRes.nodes || []);
      setSelectedId((prev) =>
        resolveClusterSelection(list, queryId, prev, readStoredSelection(NOMAD_CLUSTER_KEY)),
      );
    } catch (ex: any) {
      setErr(ex?.message || tr('加载 Nomad 集群列表失败', 'Failed to load Nomad clusters'));
    } finally {
      setLoadingList(false);
    }
  }, [queryId, tr]);

  const loadOpsTab = useCallback(async () => {
    if (!selectedId) return;
    try {
      // Members come from the database and answer at once; live status
      // probes every node and can take seconds, so show members first.
      const clusterReq = getCluster(selectedId).then((res) => {
        if (selectionRef.current === selectedId) setMemberRecords(res.nodes || []);
        return res;
      });
      const [cRes, stRes, snRes] = await Promise.all([
        clusterReq,
        getNomadStatus(selectedId),
        listNomadSnapshots(selectedId),
      ]);
      if (selectionRef.current !== selectedId) return;
      setStatus(stRes.status);
      setMemberRecords(cRes.nodes || []);
      setClusters((prev) => prev.map((c) => c.id === selectedId ? {
        ...c,
        ...(cRes.cluster || {}),
        health_status: stRes.status.health_status,
        init_state: stRes.status.init_state,
        maintenance_mode: stRes.status.maintenance_mode,
        maintenance_reason: stRes.status.maintenance_reason,
      } : c));
      setSnapshots(snRes.snapshots || []);
    } catch (ex: any) {
      if (selectionRef.current !== selectedId) return;
      setErr(ex?.message || tr('加载 Nomad 状态失败', 'Failed to load Nomad status'));
    }
  }, [selectedId, tr]);

  const loadGovernance = async () => {
    if (!selectedId) return;
    try {
      const [nsRes, plRes, polRes, tokRes, roleRes] = await Promise.all([
        listNamespaces(selectedId),
        listNodePools(selectedId),
        listACLPolicies(selectedId),
        listACLTokens(selectedId),
        listACLRoles(selectedId),
      ]);
      setNamespaces(nsRes.namespaces || []);
      setPools(plRes.node_pools || []);
      setPolicies(polRes.policies || []);
      setPolicyTemplates(polRes.templates || []);
      setTokens(tokRes.tokens || []);
      setRoles(roleRes.roles || []);
    } catch (ex: any) {
      setErr(ex?.message || tr('加载治理信息失败', 'Failed to load governance info'));
    }
  };

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    void getSettings().then((r) => {
      setDeployVer((r.settings?.['defaults.nomad_version'] as string | undefined) || 'latest');
      setProxyEnabled(Boolean(r.settings?.['proxy.use_for_nomad'] ?? r.settings?.['proxy.use_for_releases']));
    }).catch((ex) => setErr(ex.message));
  }, []);

  const clusterTaskState = tasks.filter((task) => task.target_id === selectedId)
    .map((task) => `${task.id}:${task.status}`).join(',');

  useEffect(() => {
    if (!clusterTaskState) return;
    void loadList();
    const uninstallDone = tasks.some((task) => task.target_id === selectedId && task.action === 'cluster.uninstall' && task.status === 'success');
    if (!uninstallDone) void loadOpsTab();
  }, [clusterTaskState, loadList, loadOpsTab]);

  useEffect(() => {
    setStatus(null);
    setMemberRecords([]);
    setConfigMember(null);
    setConfigMemberTab(undefined);
    setUiLoginModal(null);
    setPolicyTemplates([]);
    setPolicyEdit({ name: '', description: '', rules: '' });
  }, [selectedId]);

  const cluster = clusters.find((c) => c.id === selectedId);

  // Support deep links like /nomad?id=<cluster>&node=<nodeId>&node_tab=proxy
  useEffect(() => {
    if (!isAdmin || !queryNode || !selectedId || (queryId && selectedId !== queryId) || memberRecords.length === 0) return;
    const matched = memberRecords.find((m) => m.node_id === queryNode);
    if (!matched) return;
    const validTab = (['plugins', 'storage', 'node', 'proxy', 'advanced'] as const).includes(queryNodeTab as NodeConfigTab)
      ? (queryNodeTab as NodeConfigTab)
      : undefined;
    setConfigMemberTab(validTab);
    setConfigMember(matched);
    if (cluster?.init_state === 'initialized' && pools.length === 0) {
      void listNodePools(selectedId)
        .then((r) => setPools(r.node_pools || []))
        .catch(() => {});
    }
    const next = new URLSearchParams(searchParams);
    next.delete('node');
    next.delete('node_tab');
    setSearchParams(next, { replace: true });
  }, [isAdmin, queryNode, queryNodeTab, queryId, selectedId, memberRecords, cluster?.init_state, pools.length, searchParams, setSearchParams]);

  useEffect(() => {
    setGateView(null);
    setMgmtToken('');
    setRevealedToken(null);
    setUninstallPlan(null);
    if (selectedId && (tab === 'status' || tab === 'ops' || tab === 'snapshots')) void loadOpsTab();
    if (selectedId && tab === 'governance') void loadGovernance();
    if (!selectedId || (tab !== 'status' && tab !== 'ops')) return;
    const t = setInterval(() => void loadOpsTab(), 30000);
    return () => clearInterval(t);
  }, [selectedId, tab, loadOpsTab]);

  const handleRevealMgmtToken = () => {
    setPwAction({
      title: tr('查看 Nomad Management (Root) Token', 'Reveal Nomad Management (Root) Token'),
      run: async (pw) => {
        const res = await revealManagementToken(selectedId, pw);
        setMgmtToken(res.management_token || '');
      },
    });
  };

  const handleRevealAclToken = (tk: any) => {
    const label = tk.name || (tk.accessor_id || '').slice(0, 12);
    setPwAction({
      title: tr(`查看 ACL Token Secret · ${label}`, `Reveal ACL Token Secret · ${label}`),
      run: async (pw) => {
        const res = await revealACLToken(
          selectedId,
          tk.accessor_id, pw,
        );
        const revealed = res.token || {};
        setRevealedToken({
          accessor_id: revealed.accessor_id || tk.accessor_id,
          name: revealed.name || tk.name || 'unnamed',
          type: revealed.type || tk.type,
          policies: revealed.policies || tk.policies || [],
          roles: revealed.roles || tk.roles || [],
          expiration_time: revealed.expiration_time || tk.expiration_time,
          secret_id: revealed.secret_id || '',
          newlyIssued: false,
        });
      },
    });
  };

  const applyPolicyTemplate = async (tpl: (typeof policyTemplates)[number]) => {
    const currentRules = policyEdit.rules.trim();
    if (currentRules && currentRules !== tpl.rules.trim()) {
      const ok = await askConfirm(
        tr('当前 Policy HCL 已有内容，确认用所选参考模板替换吗？', 'Policy HCL already has content. Replace it with the selected template?'),
        { title: tr('套用参考模板', 'Apply Reference Template'), confirmText: tr('替换', 'Replace') },
      );
      if (!ok) return;
    }
    const nextDesc = tr(tpl.description, tpl.description_en || tpl.description);
    setPolicyEdit((prev) => {
      const trimmedName = prev.name.trim();
      const isTemplateDefaultName = !trimmedName || policyTemplates.some((t) => t.name === trimmedName);
      const trimmedDesc = prev.description.trim();
      const isTemplateDefaultDesc =
        !trimmedDesc ||
        policyTemplates.some((t) => t.description === trimmedDesc || t.description_en === trimmedDesc);
      return {
        ...prev,
        name: !prev.editingName && isTemplateDefaultName ? tpl.name : prev.name,
        description: !prev.editingName && isTemplateDefaultDesc ? nextDesc : prev.description || nextDesc,
        rules: tpl.rules,
      };
    });
  };

  const handleOpenWebUI = (targetUrl: string, label?: string) => {
    setPwAction({
      title: tr(`快捷登录UI · Nomad${label ? ` · ${label}` : ''}`, `Quick UI Login · Nomad${label ? ` · ${label}` : ''}`),
      run: async (pw) => {
        const r = await createNomadUILogin(selectedId, {
          current_password: pw,
          target_url: targetUrl,
        });
        setUiLoginModal({
          url: r.login_url,
          targetLabel: label || targetUrl,
          ottTTL: Number(r.ott_ttl_seconds || 600),
          tokenTTL: r.token_ttl || '1h',
        });
      },
    });
  };

  const handleUninstall = async () => {
    if (!cluster) return;
    const canDeleteUndeployed =
      cluster.init_state === 'uninitialized' && memberRecords.every((m: any) => m.install_state === 'pending');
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

  // Until live status answers, list the member records so the hosts show at once.
  const clusterNodes = status?.nodes || memberRecords;
  // 节点标签展示“生效配置”（集群默认 + 节点覆盖），并保留节点自有字段（覆盖项、自定义 HCL）。
  const nodeConfigs = Object.fromEntries(memberRecords.map((m) => [m.node_id, { ...(m.config || {}), ...(m.effective_client || {}) }]));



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
    govSubTab,
    setGovSubTab,
    tokenModal,
    setTokenModal,
    status,
    setStatus,
    snapshots,
    setSnapshots,
    namespaces,
    setNamespaces,
    pools,
    setPools,
    policies,
    setPolicies,
    policyTemplates,
    setPolicyTemplates,
    tokens,
    setTokens,
    roles,
    setRoles,
    governanceEdit,
    setGovernanceEdit,
    roleEdit,
    setRoleEdit,
    policyEdit,
    setPolicyEdit,
    revealedToken,
    setRevealedToken,
    mgmtToken,
    setMgmtToken,
    uiLoginModal,
    setUiLoginModal,
    uninstallPlan,
    setUninstallPlan,
    err,
    setErr,
    showCreate,
    setShowCreate,
    memberRecords,
    setMemberRecords,
    configMember,
    setConfigMember,
    configMemberTab,
    setConfigMemberTab,
    deployVer,
    setDeployVer,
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
    joinRole,
    setJoinRole,
    proxyEnabled,
    setProxyEnabled,
    joinBusy,
    setJoinBusy,
    drainClients,
    setDrainClients,
    gateView,
    setGateView,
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
    navigate,
    toast,
    askConfirm,
    queryId,
    queryNs,
    queryJob,
    querySub,
    queryNode,
    queryNodeTab,
    selectionRef,
    tab,
    setTab,
    opsSubTab,
    setOpsSubTab,
    loadList,
    loadOpsTab,
    loadGovernance,
    clusterTaskState,
    cluster,
    handleRevealMgmtToken,
    handleRevealAclToken,
    applyPolicyTemplate,
    handleOpenWebUI,
    handleUninstall,
    clusterNodes,
    nodeConfigs,
    isAdmin,
    locale,
    tr,
    openTask,
    openNodeLogs,
    tasks,
    syncClusterName,
  };
}

export type NomadPageState = ReturnType<typeof useNomadPage>;
