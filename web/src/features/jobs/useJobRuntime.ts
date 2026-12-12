import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { desiredGroupCounts } from '../../lib/jobRuntimeCounts';
import { openSSE } from '../../lib/api';
import { getJob, getJobView, jobLifecycle, listJobRevisions, scaleJobGroup } from '../../api/jobs.ts';
import { allocationLogStreamPath, getAllocation, getAllocationStats, listAllocationFiles, type NomadJSON, nomadWatchPath, readAllocationFile } from '../../api/nomad.ts';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { useToast } from '../../components/Toast';
import { useConfirm } from '../../components/ConfirmDialog';
import { AllocCapacity, appendResourceSample, extractAllocCapacity, extractResourceSamples, ResourceSample, sortAllocationsByTimeDesc } from '../../lib/allocResourceChart';

export const logModes = ['stdout', 'stderr', 'all'] as const;
export type LogMode = (typeof logModes)[number];

export interface JobRuntimeRef {
  id: string;
  namespace: string;
  status?: string;
  type?: string;
  stop?: boolean;
  groups?: string[];
  periodic?: boolean;
  parameterized?: boolean;
}

export interface JobRuntimePanelProps {
  clusterId: string;
  job: JobRuntimeRef;
  onBack: () => void;
  onEdit: (job: JobRuntimeRef) => void;
  getImpactWarning?: () => string;
  onChanged?: () => void;
  onDeleted?: () => void;
}

/**
 * State of the job runtime view: the job's summary, allocations,
 * deployments, evaluations and revisions, live refresh, scaling and the
 * allocation drawer (stats, logs, files).
 */
