import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { openSSE } from '../../lib/api';
import { listClusters } from '../../api/clusters.ts';
import { getBuilderOptions, jobLifecycle, listJobs, listJobTemplates, validateJob, type JobRelation, type JobStub } from '../../api/jobs.ts';
import { nomadWatchPath } from '../../api/nomad.ts';
import { INTEGRATION_DRAFT_JOB_STORAGE_KEY } from '../../lib/vaultHelpers';
import { DEFAULT_JOB_STATUS_FILTER, type JobStatusFilter, jobEffectiveStatus, jobSelectionKey, partitionSelectedJobs, pruneSelectedJobKeys, runBatchWithConcurrency } from '../../lib/jobSelection';
import { collectConnectedChainKeys, collectDependentImpact, formatJobDisplayName } from '../../lib/jobRelations';
import { matchesJobVaultSearch } from '../../lib/jobVaultRefs';
import { type JobSortField, type JobSortState, readStoredJobSort, sortJobs, toggleJobSort, writeStoredJobSort } from '../../lib/jobSorting';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { buildTabSearchParams, JOB_CENTER_CLUSTER_KEY, type JobCenterTab, readStoredSelection, resolveClusterSelection, resolveJobCenterTab, writeStoredSelection } from '../../lib/selectionMemory';
import { useToast } from '../../components/Toast';
import { useConfirm } from '../../components/ConfirmDialog';
import { useJobComposer } from '../../lib/jobComposer';
import { type JobExportScope } from './JobExportModal';
import type { JobRuntimeRef } from './JobRuntimePanel';
import type { PreflightCheck, PreflightFixAction } from './preflightTypes';
import { getBlueprintDesc, getBlueprintLabel, getBlueprintTags, STARTER_SAMPLES, type JobBlueprint } from '../../lib/jobBlueprints';

export const sampleHCL = STARTER_SAMPLES[0].hcl;
const JOB_LIST_VIEW_KEY = 'nd_job_center_list_view';
export type JobListViewMode = 'table' | 'topology';

export function driverTone(driver: string): 'blue' | 'purple' | 'neutral' {
  switch (driver) {
    case 'docker':
    case 'podman':
      return 'blue';
    case 'raw_exec':
      return 'purple';
    default:
      return 'neutral';
  }
}

/**
 * State of the Job center: cluster and namespace selection, the job list
 * with live refresh and batch actions, the template library with its
 * preflight preview, and hand-off to the composer.
 */
