import { lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  Boxes,
  CircleStop,
  Download,
  FilePlus2,
  LayoutGrid,
  Pencil,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiDelete, apiGet, apiPost, fmtTime, openSSE } from '../lib/api';
import { INTEGRATION_DRAFT_JOB_STORAGE_KEY } from '../lib/vaultHelpers';
import {
  DEFAULT_JOB_STATUS_FILTER,
  type JobStatusFilter,
  jobEffectiveStatus,
  jobSelectionKey,
  partitionSelectedJobs,
  pruneSelectedJobKeys,
  runBatchWithConcurrency,
  toggleAllVisibleJobs,
} from '../lib/jobSelection';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import {
  buildTabSearchParams,
  JOB_CENTER_CLUSTER_KEY,
  type JobCenterTab,
  readStoredSelection,
  resolveClusterSelection,
  resolveJobCenterTab,
  writeStoredSelection,
} from '../lib/selectionMemory';
import { useToast } from '../components/Toast';
import { useConfirm } from '../components/ConfirmDialog';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorAlert,
  LoadingState,
  Modal,
  PageHeader,
  SectionTabs,
  Select,
  StatusBadge,
} from '../components/UI';
import { CodeEditor } from '../components/CodeEditor';
import { ItemSwitcher } from '../components/ItemSwitcher';
import { useJobComposer } from '../lib/jobComposer';
import { JobExportModal, type JobExportScope } from '../components/JobExportModal';
import type { JobRuntimeRef } from '../components/JobRuntimePanel';
import { DeferredContent } from '../components/DeferredContent';
const JobRuntimePanel = lazy(() => import('../components/JobRuntimePanel').then((module) => ({ default: module.JobRuntimePanel })));
import { JobPreflightPanel } from '../components/JobPreflightPanel';
import { JobUsagePanel } from '../components/JobUsagePanel';
import {
  VaultKVQuickFixModal,
  VaultRoleQuickFixModal,
  type PreflightCheck,
  type PreflightFixAction,
} from '../components/PreflightQuickFixModals';
import {
  getBlueprintDesc,
  getBlueprintLabel,
  getBlueprintRequires,
  getBlueprintTags,
  STARTER_SAMPLES,
  type JobBlueprint,
} from '../lib/jobBlueprints';

const sampleHCL = STARTER_SAMPLES[0].hcl;