export function useJobRuntime(props: JobRuntimePanelProps) {
  const {
    clusterId,
    job,
    onBack,
    onEdit,
    getImpactWarning,
    onChanged,
    onDeleted,
  } = props;
  const { isAdmin } = useAuth();
  const { locale, tr } = useI18n();
  const toast = useToast();
  const askConfirm = useConfirm();
  const [searchParams, setSearchParams] = useSearchParams();
  const routeAlloc = searchParams.get('allocation') || '';
  const routeTask = searchParams.get('task') || '';
  const routeAllocTab = searchParams.get('alloc_tab') || 'logs';
  const routeLogType = searchParams.get('log_type') || 'stdout';
  const updateRuntimeRoute = (values: Record<string, string>) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [key, value] of Object.entries(values)) value ? next.set(key, value) : next.delete(key);
      return next;
    });
  };

  const [selectedJob, setSelectedJob] = useState<JobRuntimeRef>(job);
  const [jobSummary, setJobSummary] = useState<any>(null);
  const [jobAllocs, setJobAllocs] = useState<any[]>([]);
  const [jobDeps, setJobDeps] = useState<any[]>([]);
  const [jobEvals, setJobEvals] = useState<any[]>([]);
  const [revisions, setRevisions] = useState<any[]>([]);
  const [groupCounts, setGroupCounts] = useState<Record<string, number>>({});
  const [serverCounts, setServerCounts] = useState<Record<string, number>>({});
  const [draftBases, setDraftBases] = useState<Record<string, number>>({});
  const [scalingGroup, setScalingGroup] = useState('');
  const [busyAction, setBusyAction] = useState('');
  const [err, setErr] = useState('');

  // Allocation inspection drawer state
  const [selectedAlloc, setSelectedAlloc] = useState<any>(null);
  const [allocStats, setAllocStats] = useState<any>(null);
  const [allocCapacity, setAllocCapacity] = useState<AllocCapacity>({ cpuMHz: 0, memMB: 0 });
  const [cpuHist, setCpuHist] = useState<ResourceSample[]>([]);
  const [memHist, setMemHist] = useState<ResourceSample[]>([]);
  const [statsNowTs, setStatsNowTs] = useState<number>(() => Date.now());
  const [fsPath, setFsPath] = useState('');
  const [fsFiles, setFsFiles] = useState<any[]>([]);
  const [fsLoading, setFsLoading] = useState(false);
  const [filePreview, setFilePreview] = useState<{ path: string; text: string } | null>(null);
  const [allocLogs, setAllocLogs] = useState('');
  const [autoScrollLogs, setAutoScrollLogs] = useState(true);
  const allocLogRef = useRef<HTMLPreElement>(null);
  const [logTask, setLogTask] = useState('');
  const [logType, setLogType] = useState<LogMode>('stdout');
  const [logRevision, setLogRevision] = useState(0);
  const [allocTab, setAllocTab] = useState<'logs' | 'events' | 'files'>('logs');
  const [terminal, setTerminal] = useState<{ allocId: string; task: string; action?: string } | null>(null);

  const jobRequestRef = useRef(0);
  const allocRequestRef = useRef(0);
  const fsRequestRef = useRef(0);
  const allocCapacityRef = useRef<AllocCapacity>({ cpuMHz: 0, memMB: 0 });
  const jobId = job.id;
  const jobNs = job.namespace || 'default';

  const closeAllocDrawer = useCallback(() => {
    ++allocRequestRef.current;
    ++fsRequestRef.current;
    allocCapacityRef.current = { cpuMHz: 0, memMB: 0 };
    setSelectedAlloc(null);
    setAllocStats(null);
    setAllocCapacity({ cpuMHz: 0, memMB: 0 });
    setCpuHist([]);
    setMemHist([]);
    setAllocLogs('');
    setFsFiles([]);
    setFsPath('');
    setFsLoading(false);
    setFilePreview(null);
  }, []);

  const loadJobRuntime = useCallback(
    async (silent = false) => {
      const request = ++jobRequestRef.current;
      if (!silent) {
        setJobSummary(null);
        setErr('');
      }
      try {
        const [sum, allocs, deps, evals, detail, rev] = await Promise.all([
          getJobView(clusterId, jobNs, jobId, 'summary'),
          getJobView(clusterId, jobNs, jobId, 'allocations'),
          getJobView(clusterId, jobNs, jobId, 'deployments'),
          getJobView(clusterId, jobNs, jobId, 'evaluations'),
          // Read loosely: the code below also accepts older response shapes.
          (getJob(clusterId, jobNs, jobId) as Promise<NomadJSON>).catch(() => null),
          listJobRevisions(clusterId, jobNs, jobId).catch(() => ({ revisions: [] })),
        ]);
        if (request !== jobRequestRef.current) return;

        const meta = detail?.job?.summary || detail?.job;
        const rawGroups = Array.isArray(meta?.groups)
          ? meta.groups
          : Array.isArray(detail?.job?.TaskGroups)
            ? detail.job.TaskGroups
            : Array.isArray(job.groups)
              ? job.groups
              : [];
        const groupNames: string[] = rawGroups
          .map((g: any) => (typeof g === 'string' ? g : g?.name || g?.Name || ''))
          .filter(Boolean);
        const s = sum.data || sum.summary || sum;
        const summaryMap: Record<string, any> = s?.Summary || {};
        const finalGroupNames = groupNames.length > 0 ? groupNames : Object.keys(summaryMap);

        const enriched: JobRuntimeRef = {
          id: meta?.id || jobId,
          namespace: meta?.namespace || jobNs,
          type: detail?.job?.type || meta?.type || job.type || 'service',
          status: detail?.job?.status || meta?.status || job.status,
          stop: detail?.job?.stop ?? meta?.stop ?? job.stop,
          groups: finalGroupNames,
          periodic: Boolean(
            typeof meta?.periodic === 'boolean'
              ? meta.periodic
              : (meta?.periodic?.Enabled ?? meta?.periodic?.enabled ?? job.periodic),
          ),
          parameterized: Boolean(
            typeof meta?.parameterized === 'boolean'
              ? meta.parameterized
              : (meta?.parameterized && Object.keys(meta.parameterized).length > 0) || job.parameterized,
          ),
        };
        setSelectedJob(enriched);
        setJobSummary(s);
        const nextAllocs = sortAllocationsByTimeDesc(allocs.data || allocs.allocations || []);
        setJobAllocs(nextAllocs);
        setSelectedAlloc((current: any) => {
          const live = current && nextAllocs.find((alloc: any) => alloc.ID === current.ID);
          return live ? { ...current, ClientStatus: live.ClientStatus, DesiredStatus: live.DesiredStatus, TaskStates: live.TaskStates } : current;
        });
        setJobDeps(deps.data || deps.deployments || []);
        setJobEvals(evals.data || evals.evaluations || []);
        setRevisions(rev?.revisions || []);

        setServerCounts(desiredGroupCounts(detail));
      } catch (ex: any) {
        if (request === jobRequestRef.current) setErr(ex?.message || tr('加载 Job 运行态失败', 'Failed to load Job runtime'));
      }
    },
    [clusterId, jobId, jobNs, tr],
  );

  useEffect(() => {
    closeAllocDrawer();
    setSelectedJob(job);
    setGroupCounts({});
    setDraftBases({});
    setServerCounts({});
    void loadJobRuntime(false);
  }, [clusterId, jobId, jobNs, loadJobRuntime, closeAllocDrawer]);

  // Live SSE auto-refresh for job runtime
  useEffect(() => {
    const ref = `${jobNs}/${encodeURIComponent(jobId)}`;
    const topics = ['jobs', `allocs/${ref}`, `deployments/${ref}`, `evals/${ref}`];
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = openSSE(nomadWatchPath(clusterId, topics), {
      onEvent: (ev) => {
        if (ev === 'change' || ev === 'watch' || ev === 'update') {
          // 合并多个主题同时到达的变更，避免重复读取整组运行态数据。
          clearTimeout(refreshTimer);
          refreshTimer = setTimeout(() => void loadJobRuntime(true), 150);
        }
      },
    });
    return () => {
      clearTimeout(refreshTimer);
      stop();
    };
  }, [clusterId, jobId, jobNs, loadJobRuntime]);

  const inspectAlloc = async (alloc: any, initialTab: 'logs' | 'events' | 'files' = 'logs', navigate = true) => {
    const request = ++allocRequestRef.current;
    ++fsRequestRef.current;
    const sameAlloc = selectedAlloc?.ID === alloc.ID;
    const initialCap = extractAllocCapacity(alloc);
    allocCapacityRef.current = initialCap;
    setAllocTab(initialTab);
    setSelectedAlloc(alloc);
    setAllocCapacity(initialCap);
    setAllocStats(null);
    setFsFiles([]);
    if (!sameAlloc) {
      setCpuHist([]);
      setMemHist([]);
    }
    setAllocLogs('');
    setLogRevision((r) => r + 1);
    setFsPath('');
    setFsLoading(false);
    setFilePreview(null);
    const firstTask = Object.keys(alloc.TaskStates || {})[0] || '';
    if (navigate) updateRuntimeRoute({ allocation: alloc.ID, alloc_tab: initialTab, task: sameAlloc ? logTask : firstTask });
    setLogTask((current) => (routeTask || (sameAlloc && alloc.TaskStates?.[current] ? current : firstTask)));
    try {
      const [det, st, ls] = await Promise.all([
        getAllocation(clusterId, alloc.ID),
        getAllocationStats(clusterId, alloc.ID),
        listAllocationFiles(clusterId, alloc.ID, ''),
      ]);
      if (request !== allocRequestRef.current) return;
      const detail = det.allocation || alloc;
      const cap = extractAllocCapacity(detail);
      allocCapacityRef.current = cap;
      setSelectedAlloc(detail);
      setAllocCapacity(cap);
      setLogTask((current) =>
        (routeTask || current) && detail.TaskStates?.[routeTask || current] ? routeTask || current : Object.keys(detail.TaskStates || {})[0] || '',
      );
      const stats = st.stats || st;
      const ts = Date.now();
      const samples = extractResourceSamples(stats, cap, ts);
      setAllocStats(stats);
      setStatsNowTs(ts);
      setCpuHist((p) => (sameAlloc ? appendResourceSample(p, samples.cpu) : [samples.cpu]));
      setMemHist((p) => (sameAlloc ? appendResourceSample(p, samples.mem) : [samples.mem]));
      setFsFiles(ls.files || ls || []);
    } catch (ex: any) {
      if (request === allocRequestRef.current) {
        setErr(tr('该实例可能已清理或暂不可访问，可关闭详情后选择其他实例：', 'This allocation may have been removed or is temporarily unavailable. Close details and select another allocation: ') + (ex?.message || ''));
      }
    }
  };

  useEffect(() => {
    if (!routeAlloc) {
      if (selectedAlloc) closeAllocDrawer();
      return;
    }
    const tab = routeAllocTab === 'events' || routeAllocTab === 'files' ? routeAllocTab : 'logs';
    setAllocTab(tab);
    setLogType(routeLogType === 'stderr' || routeLogType === 'all' ? routeLogType : 'stdout');
    if (selectedAlloc?.ID !== routeAlloc) {
      void inspectAlloc(jobAllocs.find((alloc) => alloc.ID === routeAlloc) || { ID: routeAlloc }, tab, false);
    } else if (routeTask && selectedAlloc.TaskStates?.[routeTask]) {
      setLogTask(routeTask);
    }
  }, [routeAlloc, routeAllocTab, routeTask, routeLogType]);

  const closeInspection = () => {
    closeAllocDrawer();
    updateRuntimeRoute({ allocation: '', alloc_tab: '', task: '', log_type: '' });
  };

  const browseAllocDir = useCallback(
    async (targetPath: string) => {
      if (!selectedAlloc?.ID) return;
      const allocId = selectedAlloc.ID;
      const allocReq = allocRequestRef.current;
      const fsReq = ++fsRequestRef.current;
      setFsLoading(true);
      setErr('');
      try {
        const r = await listAllocationFiles(clusterId, allocId, targetPath);
        if (allocReq !== allocRequestRef.current || fsReq !== fsRequestRef.current) return;
        setFsPath(targetPath);
        setFsFiles(r.files || r || []);
      } catch (ex: any) {
        if (allocReq === allocRequestRef.current && fsReq === fsRequestRef.current) {
          setErr(ex?.message || tr('读取目录失败', 'Failed to list directory'));
        }
      } finally {
        if (allocReq === allocRequestRef.current && fsReq === fsRequestRef.current) {
          setFsLoading(false);
        }
      }
    },
    [clusterId, selectedAlloc?.ID, tr],
  );

  const previewAllocFile = useCallback(
    async (filePath: string) => {
      if (!selectedAlloc?.ID) return;
      try {
        const r = await readAllocationFile(clusterId, selectedAlloc.ID, filePath);
        setFilePreview({
          path: filePath,
          text: typeof r === 'string' ? r : r.data || JSON.stringify(r),
        });
      } catch (ex: any) {
        setErr(ex?.message || tr('预览文件失败', 'Failed to preview file'));
      }
    },
    [clusterId, selectedAlloc?.ID, tr],
  );

  useEffect(() => {
    if (!selectedAlloc?.ID) return;
    let active = true;
    const t = window.setInterval(async () => {
      try {
        const st = await getAllocationStats(clusterId, selectedAlloc.ID);
        if (!active) return;
        const stats = st.stats || st;
        const ts = Date.now();
        const samples = extractResourceSamples(stats, allocCapacityRef.current, ts);
        setAllocStats(stats);
        setStatsNowTs(ts);
        setCpuHist((p) => appendResourceSample(p, samples.cpu));
        setMemHist((p) => appendResourceSample(p, samples.mem));
      } catch {
        // Ignore transient polling errors
      }
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(t);
    };
  }, [clusterId, selectedAlloc?.ID]);

  useEffect(() => {
    if (!selectedAlloc?.ID || !logTask) return;
    setAllocLogs('');
    const streams = logType === 'all' ? ['stdout', 'stderr'] : [logType];
    const stopStreams = streams.map((stream) => {
      const stop = openSSE(
        allocationLogStreamPath(clusterId, selectedAlloc.ID, logTask, stream),
        {
          onEvent: (event, payload) => {
            if (event === 'end') {
              stop();
              return;
            }
            const data = typeof payload === 'string' ? payload : event === 'log' ? payload?.data : undefined;
            if (typeof data !== 'string' || !data) return;
            // SSE sends batches of complete lines. Append each batch as it arrives.
            const text = logType === 'all' ? data.replace(/[^\n]*\n|[^\n]+$/g, (line) => `[${stream}] ${line}`) : data;
            setAllocLogs((current) => current + text);
          },
        },
      );
      return stop;
    });
    return () => stopStreams.forEach((stop) => stop());
  }, [clusterId, selectedAlloc?.ID, logTask, logType, logRevision]);

  useEffect(() => {
    if (allocTab === 'logs' && autoScrollLogs && allocLogRef.current) {
      allocLogRef.current.scrollTop = allocLogRef.current.scrollHeight;
    }
  }, [allocLogs, autoScrollLogs, allocTab]);

  const handleLifecycle = async (action: 'start' | 'stop' | 'purge') => {
    const impact = action === 'stop' || action === 'purge' ? (getImpactWarning?.() || '') : '';
    if (action === 'stop') {
      const ok = await askConfirm(tr(`确认停止运行中的 Job「${selectedJob.id}」（Namespace: ${selectedJob.namespace}）吗？`, `Stop running Job "${selectedJob.id}" (Namespace: ${selectedJob.namespace})?`) + impact, {
        title: tr('停止 Job', 'Stop Job'),
        confirmText: tr('确认停止', 'Stop'),
        danger: true,
      });
      if (!ok) return;
    } else if (action === 'purge') {
      const ok = await askConfirm(tr(`确认清理并彻底删除 Job「${selectedJob.id}」（Namespace: ${selectedJob.namespace}）吗？此操作不可恢复。`, `Purge and permanently delete Job "${selectedJob.id}" (Namespace: ${selectedJob.namespace})? This cannot be undone.`) + impact, {
        title: tr('清理删除 Job', 'Purge Job'),
        confirmText: tr('确认 Purge', 'Purge'),
        danger: true,
      });
      if (!ok) return;
    }
    setBusyAction(action);
    setErr('');
    try {
      await jobLifecycle(clusterId, selectedJob.namespace || 'default', selectedJob.id, action);
      if (action === 'purge') {
        toast.success(tr(`已清理 Job ${selectedJob.id}`, `Purged Job ${selectedJob.id}`));
        onDeleted?.();
        return;
      }
      toast.success(action === 'start' ? tr(`已启动 Job ${selectedJob.id}`, `Started Job ${selectedJob.id}`) : tr(`已停止 Job ${selectedJob.id}`, `Stopped Job ${selectedJob.id}`));
      onChanged?.();
      await loadJobRuntime(true);
    } catch (ex: any) {
      setErr(ex?.message || tr(`执行 ${action} 失败`, `Failed to ${action} job`));
    } finally {
      setBusyAction('');
    }
  };

  const handleScaleGroup = async (groupName: string, count: number) => {
    setScalingGroup(groupName);
    setErr('');
    try {
      const latest = await getJob(clusterId, selectedJob.namespace, selectedJob.id);
      const current = desiredGroupCounts(latest)[groupName];
      if (current === undefined) throw new Error(tr('无法读取当前期望副本数，请刷新后重试', 'Cannot read the desired count. Refresh and retry.'));
      setServerCounts(desiredGroupCounts(latest));
      if (count === current) return;
      if (count < current || current !== serverCounts[groupName]) {
        const ok = await askConfirm(tr(`任务组「${groupName}」当前期望 ${current} → 目标 ${count}。${count < current ? '缩容会停止部分实例。' : '服务端数量已变化，请确认。'}`, `Task group "${groupName}": desired ${current} → target ${count}. ${count < current ? 'Scaling down stops allocations.' : 'The server count changed. Confirm the new target.'}`), {
          title: tr('确认副本数量变更', 'Confirm replica change'),
          confirmText: tr('确认变更', 'Confirm'),
          danger: count < current,
        });
        if (!ok) return;
      }
      await scaleJobGroup(clusterId, selectedJob.namespace, selectedJob.id, { group: groupName, count, expected_count: current });
      setGroupCounts((prev) => { const next = { ...prev }; delete next[groupName]; return next; });
      setDraftBases((prev) => { const next = { ...prev }; delete next[groupName]; return next; });
      toast.success(tr(`已提交任务组「${groupName}」扩缩容至 ${count}`, `Scaled task group "${groupName}" to ${count}`));
      onChanged?.();
      await loadJobRuntime(true);
    } catch (ex: any) {
      setErr(ex?.message || tr('扩缩容失败', 'Failed to scale group'));
    } finally {
      setScalingGroup('');
    }
  };

  const summaryEntries = Object.entries<any>(jobSummary?.Summary || {});
  const editCount = (name: string, count: number) => {
    setDraftBases((prev) => name in prev ? prev : { ...prev, [name]: serverCounts[name] });
    setGroupCounts((prev) => ({ ...prev, [name]: count }));
  };

  return {
    searchParams,
    setSearchParams,
    selectedJob,
    setSelectedJob,
    jobSummary,
    setJobSummary,
    jobAllocs,
    setJobAllocs,
    jobDeps,
    setJobDeps,
    jobEvals,
    setJobEvals,
    revisions,
    setRevisions,
    groupCounts,
    setGroupCounts,
    serverCounts,
    setServerCounts,
    draftBases,
    setDraftBases,
    scalingGroup,
    setScalingGroup,
    busyAction,
    setBusyAction,
    err,
    setErr,
    selectedAlloc,
    setSelectedAlloc,
    allocStats,
    setAllocStats,
    allocCapacity,
    setAllocCapacity,
    cpuHist,
    setCpuHist,
    memHist,
    setMemHist,
    statsNowTs,
    setStatsNowTs,
    fsPath,
    setFsPath,
    fsFiles,
    setFsFiles,
    fsLoading,
    setFsLoading,
    filePreview,
    setFilePreview,
    allocLogs,
    setAllocLogs,
    autoScrollLogs,
    setAutoScrollLogs,
    logTask,
    setLogTask,
    logType,
    setLogType,
    logRevision,
    setLogRevision,
    allocTab,
    setAllocTab,
    terminal,
    setTerminal,
    toast,
    askConfirm,
    routeAlloc,
    routeTask,
    routeAllocTab,
    routeLogType,
    updateRuntimeRoute,
    allocLogRef,
    jobRequestRef,
    allocRequestRef,
    fsRequestRef,
    allocCapacityRef,
    jobId,
    jobNs,
    closeAllocDrawer,
    loadJobRuntime,
    inspectAlloc,
    closeInspection,
    browseAllocDir,
    previewAllocFile,
    handleLifecycle,
    handleScaleGroup,
    summaryEntries,
    editCount,
    isAdmin,
    locale,
    tr,
    clusterId,
    job,
    onBack,
    onEdit,
    getImpactWarning,
    onChanged,
    onDeleted,
  };
}

export type JobRuntimeState = ReturnType<typeof useJobRuntime>;