export function useJobCenterPage() {
  const { isAdmin } = useAuth();
  const { openComposer, isEditingJob, changeVersion } = useJobComposer();
  const { locale, tr } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClusterId = searchParams.get('cluster_id') || '';
  const queryNamespace = searchParams.get('namespace') || '';
  const queryJobId = searchParams.get('job') || '';
  const queryTab = searchParams.get('tab') || '';
  const queryFrom = searchParams.get('from') || '';
  const toast = useToast();
  const askConfirm = useConfirm();

  const [clusters, setClusters] = useState<any[]>([]);
  const [clusterId, setClusterId] = useState(() => queryClusterId || readStoredSelection(JOB_CENTER_CLUSTER_KEY));
  const [namespace, setNamespace] = useState(queryNamespace || 'default');
  const [jobs, setJobs] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [exportScope, setExportScope] = useState<JobExportScope | null>(null);

  // 运行态和模板库保留为页面标签，旧的编排地址交给全局弹窗处理。
  const requestedTab = resolveJobCenterTab(searchParams);
  const pageTab = requestedTab === 'builder' ? 'list' : requestedTab;
  const updatePageTab = useCallback(
    (nextTab: JobCenterTab, opts?: { replace?: boolean }) => {
      const next = buildTabSearchParams(searchParams, nextTab, 'list', { deleteKeys: ['from', 'job', 'allocation', 'task', 'alloc_tab', 'log_type'] });
      if (next.toString() !== searchParams.toString()) {
        setSearchParams(next, opts?.replace ? { replace: true } : undefined);
      }
    },
    [searchParams, setSearchParams],
  );

  // Currently inspected Job in Runtime Detail view (inside 'list' tab)
  const inspectingJob: JobRuntimeRef | null =
    queryJobId && queryTab === 'runtime'
      ? { id: queryJobId, namespace: queryNamespace || 'default' }
      : null;
  const setInspectingJob = (target: JobRuntimeRef | null, context?: { clusterId?: string; namespace?: string }) => {
    const next = new URLSearchParams(searchParams);
    for (const key of ['from', 'job', 'allocation', 'task', 'alloc_tab', 'log_type', 'tab']) next.delete(key);
    next.set('cluster_id', context?.clusterId || clusterId);
    next.set('namespace', context?.namespace || target?.namespace || namespace);
    if (target) {
      next.set('job', target.id);
      next.set('tab', 'runtime');
    }
    setSearchParams(next);
  };
  const [statusFilter, setStatusFilter] = useState<JobStatusFilter>(DEFAULT_JOB_STATUS_FILTER);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortState, setSortState] = useState<JobSortState>(() => readStoredJobSort());
  const [selectedJobKeys, setSelectedJobKeys] = useState<string[]>([]);
  const [batchPurging, setBatchPurging] = useState(false);
  const [blueprintQuery, setBlueprintQuery] = useState('');
  const [listViewMode, setListViewModeState] = useState<JobListViewMode>(() =>
    readStoredSelection(JOB_LIST_VIEW_KEY) === 'topology' ? 'topology' : 'table',
  );
  const [relationFocusKey, setRelationFocusKey] = useState('');
  const [relationsTarget, setRelationsTarget] = useState<JobStub | null>(null);

  const [previewTarget, setPreviewTarget] = useState<{
    title: string;
    hcl: string;
    blueprint?: JobBlueprint | null;
    customDescription?: string;
    connectionGuide?: boolean;
  } | null>(null);
  const [previewChecks, setPreviewChecks] = useState<PreflightCheck[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewErr, setPreviewErr] = useState('');
  const previewReqRef = useRef(0);
  const [roleFixAction, setRoleFixAction] = useState<PreflightFixAction | null>(null);
  const [kvFixAction, setKvFixAction] = useState<PreflightFixAction | null>(null);
  const [err, setErr] = useState('');
  const [loadingClusters, setLoadingClusters] = useState(true);
  const handledLinkRef = useRef('');
  const [clusterNamespaces, setClusterNamespaces] = useState<string[]>(['default']);
  const selectedCluster = clusters.find((c) => c.id === clusterId);
  const needsDeployment = selectedCluster?.init_state === 'uninitialized';
  // Query Nomad only once the selected cluster's record is loaded: a cluster
  // ID remembered from an earlier visit is known before the list arrives, and
  // an undeployed cluster would answer with an error.
  const canQueryCluster = Boolean(selectedCluster) && !needsDeployment;
  const effectiveBuilderNamespace = namespace === '*' ? 'default' : namespace || 'default';

  const loadClusters = useCallback(async () => {
    setErr('');
    try {
      const [cRes, tRes] = await Promise.all([
        listClusters({ type: 'nomad' }),
        isAdmin ? listJobTemplates() : Promise.resolve({ templates: [] }),
      ]);
      const list = cRes.clusters || [];
      setClusters(list);
      setTemplates(tRes.templates || []);
      if (list.length > 0) {
        setClusterId((prev) =>
          resolveClusterSelection(list, queryClusterId, prev, readStoredSelection(JOB_CENTER_CLUSTER_KEY)),
        );
      }
    } catch (ex: any) {
      setErr(ex?.message || tr('加载集群或模板列表失败', 'Failed to load clusters or templates'));
    } finally {
      setLoadingClusters(false);
    }
  }, [isAdmin, queryClusterId]);

  const loadBuilderContext = useCallback(async () => {
    if (!canQueryCluster) {
      setClusterNamespaces(['default']);
      return;
    }
    try {
      const res = await getBuilderOptions(clusterId);
      const nss = res.options?.namespaces || [];
      setClusterNamespaces(nss.length > 0 ? nss : ['default']);
    } catch {
      // Non-blocking
    }
  }, [clusterId, canQueryCluster]);

  const loadJobs = useCallback(async () => {
    if (!canQueryCluster) {
      setJobs([]);
      return;
    }
    setErr('');
    try {
      const res = await listJobs(clusterId, { namespace });
      setJobs(res.jobs || []);
    } catch (ex: any) {
      setErr(ex?.message || tr('加载 Job 列表失败', 'Failed to load jobs'));
    }
  }, [clusterId, namespace, canQueryCluster]);

  useEffect(() => {
    if (queryClusterId && clusters.some((c: any) => c.id === queryClusterId)) {
      setClusterId(queryClusterId);
    }
  }, [queryClusterId, clusters]);

  useEffect(() => {
    if (clusterId && clusters.some((c: any) => c.id === clusterId)) {
      writeStoredSelection(JOB_CENTER_CLUSTER_KEY, clusterId);
    }
  }, [clusterId, clusters]);

  useEffect(() => {
    if (queryNamespace) {
      setNamespace(queryNamespace);
    }
  }, [queryNamespace]);

  useEffect(() => {
    void loadClusters();
  }, [loadClusters, changeVersion]);

  useEffect(() => {
    void loadJobs();
    void loadBuilderContext();
  }, [loadJobs, loadBuilderContext, changeVersion]);

  useEffect(() => {
    if (!canQueryCluster) return;
    return openSSE(nomadWatchPath(clusterId, ['jobs']), {
      onEvent: (ev) => {
        if (ev === 'change') void loadJobs();
      },
    });
  }, [clusterId, loadJobs, canQueryCluster]);

  const runPreviewPreflight = useCallback(
    async (target: { hcl: string } | null) => {
      if (!target || !canQueryCluster || !target.hcl.trim()) {
        setPreviewChecks([]);
        setPreviewErr('');
        return;
      }
      const req = ++previewReqRef.current;
      setPreviewLoading(true);
      setPreviewErr('');
      try {
        const res = await validateJob(clusterId, {
          input_type: 'hcl',
          hcl: target.hcl,
          namespace: effectiveBuilderNamespace,
          edit_mode: 'hcl',
        });
        if (req !== previewReqRef.current) return;
        setPreviewChecks(Array.isArray(res.preflight_checks) ? (res.preflight_checks as PreflightCheck[]) : []);
      } catch (ex: any) {
        if (req !== previewReqRef.current) return;
        setPreviewChecks([]);
        setPreviewErr(ex?.message || tr('前置体检暂不可用', 'Preflight check unavailable'));
      } finally {
        if (req === previewReqRef.current) setPreviewLoading(false);
      }
    },
    [clusterId, canQueryCluster, effectiveBuilderNamespace, tr],
  );

  useEffect(() => {
    if (!previewTarget) return;
    void runPreviewPreflight(previewTarget);
  }, [previewTarget, runPreviewPreflight]);

  const handleFixAction = (action: PreflightFixAction) => {
    if (action.type === 'vault_role') {
      setRoleFixAction(action);
    } else if (action.type === 'vault_kv') {
      setKvFixAction(action);
    }
  };

  const handleFixCompleted = async () => {
    await loadBuilderContext();
    if (previewTarget) {
      await runPreviewPreflight(previewTarget);
    }
  };

  const loadJobForEdit = useCallback((job: { id: string; namespace?: string }) => {
    openComposer({
      clusterId,
      clusterName: selectedCluster?.name || clusterId,
      namespace: job.namespace || effectiveBuilderNamespace,
      selectedJobId: job.id,
      mode: isAdmin ? 'visual' : 'hcl',
    });
  }, [clusterId, selectedCluster?.name, effectiveBuilderNamespace, isAdmin, openComposer]);

  // 兼容已有的编排深链接与集群联动示例入口。
  useEffect(() => {
    if (!selectedCluster || loadingClusters) return;
    const key = searchParams.toString();
    if (handledLinkRef.current === key) return;
    if (queryFrom === 'integration') {
      handledLinkRef.current = key;
      try {
        const raw = window.sessionStorage.getItem(INTEGRATION_DRAFT_JOB_STORAGE_KEY);
        if (raw) {
          const draft = JSON.parse(raw);
          openComposer({
            clusterId: draft.clusterId || clusterId,
            clusterName: clusters.find((cluster) => cluster.id === draft.clusterId)?.name || selectedCluster.name,
            namespace: draft.namespace || 'default',
            source: draft.hcl || sampleHCL,
            mode: isAdmin ? 'visual' : 'hcl',
          });
          window.sessionStorage.removeItem(INTEGRATION_DRAFT_JOB_STORAGE_KEY);
        }
      } catch {
        // Ignore malformed sessionStorage drafts.
      }
      updatePageTab('list', { replace: true });
    } else if (queryJobId) {
      handledLinkRef.current = key;
      const target = { id: queryJobId, namespace: queryNamespace || effectiveBuilderNamespace };
      if (queryTab !== 'runtime') {
        loadJobForEdit(target);
        updatePageTab('list', { replace: true });
      }
    } else if (requestedTab === 'builder') {
      handledLinkRef.current = key;
      openComposer({ clusterId, clusterName: selectedCluster.name, namespace: effectiveBuilderNamespace, source: sampleHCL, mode: isAdmin ? 'visual' : 'hcl', blueprintId: STARTER_SAMPLES[0].id });
      updatePageTab('list', { replace: true });
    }
  }, [searchParams, selectedCluster, loadingClusters, queryFrom, queryJobId, queryTab, queryNamespace, requestedTab, clusterId, clusters, effectiveBuilderNamespace, isAdmin, openComposer, loadJobForEdit, updatePageTab]);

  const namespaceOptions = useMemo(() => {
    const set = new Set<string>(clusterNamespaces.length > 0 ? clusterNamespaces : ['default']);
    if (namespace && namespace !== '*') set.add(namespace);
    return Array.from(set);
  }, [clusterNamespaces, namespace]);

  // Track active starter blueprint (either exact match or the blueprint currently being customized)
  const jobStats = useMemo(() => {
    let running = 0;
    let pending = 0;
    let stopped = 0;
    for (const j of jobs) {
      const bucket = jobEffectiveStatus(j);
      if (bucket === 'stopped') stopped++;
      else if (bucket === 'running') running++;
      else pending++;
    }
    return { total: jobs.length, running, pending, stopped };
  }, [jobs]);

  useEffect(() => {
    setRelationFocusKey('');
    setRelationsTarget(null);
  }, [clusterId, namespace]);

  const setListViewMode = useCallback((mode: JobListViewMode) => {
    setListViewModeState(mode);
    writeStoredSelection(JOB_LIST_VIEW_KEY, mode);
  }, []);

  const formatDependentImpactWarning = useCallback(
    (targets: JobStub[]) => {
      const impacted = collectDependentImpact(targets, jobs, effectiveBuilderNamespace);
      if (impacted.length === 0) return '';
      const showNs = namespace === '*';
      const preview = impacted
        .slice(0, 5)
        .map((item) => {
          const callerName = formatJobDisplayName(item.callerNamespace, item.callerId, showNs, effectiveBuilderNamespace);
          const svcs = item.targets.flatMap((t) => t.services).filter(Boolean);
          return svcs.length > 0 ? `${callerName} (${svcs.join(', ')})` : callerName;
        })
        .join('、');
      const more = impacted.length > 5 ? tr(` 等 ${impacted.length} 个`, ` and ${impacted.length} total`) : '';
      return '\n\n' + tr(
        `注意：以下运行中或等待中的 Job 正在调用其服务，停止或清理后可能不可用：${preview}${more}。`,
        `Warning: Active job(s) depend on this service and may fail if stopped or purged: ${preview}${more}.`,
      );
    },
    [jobs, effectiveBuilderNamespace, namespace, tr],
  );

  useEffect(() => {
    writeStoredJobSort(sortState);
  }, [sortState]);

  const toggleSort = useCallback((field: JobSortField) => {
    setSortState((prev) => toggleJobSort(prev, field));
  }, []);

  const chainFocusSet = useMemo(() => {
    if (!relationFocusKey) return null;
    const set = collectConnectedChainKeys(relationFocusKey, jobs, effectiveBuilderNamespace);
    return set.size > 0 ? set : null;
  }, [relationFocusKey, jobs, effectiveBuilderNamespace]);

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matching = jobs.filter((j) => {
      if (chainFocusSet && !chainFocusSet.has(`${j.namespace || effectiveBuilderNamespace}\0${j.id}`)) {
        return false;
      }
      const effectiveStatus = jobEffectiveStatus(j);
      if (statusFilter !== 'all' && effectiveStatus !== statusFilter) return false;
      if (!q) return true;
      const drivers: string[] = Array.isArray(j.drivers) ? j.drivers : [];
      const services: string[] = Array.isArray(j.services) ? j.services : [];
      const calls: JobRelation[] = Array.isArray(j.calls) ? j.calls : [];
      const calledBy: JobRelation[] = Array.isArray(j.called_by) ? j.called_by : [];
      return (
        String(j.id || '').toLowerCase().includes(q) ||
        String(j.namespace || '').toLowerCase().includes(q) ||
        String(j.type || '').toLowerCase().includes(q) ||
        drivers.some((d) => String(d).toLowerCase().includes(q)) ||
        services.some((s) => String(s).toLowerCase().includes(q)) ||
        calls.some((r) => String(r.job_id || '').toLowerCase().includes(q) || String(r.service || '').toLowerCase().includes(q)) ||
        calledBy.some((r) => String(r.job_id || '').toLowerCase().includes(q) || String(r.service || '').toLowerCase().includes(q)) ||
        matchesJobVaultSearch(j.vault, q)
      );
    });
    return sortJobs(matching, sortState);
  }, [jobs, searchQuery, statusFilter, sortState, chainFocusSet, effectiveBuilderNamespace]);

  useEffect(() => {
    setSelectedJobKeys((prev) => {
      if (prev.length === 0) return prev;
      const next = pruneSelectedJobKeys(prev, filteredJobs, effectiveBuilderNamespace);
      return next.length === prev.length ? prev : next;
    });
  }, [filteredJobs, effectiveBuilderNamespace]);

  const selectedKeySet = useMemo(() => new Set(selectedJobKeys), [selectedJobKeys]);
  const selectedPartitions = useMemo(
    () => partitionSelectedJobs(selectedJobKeys, filteredJobs, effectiveBuilderNamespace),
    [selectedJobKeys, filteredJobs, effectiveBuilderNamespace],
  );
  const allVisibleSelected =
    filteredJobs.length > 0 &&
    filteredJobs.every((j) => selectedKeySet.has(jobSelectionKey(j, effectiveBuilderNamespace)));
  const someVisibleSelected = !allVisibleSelected && selectedPartitions.selected.length > 0;
  const selectAllRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const handleBatchPurge = async () => {
    const { selected, active } = selectedPartitions;
    if (!clusterId || selected.length === 0 || batchPurging) return;
    const previewNames = (list: any[]) => {
      const shown = list.slice(0, 5).map((item) => {
        const ns = item.namespace || effectiveBuilderNamespace;
        return namespace === '*' ? `${ns}/${item.id}` : item.id;
      });
      return list.length > 5
        ? `${shown.join('、')}${tr(` 等共 ${list.length} 个`, ` and ${list.length} total`)}`
        : shown.join('、');
    };
    const impactMsg = formatDependentImpactWarning(selected);
    const msg = (active.length > 0
      ? tr(
          `确认清理并彻底删除选中的 ${selected.length} 个 Job 吗？其中包含 ${active.length} 个未停止任务（${previewNames(active)}），Purge 会立即中断正在运行的任务并永久删除记录，此操作不可恢复。`,
          `Purge and permanently delete ${selected.length} selected Job(s)? ${active.length} active job(s) (${previewNames(active)}) will be stopped immediately and cannot be recovered.`,
        )
      : tr(
          `确认清理并彻底删除选中的 ${selected.length} 个 Job（${previewNames(selected)}）吗？此操作不可恢复。`,
          `Purge and permanently delete ${selected.length} selected Job(s) (${previewNames(selected)})? This cannot be undone.`,
        )) + impactMsg;
    const ok = await askConfirm(msg, {
      title: tr('批量清理删除 Job', 'Batch Purge Jobs'),
      confirmText: tr(`确认删除 (${selected.length})`, `Purge (${selected.length})`),
      danger: true,
    });
    if (!ok) return;

    setBatchPurging(true);
    setErr('');
    try {
      const { succeeded, failed } = await runBatchWithConcurrency(selected, 4, async (jobItem) => {
        const jobNs = jobItem.namespace || effectiveBuilderNamespace;
        await jobLifecycle(clusterId, jobNs, jobItem.id, 'purge');
      });
      const succeededSet = new Set(succeeded.map((item) => jobSelectionKey(item, effectiveBuilderNamespace)));
      setSelectedJobKeys((prev) => prev.filter((key) => !succeededSet.has(key)));
      if (succeeded.length > 0) {
        toast.success(
          failed.length > 0
            ? tr(`已清理 ${succeeded.length} 个 Job，另有 ${failed.length} 个失败`, `Purged ${succeeded.length} Job(s); ${failed.length} failed`)
            : tr(`已清理 ${succeeded.length} 个 Job`, `Purged ${succeeded.length} Job(s)`),
        );
      }
      if (failed.length > 0) {
        setErr(
          failed
            .map(({ item, error }) => `${item.namespace || effectiveBuilderNamespace}/${item.id}: ${error}`)
            .join('；'),
        );
      }
      await loadJobs();
    } catch (ex: any) {
      setErr(ex?.message || tr('批量清理 Job 失败', 'Batch purge failed'));
    } finally {
      setBatchPurging(false);
    }
  };

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter((t) => String(t.name || '').toLowerCase().includes(q));
  }, [templates, searchQuery]);

  const filteredBlueprints = useMemo(() => {
    const query = blueprintQuery.trim().toLowerCase();
    if (!query) return STARTER_SAMPLES;
    return STARTER_SAMPLES.filter((sample) =>
      [getBlueprintLabel(sample, locale), getBlueprintDesc(sample, locale), ...getBlueprintTags(sample, locale)]
        .join(' ').toLowerCase().includes(query),
    );
  }, [blueprintQuery, locale]);

  const loadDraftIntoComposer = (
    nextHcl: string,
    mode?: 'visual' | 'hcl',
    meta?: { blueprintId?: string; customDescription?: string },
  ) => {
    openComposer({
      clusterId,
      clusterName: selectedCluster?.name || clusterId,
      namespace: effectiveBuilderNamespace,
      source: nextHcl,
      mode: mode || (isAdmin ? 'visual' : 'hcl'),
      blueprintId: meta?.blueprintId || STARTER_SAMPLES.find((sample) => sample.hcl === nextHcl)?.id,
      customDescription: meta?.customDescription,
    });
  };

  const startFreshDraft = () => {
    loadDraftIntoComposer(sampleHCL, isAdmin ? 'visual' : 'hcl', { blueprintId: STARTER_SAMPLES[0].id });
  };

  return {
    searchParams,
    setSearchParams,
    clusters,
    setClusters,
    clusterId,
    setClusterId,
    namespace,
    setNamespace,
    jobs,
    setJobs,
    templates,
    setTemplates,
    exportScope,
    setExportScope,
    statusFilter,
    setStatusFilter,
    searchQuery,
    setSearchQuery,
    sortState,
    setSortState,
    toggleSort,
    selectedJobKeys,
    setSelectedJobKeys,
    batchPurging,
    setBatchPurging,
    blueprintQuery,
    setBlueprintQuery,
    listViewMode,
    setListViewMode,
    relationFocusKey,
    setRelationFocusKey,
    relationsTarget,
    setRelationsTarget,
    formatDependentImpactWarning,
    previewTarget,
    setPreviewTarget,
    previewChecks,
    setPreviewChecks,
    previewLoading,
    setPreviewLoading,
    previewErr,
    setPreviewErr,
    roleFixAction,
    setRoleFixAction,
    kvFixAction,
    setKvFixAction,
    err,
    setErr,
    loadingClusters,
    setLoadingClusters,
    clusterNamespaces,
    setClusterNamespaces,
    queryClusterId,
    queryNamespace,
    queryJobId,
    queryTab,
    queryFrom,
    toast,
    askConfirm,
    requestedTab,
    pageTab,
    updatePageTab,
    inspectingJob,
    setInspectingJob,
    previewReqRef,
    handledLinkRef,
    selectedCluster,
    needsDeployment,
    effectiveBuilderNamespace,
    loadClusters,
    loadBuilderContext,
    loadJobs,
    runPreviewPreflight,
    handleFixAction,
    handleFixCompleted,
    loadJobForEdit,
    namespaceOptions,
    jobStats,
    filteredJobs,
    selectedKeySet,
    selectedPartitions,
    allVisibleSelected,
    someVisibleSelected,
    selectAllRef,
    handleBatchPurge,
    filteredTemplates,
    filteredBlueprints,
    loadDraftIntoComposer,
    startFreshDraft,
    isAdmin,
    openComposer,
    isEditingJob,
    changeVersion,
    locale,
    tr,
  };
}

export type JobCenterPageState = ReturnType<typeof useJobCenterPage>;