function driverTone(driver: string): 'blue' | 'purple' | 'neutral' {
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

export function JobCenterPage() {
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
  const [selectedJobKeys, setSelectedJobKeys] = useState<string[]>([]);
  const [batchPurging, setBatchPurging] = useState(false);
  const [blueprintQuery, setBlueprintQuery] = useState('');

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
  const effectiveBuilderNamespace = namespace === '*' ? 'default' : namespace || 'default';

  const loadClusters = useCallback(async () => {
    setErr('');
    try {
      const [cRes, tRes] = await Promise.all([
        apiGet('/api/v1/clusters?type=nomad'),
        isAdmin ? apiGet('/api/v1/job-templates') : Promise.resolve({ templates: [] }),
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
    if (!clusterId || needsDeployment) {
      setClusterNamespaces(['default']);
      return;
    }
    try {
      const res = await apiGet(`/api/v1/nomad/${clusterId}/builder-options`);
      const nss = res.options?.namespaces || [];
      setClusterNamespaces(nss.length > 0 ? nss : ['default']);
    } catch {
      // Non-blocking
    }
  }, [clusterId, needsDeployment]);

  const loadJobs = useCallback(async () => {
    if (!clusterId || needsDeployment) {
      setJobs([]);
      return;
    }
    setErr('');
    try {
      const res = await apiGet(`/api/v1/nomad/${clusterId}/jobs?namespace=${encodeURIComponent(namespace)}`);
      setJobs(res.jobs || []);
    } catch (ex: any) {
      setErr(ex?.message || tr('加载 Job 列表失败', 'Failed to load jobs'));
    }
  }, [clusterId, namespace, needsDeployment]);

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
    if (!clusterId || needsDeployment) return;
    return openSSE(`/api/v1/nomad/${clusterId}/watch?topics=jobs`, {
      onEvent: (ev) => {
        if (ev === 'change') void loadJobs();
      },
    });
  }, [clusterId, loadJobs, needsDeployment]);

  const runPreviewPreflight = useCallback(
    async (target: { hcl: string } | null) => {
      if (!target || !clusterId || needsDeployment || !target.hcl.trim()) {
        setPreviewChecks([]);
        setPreviewErr('');
        return;
      }
      const req = ++previewReqRef.current;
      setPreviewLoading(true);
      setPreviewErr('');
      try {
        const res = await apiPost(`/api/v1/nomad/${clusterId}/job-ops/validate`, {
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
    [clusterId, needsDeployment, effectiveBuilderNamespace, tr],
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

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return jobs.filter((j) => {
      const effectiveStatus = jobEffectiveStatus(j);
      if (statusFilter !== 'all' && effectiveStatus !== statusFilter) return false;
      if (!q) return true;
      const drivers: string[] = Array.isArray(j.drivers) ? j.drivers : [];
      return (
        String(j.id || '').toLowerCase().includes(q) ||
        String(j.namespace || '').toLowerCase().includes(q) ||
        String(j.type || '').toLowerCase().includes(q) ||
        drivers.some((d) => String(d).toLowerCase().includes(q))
      );
    });
  }, [jobs, searchQuery, statusFilter]);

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
    const msg = active.length > 0
      ? tr(
          `确认清理并彻底删除选中的 ${selected.length} 个 Job 吗？其中包含 ${active.length} 个未停止任务（${previewNames(active)}），Purge 会立即中断正在运行的任务并永久删除记录，此操作不可恢复。`,
          `Purge and permanently delete ${selected.length} selected Job(s)? ${active.length} active job(s) (${previewNames(active)}) will be stopped immediately and cannot be recovered.`,
        )
      : tr(
          `确认清理并彻底删除选中的 ${selected.length} 个 Job（${previewNames(selected)}）吗？此操作不可恢复。`,
          `Purge and permanently delete ${selected.length} selected Job(s) (${previewNames(selected)})? This cannot be undone.`,
        );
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
        await apiPost(
          `/api/v1/nomad/${clusterId}/namespaces/${encodeURIComponent(jobNs)}/jobs/${encodeURIComponent(jobItem.id)}/purge`,
          { confirm_job_id: jobItem.id },
        );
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

  if (loadingClusters) return <LoadingState label={tr('正在加载 Job 工作区…', 'Loading Job workspace...')} />;

  if (!clusters.length) {
    return (
      <div className="space-y-5">
        <PageHeader title={tr('Nomad Job 中心', 'Nomad Job Center')} subtitle={tr('统一管理工作负载运行态、可视化编排、日志终端与模板复用', 'Manage workload runtime, visual composer, logs/exec, and reusable blueprints')} />
        <ErrorAlert message={err} onClose={() => setErr('')} />
        <Card>
          <EmptyState
            icon={<Boxes className="h-6 w-6" />}
            title={tr('先搭建一个 Nomad 集群', 'Set up a Nomad cluster first')}
            description={tr('Job 需要在 Nomad Client 上运行。集群部署完成后，即可在这里可视化编排并运行第一个任务。', 'Jobs run on Nomad Clients. Once a cluster is deployed, you can visually compose and run your first job here.')}
            action={
              <Link to="/nomad" className="primary-button">
                {tr('前往 Nomad 集群', 'Go to Nomad Clusters')}
              </Link>
            }
          />
        </Card>
      </div>
    );
  }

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

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('Nomad Job 中心', 'Nomad Job Center')}
        subtitle={tr('一站式完成工作负载运行监控、日志终端排障、可视化编排与模板复用', 'Unified workload runtime monitoring, live logs & shell exec, visual composer, and templates')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => {
                void loadClusters();
                void loadJobs();
              }}
            >
              <RefreshCw className="h-4 w-4" />
              <span>{tr('刷新', 'Refresh')}</span>
            </Button>
            {isAdmin && clusterId && (
              <>
                <Button
                  disabled={!selectedCluster || needsDeployment}
                  onClick={() => setExportScope({
                    clusterId,
                    clusterName: selectedCluster.name,
                    namespace,
                  })}
                >
                  <Download className="h-4 w-4" />
                  <span>{tr('导出 HCL', 'Export HCL')}</span>
                </Button>
                <Button variant="primary" onClick={startFreshDraft}>
                  <FilePlus2 className="h-4 w-4" />
                  <span>{tr('新建任务', 'New Job')}</span>
                </Button>
              </>
            )}
          </div>
        }
      />

      {/* Cluster + Namespace + 3-Tab Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <ItemSwitcher
            label={tr('Nomad 集群', 'Nomad Cluster')}
            selectedId={clusterId}
            onSelect={(id) => {
              setClusterId(id);
              setInspectingJob(null, { clusterId: id });
            }}
            items={clusters.map((c) => ({
              id: c.id,
              name: c.name,
              status: c.init_state === 'uninitialized' ? 'uninitialized' : c.health_status,
            }))}
          />
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <span className="shrink-0">{tr('命名空间', 'Namespace')}</span>
            <div className="w-40">
              <Select
                aria-label={tr('任务命名空间', 'Job Namespace')}
                size="sm"
                value={namespace}
                onChange={(e) => {
                  setNamespace(e.target.value);
                  setInspectingJob(null, { namespace: e.target.value });
                }}
              >
                {pageTab === 'list' && <option value="*">{tr('全部 Namespace (*)', 'All Namespaces (*)')}</option>}
                {namespaceOptions.map((ns) => (
                  <option key={ns} value={ns}>
                    {ns}
                  </option>
                ))}
              </Select>
            </div>
          </div>
        </div>

        <SectionTabs
          tabs={[
            { id: 'list', label: tr('运行态 Jobs', 'Runtime Jobs'), badge: jobs.length },
            { id: 'templates', label: tr('模板库', 'Templates'), badge: STARTER_SAMPLES.length + templates.length },
          ]}
          active={pageTab}
          onChange={(next) => {
            const nextTab = next as JobCenterTab;
            updatePageTab(nextTab);
            if (nextTab === 'list') void loadJobs();
          }}
        />
      </div>

      <ErrorAlert message={err} onClose={() => setErr('')} />

      {needsDeployment && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200"
        >
          <p>{tr(`「${selectedCluster.name}」尚未部署。可以先编写配置，部署完成后再校验和运行。`, `"${selectedCluster.name}" is not deployed yet. You can draft configs now and validate or apply once deployed.`)}</p>
          <Link to={`/nomad?id=${clusterId}`} className="primary-button">
            {tr('前往部署集群', 'Deploy Cluster')}
          </Link>
        </div>
      )}

      {/* TAB 1: RUNTIME JOBS LIST OR INLINE RUNTIME PANEL */}
      {pageTab === 'list' &&
        (inspectingJob ? (
          <DeferredContent>
          <JobRuntimePanel
            key={`${clusterId}:${inspectingJob.namespace}:${inspectingJob.id}`}
            clusterId={clusterId}
            job={inspectingJob}
            onBack={() => {
              setInspectingJob(null);
              void loadJobs();
            }}
            onEdit={(j) => void loadJobForEdit(j)}
            onChanged={() => void loadJobs()}
            onDeleted={() => {
              setInspectingJob(null);
              void loadJobs();
            }}
          />
          </DeferredContent>
        ) : (
          <div className="space-y-4">
            {/* Compact Status Filter + Search Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { id: 'all', label: tr('全部', 'All'), count: jobStats.total },
                  { id: 'running', label: tr('运行中', 'Running'), count: jobStats.running },
                  { id: 'pending', label: tr('等待中', 'Pending'), count: jobStats.pending },
                  { id: 'stopped', label: tr('已停止', 'Stopped'), count: jobStats.stopped },
                ].map((f) => {
                  const active = statusFilter === f.id;
                  const pendingAttention = f.id === 'pending' && !active && f.count > 0;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setStatusFilter(f.id as typeof statusFilter)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                        active
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/20 dark:text-indigo-200'
                          : pendingAttention
                          ? 'border-amber-200 bg-amber-50/70 text-amber-800 hover:border-amber-300 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-200'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
                      }`}
                    >
                      <span>{f.label}</span>
                      <span className="font-mono text-[11px] opacity-75">{f.count}</span>
                    </button>
                  );
                })}
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={tr('搜索 Job 名称、类型、驱动或命名空间…', 'Search job name, type, driver, or namespace...')}
                  className="w-full rounded-xl border border-slate-200 bg-white py-1.5 pl-9 pr-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <Card
              title={tr(`运行态 Jobs (${filteredJobs.length})`, `Runtime Jobs (${filteredJobs.length})`)}
              description={tr('点击任意 Job 名称或「运行态」可直接查看副本状态、实时日志、资源监控、文件浏览器与 Web 终端', 'Click any job name or "Runtime" to inspect allocations, live logs, metrics, files, and Web Exec')}
              actions={
                isAdmin && selectedPartitions.selected.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {selectedPartitions.active.length > 0
                        ? tr(
                            `已选 ${selectedPartitions.selected.length} 项（含 ${selectedPartitions.active.length} 个未停止）`,
                            `${selectedPartitions.selected.length} selected (${selectedPartitions.active.length} active)`,
                          )
                        : tr(`已选 ${selectedPartitions.selected.length} 项`, `${selectedPartitions.selected.length} selected`)}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={batchPurging}
                      onClick={() => setSelectedJobKeys([])}
                    >
                      <span>{tr('取消选择', 'Clear')}</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      loading={batchPurging}
                      onClick={() => void handleBatchPurge()}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{tr(`批量删除 (${selectedPartitions.selected.length})`, `Purge (${selectedPartitions.selected.length})`)}</span>
                    </Button>
                  </div>
                ) : undefined
              }
            >
              {jobs.length === 0 ? (
                <EmptyState
                  title={tr('当前命名空间暂无运行中的 Job', 'No jobs in this namespace')}
                  description={tr('内置 Nginx、PostgreSQL + Vault、Redis + Vault 等开箱蓝图，一键即可可视化编排并提交运行。', 'Built-in blueprints like Nginx, PostgreSQL + Vault, and Redis + Vault are ready for one-click visual composition.')}
                  action={
                    isAdmin ? (
                      <div className="flex flex-wrap justify-center gap-2">
                        <Button size="sm" variant="primary" onClick={startFreshDraft}>
                          <FilePlus2 className="h-3.5 w-3.5" />
                          <span>{tr('可视化新建任务', 'New Visual Job')}</span>
                        </Button>
                        <Button size="sm" onClick={() => updatePageTab('templates')}>
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>{tr('浏览场景蓝图', 'Browse Blueprints')}</span>
                        </Button>
                      </div>
                    ) : undefined
                  }
                />
              ) : filteredJobs.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 py-8 text-center">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {statusFilter === 'running' && !searchQuery.trim()
                      ? tr(
                          `当前没有运行中的任务（本命名空间共 ${jobStats.total} 个：${jobStats.pending} 个等待中、${jobStats.stopped} 个已停止）`,
                          `No running jobs right now (${jobStats.total} total in namespace: ${jobStats.pending} pending, ${jobStats.stopped} stopped)`,
                        )
                      : tr('没有符合筛选条件的任务', 'No jobs match the current filter')}
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {statusFilter !== 'all' && (
                      <Button size="sm" onClick={() => setStatusFilter('all')}>
                        <span>{tr(`查看全部 (${jobStats.total})`, `Show All (${jobStats.total})`)}</span>
                      </Button>
                    )}
                    {statusFilter !== 'pending' && jobStats.pending > 0 && (
                      <Button size="sm" onClick={() => setStatusFilter('pending')}>
                        <span>{tr(`查看等待中 (${jobStats.pending})`, `Show Pending (${jobStats.pending})`)}</span>
                      </Button>
                    )}
                    {searchQuery.trim() && (
                      <Button size="sm" variant="ghost" onClick={() => setSearchQuery('')}>
                        <span>{tr('清空搜索', 'Clear Search')}</span>
                      </Button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[700px] text-left text-xs whitespace-nowrap">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                        {isAdmin && (
                          <th className="w-9 py-2.5 pr-3">
                            <input
                              ref={selectAllRef}
                              type="checkbox"
                              className="block cursor-pointer"
                              disabled={batchPurging}
                              aria-label={tr('全选当前筛选结果中的 Job', 'Select all visible jobs')}
                              title={tr('全选当前筛选结果', 'Select all visible jobs')}
                              checked={allVisibleSelected}
                              onChange={(e) =>
                                setSelectedJobKeys((prev) =>
                                  toggleAllVisibleJobs(prev, filteredJobs, e.target.checked, effectiveBuilderNamespace),
                                )
                              }
                            />
                          </th>
                        )}
                        <th className="py-2.5 pr-4 font-medium">{tr('Job 名称', 'Job Name')}</th>
                        <th className="py-2.5 pr-4 font-medium">{tr('运行状态', 'Status')}</th>
                        <th className="py-2.5 pr-4 font-medium">{tr('类型', 'Type')}</th>
                        <th className="py-2.5 pr-4 font-medium">{tr('驱动', 'Driver')}</th>
                        <th className="py-2.5 pr-4 font-medium">{tr('命名空间', 'Namespace')}</th>
                        <th className="py-2.5 text-right font-medium">{tr('操作', 'Actions')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {filteredJobs.map((j) => {
                        const jobNs = j.namespace || effectiveBuilderNamespace;
                        const rowKey = jobSelectionKey(j, effectiveBuilderNamespace);
                        const isRowSelected = selectedKeySet.has(rowKey);
                        const isEditing = isEditingJob(clusterId, jobNs, j.id);
                        const drivers: string[] = Array.isArray(j.drivers) ? j.drivers : [];
                        return (
                          <tr
                            key={rowKey}
                            className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/30 ${
                              isRowSelected ? 'bg-indigo-50/40 dark:bg-indigo-500/10' : ''
                            }`}
                          >
                            {isAdmin && (
                              <td className="py-3 pr-3">
                                <input
                                  type="checkbox"
                                  className="block cursor-pointer"
                                  disabled={batchPurging}
                                  aria-label={tr(`选择 Job ${j.id}`, `Select Job ${j.id}`)}
                                  checked={isRowSelected}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setSelectedJobKeys((prev) =>
                                      checked
                                        ? prev.includes(rowKey)
                                          ? prev
                                          : [...prev, rowKey]
                                        : prev.filter((k) => k !== rowKey),
                                    );
                                  }}
                                />
                              </td>
                            )}
                            <td className="py-3 pr-4">
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setInspectingJob({ ...j, namespace: jobNs })}
                                  title={tr('查看 Allocations、实时日志与终端', 'Inspect Allocations, live logs, and terminal')}
                                  className="font-mono text-[13px] font-semibold text-slate-900 hover:text-indigo-600 hover:underline dark:text-slate-100 dark:hover:text-indigo-400 text-left"
                                >
                                  {j.id}
                                </button>
                                {isEditing && <Badge tone="blue">{tr('编排中', 'Editing')}</Badge>}
                              </div>
                            </td>
                            <td className="py-3 pr-4">
                              <StatusBadge value={j.stop ? 'stopped' : j.status} />
                            </td>
                            <td className="py-3 pr-4 text-slate-600 dark:text-slate-300">{j.type || 'service'}</td>
                            <td className="py-3 pr-4">
                              {drivers.length > 0 ? (
                                <div className="flex flex-wrap items-center gap-1">
                                  {drivers.map((d) => (
                                    <Badge key={d} tone={driverTone(d)}>
                                      <span className="font-mono">{d}</span>
                                    </Badge>
                                  ))}
                                </div>
                              ) : (
                                <span className="text-slate-400 dark:text-slate-500">-</span>
                              )}
                            </td>
                            <td className="py-3 pr-4 font-mono text-slate-600 dark:text-slate-300">{jobNs}</td>
                            <td className="py-3 text-right">
                              <div className="flex flex-wrap items-center justify-end gap-1.5">
                                <Button
                                  size="sm"
                                  variant="primary"
                                  onClick={() => setInspectingJob({ ...j, namespace: jobNs })}
                                >
                                  <Activity className="h-3.5 w-3.5" />
                                  <span>{tr('运行态', 'Runtime')}</span>
                                </Button>
                                {isAdmin && (
                                  <Button size="sm" onClick={() => void loadJobForEdit({ id: j.id, namespace: jobNs })}>
                                    <Pencil className="h-3.5 w-3.5" />
                                    <span>{tr('编排编辑', 'Edit')}</span>
                                  </Button>
                                )}
                                {isAdmin && (
                                  <>
                                    <button
                                      type="button"
                                      title={tr('启动 Job', 'Start Job')}
                                      aria-label={tr(`启动 ${j.id}`, `Start ${j.id}`)}
                                      disabled={!j.stop}
                                      onClick={() =>
                                        void apiPost(
                                          `/api/v1/nomad/${clusterId}/namespaces/${encodeURIComponent(jobNs)}/jobs/${encodeURIComponent(j.id)}/start`,
                                          {},
                                        )
                                          .then(() => {
                                            toast.success(tr(`已启动 Job ${j.id}`, `Started Job ${j.id}`));
                                            return loadJobs();
                                          })
                                          .catch((ex) => setErr(ex.message))
                                      }
                                      className="rounded-lg p-1.5 text-slate-400 transition hover:bg-emerald-50 hover:text-emerald-600 disabled:opacity-35 disabled:pointer-events-none dark:hover:bg-emerald-500/15 dark:hover:text-emerald-400"
                                    >
                                      <Play className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      title={tr('停止 Job', 'Stop Job')}
                                      aria-label={tr(`停止 ${j.id}`, `Stop ${j.id}`)}
                                      disabled={j.stop}
                                      onClick={async () => {
                                        if (
                                          !(await askConfirm(tr(`确认停止运行中的 Job「${j.id}」（Namespace: ${jobNs}）吗？`, `Stop running Job "${j.id}" (Namespace: ${jobNs})?`), {
                                            title: tr('停止 Job', 'Stop Job'),
                                            confirmText: tr('确认停止', 'Stop'),
                                            danger: true,
                                          }))
                                        ) {
                                          return;
                                        }
                                        void apiPost(
                                          `/api/v1/nomad/${clusterId}/namespaces/${encodeURIComponent(jobNs)}/jobs/${encodeURIComponent(j.id)}/stop`,
                                          {},
                                        )
                                          .then(() => {
                                            toast.success(tr(`已停止 Job ${j.id}`, `Stopped Job ${j.id}`));
                                            return loadJobs();
                                          })
                                          .catch((ex) => setErr(ex.message));
                                      }}
                                      className="rounded-lg p-1.5 text-slate-400 transition hover:bg-amber-50 hover:text-amber-600 disabled:opacity-35 disabled:pointer-events-none dark:hover:bg-amber-500/15 dark:hover:text-amber-400"
                                    >
                                      <CircleStop className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      title={tr('清理并彻底删除 Job', 'Purge and delete Job')}
                                      aria-label={tr(`清理 ${j.id}`, `Purge ${j.id}`)}
                                      onClick={async () => {
                                        if (
                                          !(await askConfirm(tr(`确认清理并彻底删除 Job「${j.id}」（Namespace: ${jobNs}）吗？`, `Purge and permanently delete Job "${j.id}" (Namespace: ${jobNs})?`), {
                                            title: tr('清理删除 Job', 'Purge Job'),
                                            confirmText: tr('确认 Purge', 'Purge'),
                                            danger: true,
                                          }))
                                        ) {
                                          return;
                                        }
                                        void apiPost(
                                          `/api/v1/nomad/${clusterId}/namespaces/${encodeURIComponent(jobNs)}/jobs/${encodeURIComponent(j.id)}/purge`,
                                          { confirm_job_id: j.id },
                                        )
                                          .then(() => {
                                            toast.success(tr(`已清理 Job ${j.id}`, `Purged Job ${j.id}`));
                                            return loadJobs();
                                          })
                                          .catch((ex) => setErr(ex.message));
                                      }}
                                      className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>
        ))}

      {/* TAB 3: BLUEPRINTS & CUSTOM TEMPLATES */}
      {pageTab === 'templates' && (
        <div className="space-y-5">
          <Card
            title={tr(`内置场景蓝图 (${STARTER_SAMPLES.length})`, `Starter Blueprints (${STARTER_SAMPLES.length})`)}
            description={tr('点击即可载入可视化编排工作台，快速修改镜像、端口、资源与 Vault 密钥并运行', 'Click to load into Visual Composer to customize image, ports, resources, and Vault secrets')}
          >
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <div className="relative w-full sm:max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  aria-label={tr('搜索内置蓝图', 'Search starter blueprints')}
                  placeholder={tr('搜索名称、用途或标签，如 Vault、网关…', 'Search names, descriptions or tags...')}
                  value={blueprintQuery}
                  onChange={(e) => setBlueprintQuery(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <span role="status" className="text-xs text-slate-500 dark:text-slate-400">
                {tr(`${filteredBlueprints.length} / ${STARTER_SAMPLES.length} 个蓝图`, `${filteredBlueprints.length} / ${STARTER_SAMPLES.length} blueprints`)}
              </span>
            </div>
            {filteredBlueprints.length === 0 && (
              <EmptyState
                title={tr('没有匹配的蓝图', 'No matching blueprints')}
                description={tr('尝试其他名称、用途或 Docker、Vault 等标签。', 'Try another name, description or a tag such as Docker or Vault.')}
                action={<Button size="sm" onClick={() => setBlueprintQuery('')}>{tr('清除筛选', 'Clear search')}</Button>}
              />
            )}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 text-xs">
              {filteredBlueprints.map((s) => {
                const reqs = getBlueprintRequires(s, locale);
                return (
                  <div
                    key={s.id}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200/90 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-950/40"
                  >
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-sm text-slate-900 dark:text-slate-100">{getBlueprintLabel(s, locale)}</span>
                        <div className="flex flex-wrap gap-1">
                          {getBlueprintTags(s, locale).map((tag) => (
                            <Badge key={tag} tone={tag === 'Vault' ? 'green' : tag === 'Docker' ? 'blue' : 'neutral'}>
                              {tag}
                            </Badge>
                          ))}
                        </div>
                      </div>
                      <p className="leading-5 text-slate-500 dark:text-slate-400">{getBlueprintDesc(s, locale)}</p>
                      {reqs.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <span className="text-[11px] text-slate-400 dark:text-slate-500">{tr('前置：', 'Requires:')}</span>
                          {reqs.map((req, idx) => (
                            <span
                              key={idx}
                              className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                                req.kind === 'vault'
                                  ? 'border-emerald-200 bg-emerald-50/80 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                                  : req.kind === 'port'
                                    ? 'border-amber-200 bg-amber-50/80 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300'
                                    : req.kind === 'driver'
                                      ? 'border-indigo-200 bg-indigo-50/70 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300'
                                      : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                              }`}
                            >
                              {req.label}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-3 dark:border-slate-800">
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => loadDraftIntoComposer(s.hcl, isAdmin ? 'visual' : 'hcl', { blueprintId: s.id })}
                      >
                        <LayoutGrid className="h-3.5 w-3.5" />
                        <span>{tr('可视化编排', 'Visual Builder')}</span>
                      </Button>
                      <Button size="sm" onClick={() => loadDraftIntoComposer(s.hcl, 'hcl', { blueprintId: s.id })}>
                        {tr('HCL 源码', 'Edit HCL')}
                      </Button>
                      <Button
                        size="sm"
                        onClick={() =>
                          setPreviewTarget({
                            title: getBlueprintLabel(s, locale),
                            hcl: s.hcl,
                            blueprint: s,
                          })
                        }
                      >
                        <ShieldCheck className="h-3.5 w-3.5" />
                        <span>{tr('前置体检', 'Preflight')}</span>
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => setPreviewTarget({ title: getBlueprintLabel(s, locale), hcl: s.hcl, blueprint: s, connectionGuide: true })}
                      >
                        <BookOpen className="h-3.5 w-3.5" />
                        <span>{tr('连接与使用', 'Connect & Use')}</span>
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          <Card
            title={tr(`自定义模板库 (${templates.length})`, `Custom Templates (${templates.length})`)}
            actions={
              templates.length > 0 && (
                <div className="relative w-52">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={tr('筛选模板名称…', 'Filter templates...')}
                    className="w-full rounded-lg border border-slate-200 bg-white py-1 pl-8 pr-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
              )
            }
          >
            {templates.length === 0 ? (
              <EmptyState
                title={tr('暂无自定义模板', 'No custom templates')}
                description={tr('在「编排工作台」底部输入模板名称并点击「存为模板」，方便团队一键复用。', 'Enter a template name at the bottom of the Composer and click "Save Template" for reuse.')}
              />
            ) : filteredTemplates.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">{tr('没有匹配的模板', 'No matching templates')}</div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs">
                {filteredTemplates.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/90 bg-slate-50/50 p-3.5 dark:border-slate-800 dark:bg-slate-900/50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-semibold text-slate-800 dark:text-slate-100">{t.name}</div>
                      <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400" title={t.description || ''}>
                        {t.description || tr('自定义 HCL 模板', 'Custom HCL Template')}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        size="sm"
                        onClick={() =>
                          setPreviewTarget({
                            title: t.name,
                            hcl: t.hcl || '',
                            customDescription: t.description || '',
                          })
                        }
                      >
                        <ShieldCheck className="h-3.5 w-3.5" />
                        <span>{tr('体检', 'Check')}</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() =>
                          loadDraftIntoComposer(t.hcl || '', isAdmin ? 'visual' : 'hcl', {
                            customDescription: t.description || '',
                          })
                        }
                      >
                        {tr('载入编排', 'Load')}
                      </Button>
                      {isAdmin && (
                        <button
                          type="button"
                          title={tr('删除模板', 'Delete template')}
                          aria-label={tr(`删除模板 ${t.name}`, `Delete template ${t.name}`)}
                          onClick={async () => {
                            if (
                              !(await askConfirm(tr(`确认删除 Job 模板「${t.name}」吗？`, `Delete job template "${t.name}"?`), {
                                title: tr('删除模板', 'Delete Template'),
                                confirmText: tr('确认删除', 'Delete'),
                                danger: true,
                              }))
                            ) {
                              return;
                            }
                            void apiDelete(`/api/v1/job-templates/${t.id}`)
                              .then(() => {
                                toast.success(tr(`已删除模板 ${t.name}`, `Deleted template ${t.name}`));
                                return loadClusters();
                              })
                              .catch((ex) => setErr(ex.message));
                          }}
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {isAdmin && exportScope && <JobExportModal scope={exportScope} onClose={() => setExportScope(null)} />}

      {/* Template Library Live Preflight Preview Modal */}
      <Modal
        open={Boolean(previewTarget)}
        title={
          previewTarget
            ? tr(`模板指引 · ${previewTarget.title}`, `Template Guide · ${previewTarget.title}`)
            : ''
        }
        onClose={() => setPreviewTarget(null)}
        wide
      >
        {previewTarget && (
          <div className="space-y-4 text-xs">
            {previewTarget.blueprint && (
              <p className="leading-5 text-slate-600 dark:text-slate-300">
                {getBlueprintDesc(previewTarget.blueprint, locale)}
              </p>
            )}
            <JobPreflightPanel
              checks={previewChecks}
              loading={previewLoading}
              error={previewErr}
              blueprint={previewTarget.blueprint}
              customDescription={previewTarget.customDescription}
              clusterName={selectedCluster?.name}
              needsDeployment={needsDeployment}
              isAdmin={isAdmin}
              defaultExpanded={!previewTarget.connectionGuide}
              onRefresh={() => void runPreviewPreflight(previewTarget)}
              onFixAction={handleFixAction}
            />
            <JobUsagePanel
              source={previewTarget.hcl}
              clusterId={clusterId}
              namespace={effectiveBuilderNamespace}
              isAdmin={isAdmin}
              defaultExpanded={previewTarget.connectionGuide}
            />
            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200/70 pt-3 dark:border-slate-800">
              <Button size="sm" onClick={() => setPreviewTarget(null)}>
                {tr('关闭', 'Close')}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  const target = previewTarget;
                  setPreviewTarget(null);
                  loadDraftIntoComposer(target.hcl, 'hcl', {
                    blueprintId: target.blueprint?.id,
                    customDescription: target.customDescription,
                  });
                }}
              >
                {tr('载入 HCL 源码', 'Load HCL')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  const target = previewTarget;
                  setPreviewTarget(null);
                  loadDraftIntoComposer(target.hcl, isAdmin ? 'visual' : 'hcl', {
                    blueprintId: target.blueprint?.id,
                    customDescription: target.customDescription,
                  });
                }}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span>{tr('载入可视化编排', 'Load in Visual Builder')}</span>
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <VaultRoleQuickFixModal
        open={Boolean(roleFixAction)}
        action={roleFixAction}
        clusterMode={selectedCluster?.mode}
        onClose={() => setRoleFixAction(null)}
        onFixed={handleFixCompleted}
      />

      <VaultKVQuickFixModal
        open={Boolean(kvFixAction)}
        action={kvFixAction}
        secretHints={previewTarget?.blueprint?.secretHints}
        onClose={() => setKvFixAction(null)}
        onFixed={handleFixCompleted}
      />
    </div>
  );
}
