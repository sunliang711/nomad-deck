import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBackupConfig, putBackupConfig, testBackupTarget, type BackupConfigInput, type BackupTargetInput } from '../../api/backup.ts';
import { listClusters } from '../../api/clusters.ts';
import { createCronJob, deleteCronJob, listCronJobs, listCronRuns, previewCronSchedule, runCronJob, updateCronJob, type CronJobInput } from '../../api/cron.ts';
import { listIntegrations } from '../../api/integrations.ts';
import { useAuth } from '../../lib/auth';
import { describeCron } from '../../lib/cron';
import { useI18n } from '../../lib/i18n';
import { useOpsDrawer } from '../../lib/opsDrawer';
import { useToast } from '../../components/Toast';
import { useConfirm } from '../../components/ConfirmDialog';
import { Drawer } from '../../components/Drawer';
import { defaultBundleSelection, type BundleSelection } from '../../components/BundleSelection';
import { ABNORMAL_INTERVAL_JOBS, HEALTH_REMINDER_JOBS, PLAN_PRESETS, RETENTION_JOBS, defaultSafeKeepTarget, parseIgnoreList, resolveScheduleType, validateAbnormalIntervalDraft } from './cronConstants';

/**
 * State of the scheduled tasks page: task list, the create / edit drawer,
 * run history, SafeKeep disaster recovery targets and password prompts.
 */
export function useCronPage() {
  const { isAdmin } = useAuth();
  const { locale, isEn, tr } = useI18n();
  const { openTask } = useOpsDrawer();
  const toast = useToast();
  const askConfirm = useConfirm();

  const [loading, setLoading] = useState(true);
  const [jobs, setJobs] = useState<any[]>([]);
  const [clusters, setClusters] = useState<any[]>([]);
  const [integrations, setIntegrations] = useState<any[]>([]);
  const [backupCfg, setBackupCfg] = useState<any>(null);
  const [err, setErr] = useState('');
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);

  // Edit / Create Drawer
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState('');
  const [initialSnap, setInitialSnap] = useState('');
  const [form, setForm] = useState({
    name: '',
    schedule_type: 'daily',
    cron_expr: PLAN_PRESETS.daily,
    timezone: 'Asia/Singapore',
    timeout_seconds: 600,
    overlap_policy: 'skip_if_running',
    misfire_policy: 'skip',
    enabled: true,
    retention: '',
    reminder_interval: 'none',
    abnormal_interval: '',
    ignore_namespaces: '',
    ignore_job_prefixes: '',
    payload_type: 'cluster_snapshot',
    backup_selection: { items: [] } as BundleSelection,
    cluster_id: '',
    target_id: '',
    integration_id: '',
  });

  // Live schedule preview (5 occurrences)
  const [previewRuns, setPreviewRuns] = useState<string[]>([]);
  const [previewTimezone, setPreviewTimezone] = useState('');
  const [previewValid, setPreviewValid] = useState(false);
  const [previewStatus, setPreviewStatus] = useState('');
  const [previewError, setPreviewError] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const previewSeq = useRef(0);
  const previewTimer = useRef<number | null>(null);

  // Paginated History Drawer
  const [runsJob, setRunsJob] = useState<any>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [runsPage, setRunsPage] = useState(1);
  const [runsTotal, setRunsTotal] = useState(0);
  const [runsFailedOnly, setRunsFailedOnly] = useState(false);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsError, setRunsError] = useState('');
  const runsSeq = useRef(0);
  const runsPageSize = 20;

  // SafeKeep DR modal
  const [showDrModal, setShowDrModal] = useState(false);
  const [bkPass, setBkPass] = useState('');
  const [bkPassTouched, setBkPassTouched] = useState(false);
  const [bkSelection, setBkSelection] = useState<BundleSelection>(defaultBundleSelection);
  const [drTargets, setDrTargets] = useState<any[]>([]);
  const [skForm, setSkForm] = useState<any>({ ...defaultSafeKeepTarget });
  const [skTest, setSkTest] = useState<any>(null);
  const [pwAction, setPwAction] = useState<{ title: string; run: (pw: string) => Promise<void> } | null>(null);

  const load = useCallback(async () => {
    setErr('');
    try {
      const [cRes, clRes, intRes, bRes] = await Promise.all([
        listCronJobs(),
        listClusters(),
        listIntegrations(),
        isAdmin ? getBackupConfig() : Promise.resolve(null),
      ]);
      setJobs(cRes.cron_jobs || []);
      setClusters(clRes.clusters || []);
      setIntegrations(intRes.integrations || []);
      if (bRes?.backup) {
        setBackupCfg(bRes.backup);
        setDrTargets(bRes.backup.targets || []);
      }
    } catch (ex: any) {
      setErr(ex?.message || tr('加载定时任务失败', 'Failed to load cron jobs'));
    } finally {
      setLoading(false);
    }
  }, [isAdmin, tr]);

  useEffect(() => {
    void load();
  }, [load]);

  const safekeepTargets = (backupCfg?.targets || []).filter((t: any) => t.type === 'safekeep');
  const safeKeepSyncTip = tr(
    '先上传并等待 SafeKeep 写入上游存储完成，随后立刻回读下载验证文件大小与 SHA-256（要求上游同时具备读/下载权限）。',
    'Uploads and waits for SafeKeep upstream write, then immediately downloads and verifies file size and SHA-256 (requires upstream read/download permission).',
  );
  const safeKeepAsyncTip = tr(
    'SafeKeep 接收文件后即转入后台异步写入上游存储，不等待写入完成，也不做回读下载验证。',
    'SafeKeep queues the upstream write in the background without waiting for completion or read-back verification.',
  );
  const safeKeepModeTip = tr(
    'sync：先写后读验证（先等待 SafeKeep 写入上游完成，再回读下载校验大小与 SHA-256，需上游具备读权限）；async：SafeKeep 后台异步写入，不等待也不做回读验证。',
    'sync: write-then-read verification (waits for upstream write, then downloads to verify size and SHA-256; requires upstream read permission); async: SafeKeep writes asynchronously without waiting or read-back verification.',
  );

  const requestPreview = useCallback(
    (draft: { schedule_type: string; cron_expr: string; timezone: string }, immediate = false) => {
      if (previewTimer.current) {
        window.clearTimeout(previewTimer.current);
        previewTimer.current = null;
      }
      const seq = ++previewSeq.current;
      setPreviewValid(false);
      setPreviewRuns([]);
      setPreviewError(false);

      const expr = (PLAN_PRESETS[draft.schedule_type] || draft.cron_expr).trim();
      const tz = draft.timezone.trim();
      if (!expr) {
        setPreviewStatus(tr('请填写有效的五字段 Cron 表达式（分 时 日 月 周）。', 'Please enter a valid 5-field cron expression (min hour day month weekday).'));
        setPreviewError(true);
        setPreviewLoading(false);
        return;
      }
      if (!tz) {
        setPreviewStatus(tr('请填写有效的执行时区，例如 Asia/Singapore 或 UTC。', 'Please enter a valid timezone, e.g. Asia/Singapore or UTC.'));
        setPreviewError(true);
        setPreviewLoading(false);
        return;
      }

      setPreviewStatus(tr('正在计算执行时间…', 'Calculating next runs...'));
      setPreviewLoading(true);
      const run = async () => {
        try {
          const res = await previewCronSchedule({
            schedule_type: draft.schedule_type,
            cron_expression: expr,
            timezone: tz,
          });
          if (previewSeq.current !== seq) return;
          const times = res.next_runs || [];
          if (times.length === 0) throw new Error(tr('无法计算未来 5 次执行时间。', 'Unable to calculate the next 5 execution times.'));
          setPreviewRuns(times);
          setPreviewTimezone(res.timezone || tz);
          setPreviewStatus(describeCron(expr, locale) || expr);
          setPreviewError(false);
          setPreviewValid(true);
        } catch (ex: any) {
          if (previewSeq.current !== seq) return;
          setPreviewRuns([]);
          setPreviewStatus(ex?.message || tr('Cron 表达式或时区无效', 'Invalid cron expression or timezone'));
          setPreviewError(true);
          setPreviewValid(false);
        } finally {
          if (previewSeq.current === seq) setPreviewLoading(false);
        }
      };

      if (immediate) {
        void run();
      } else {
        previewTimer.current = window.setTimeout(() => void run(), 250);
      }
    },
    [locale, tr],
  );

  useEffect(() => {
    return () => {
      if (previewTimer.current) window.clearTimeout(previewTimer.current);
    };
  }, []);

  const updateDraft = (patch: Partial<typeof form>, repreview = false) => {
    setForm((prev) => {
      const next = { ...prev, ...patch };
      if (patch.schedule_type && PLAN_PRESETS[patch.schedule_type]) {
        next.cron_expr = PLAN_PRESETS[patch.schedule_type];
      }
      if (repreview && drawerOpen) {
        requestPreview({
          schedule_type: next.schedule_type,
          cron_expr: next.cron_expr,
          timezone: next.timezone,
        });
      }
      return next;
    });
  };

  const openCreateDrawer = () => {
    const next = {
      name: '',
      schedule_type: 'daily',
      cron_expr: PLAN_PRESETS.daily,
      timezone: 'Asia/Singapore',
      timeout_seconds: 600,
      overlap_policy: 'skip_if_running',
      misfire_policy: 'skip',
      enabled: true,
      retention: '',
      reminder_interval: 'none',
      abnormal_interval: '',
      ignore_namespaces: '',
      ignore_job_prefixes: '',
      payload_type: 'cluster_snapshot',
      backup_selection: defaultBundleSelection(),
      cluster_id: clusters[0]?.id || '',
      target_id: safekeepTargets[0]?.id || '',
      integration_id: integrations[0]?.id || '',
    };
    setCreating(true);
    setEditing(null);
    setForm(next);
    setInitialSnap(JSON.stringify(next));
    setFormErr('');
    setDrawerOpen(true);
    requestPreview(next, true);
  };

  const openEditDrawer = (j: any) => {
    const st = resolveScheduleType(j.schedule_type, j.cron_expr);
    const tz = j.timezone || j.effective_timezone || 'Asia/Singapore';
    const next = {
      name: j.name || '',
      schedule_type: st,
      cron_expr: PLAN_PRESETS[st] || j.cron_expr || PLAN_PRESETS.daily,
      timezone: tz,
      timeout_seconds: Number(j.timeout_seconds || 600),
      overlap_policy: j.overlap_policy || 'skip_if_running',
      misfire_policy: j.misfire_policy || 'skip',
      enabled: Boolean(j.enabled),
      retention: j.config?.retention || '',
      reminder_interval: j.config?.reminder_interval === 'hourly' || j.config?.reminder_interval === 'daily' ? j.config.reminder_interval : 'none',
      abnormal_interval: typeof j.config?.abnormal_interval === 'string' ? j.config.abnormal_interval : '',
      ignore_namespaces: Array.isArray(j.config?.ignore_namespaces) ? j.config.ignore_namespaces.join(', ') : '',
      ignore_job_prefixes: Array.isArray(j.config?.ignore_job_prefixes) ? j.config.ignore_job_prefixes.join(', ') : '',
      payload_type: j.payload?.type || 'cluster_snapshot',
      backup_selection: {
        items: [
          ...(j.payload?.selection?.items?.length
            ? j.payload.selection.items
            : backupCfg?.selection?.items?.length
              ? backupCfg.selection.items
              : defaultBundleSelection().items),
        ],
      },
      cluster_id: j.payload?.cluster_id || '',
      target_id: j.payload?.target_id || '',
      integration_id: '',
    };
    setCreating(false);
    setEditing(j);
    setForm(next);
    setInitialSnap(JSON.stringify(next));
    setFormErr('');
    setDrawerOpen(true);
    requestPreview(next, true);
  };

  const isDirty = useMemo(() => drawerOpen && JSON.stringify(form) !== initialSnap, [drawerOpen, form, initialSnap]);

  const closeDrawer = async () => {
    if (saving) return;
    if (
      isDirty &&
      !(await askConfirm(tr('有未保存的定时任务配置，确认放弃修改吗？', 'There are unsaved cron job changes. Discard them?'), {
        title: tr('放弃未保存更改', 'Discard Unsaved Changes'),
        confirmText: tr('放弃更改', 'Discard'),
      }))
    ) {
      return;
    }
    if (previewTimer.current) {
      window.clearTimeout(previewTimer.current);
      previewTimer.current = null;
    }
    previewSeq.current++;
    setDrawerOpen(false);
    setCreating(false);
    setEditing(null);
    setFormErr('');
  };

  const handleSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (saving || !previewValid) return;
    setFormErr('');
    setSaving(true);
    try {
      const expr = (PLAN_PRESETS[form.schedule_type] || form.cron_expr).trim();
      const timeoutSec = Number(form.timeout_seconds);
      if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > 86400) {
        throw new Error(tr('超时时间需在 1 ~ 86400 秒之间', 'Timeout must be between 1 and 86400 seconds'));
      }
      if (creating) {
        const payload: any = { type: form.payload_type };
        if (form.payload_type === 'safekeep_backup') {
          payload.target_id = form.target_id;
          if (form.cluster_id) payload.cluster_id = form.cluster_id;
          else payload.selection = form.backup_selection;
        } else if (form.payload_type === 'static_jwks_sync') {
          payload.integration_id = form.integration_id;
        } else {
          payload.cluster_id = form.cluster_id;
        }
        await createCronJob({
          name: form.name.trim(),
          schedule_type: form.schedule_type,
          cron_expr: expr,
          timezone: form.timezone.trim(),
          timeout_seconds: timeoutSec,
          overlap_policy: form.overlap_policy,
          misfire_policy: form.misfire_policy,
          enabled: form.enabled,
          payload,
        });
        toast.success(tr('自定义定时任务已创建', 'Custom cron job created'));
      } else if (editing) {
        const body: CronJobInput = {
          schedule_type: form.schedule_type,
          cron_expr: expr,
          timezone: form.timezone.trim(),
          timeout_seconds: timeoutSec,
          overlap_policy: form.overlap_policy,
          misfire_policy: form.misfire_policy,
          enabled: form.enabled,
        };
        if (!editing.is_builtin) body.name = form.name.trim();
        if (editing.payload?.type === 'safekeep_backup' && !form.cluster_id) {
          body.payload = { ...editing.payload, selection: form.backup_selection };
        }
        if (RETENTION_JOBS.has(editing.job_key)) {
          body.config = form.retention.trim() ? { retention: form.retention.trim() } : {};
        }
        if (ABNORMAL_INTERVAL_JOBS.has(editing.job_key) || HEALTH_REMINDER_JOBS.has(editing.job_key)) {
          const abnErr = ABNORMAL_INTERVAL_JOBS.has(editing.job_key)
            ? validateAbnormalIntervalDraft(form.abnormal_interval, form.schedule_type, expr, tr)
            : '';
          if (abnErr) throw new Error(abnErr);
          const cfg: Record<string, any> = {};
          if (HEALTH_REMINDER_JOBS.has(editing.job_key) && form.reminder_interval && form.reminder_interval !== 'none') {
            cfg.reminder_interval = form.reminder_interval;
          }
          if (ABNORMAL_INTERVAL_JOBS.has(editing.job_key) && form.abnormal_interval.trim()) {
            cfg.abnormal_interval = form.abnormal_interval.trim();
          }
          if (editing.job_key === 'job_health_check') {
            const ignoreNamespaces = parseIgnoreList(form.ignore_namespaces);
            const ignoreJobPrefixes = parseIgnoreList(form.ignore_job_prefixes);
            if (ignoreNamespaces.length > 0) cfg.ignore_namespaces = ignoreNamespaces;
            if (ignoreJobPrefixes.length > 0) cfg.ignore_job_prefixes = ignoreJobPrefixes;
          }
          body.config = cfg;
        }
        await updateCronJob(editing.id, body);
        toast.success(tr('定时任务配置已保存', 'Cron job settings saved'));
      }
      setDrawerOpen(false);
      setCreating(false);
      setEditing(null);
      await load();
    } catch (ex: any) {
      setFormErr(ex?.message || tr('保存失败', 'Failed to save'));
    } finally {
      setSaving(false);
    }
  };

  const toggleJob = async (j: any, nextEnabled: boolean) => {
    if (togglingId) return;
    setTogglingId(j.id);
    try {
      await updateCronJob(j.id, { enabled: nextEnabled });
      toast.success(
        isEn
          ? `${j.name} ${nextEnabled ? 'enabled' : 'disabled'}`
          : `${j.name} 已${nextEnabled ? '启用' : '停用'}`,
      );
      await load();
    } catch (ex: any) {
      toast.error(ex?.message || tr('切换开关失败', 'Failed to toggle cron job'));
    } finally {
      setTogglingId(null);
    }
  };

  const loadRuns = useCallback(async (job: any, page = 1, failedOnly = false) => {
    const seq = ++runsSeq.current;
    setRunsError('');
    setRunsLoading(true);
    try {
      const res = await listCronRuns(job.id, { page, page_size: runsPageSize, failed_only: failedOnly });
      if (runsSeq.current !== seq) return;
      setRuns(res.items || res.runs || []);
      setRunsTotal(Number(res.total ?? (res.items || res.runs || []).length));
      setRunsPage(Number(res.page ?? page));
    } catch (ex: any) {
      if (runsSeq.current !== seq) return;
      setRunsError(ex?.message || tr('加载执行记录失败', 'Failed to load run history'));
    } finally {
      if (runsSeq.current === seq) setRunsLoading(false);
    }
  }, [tr]);

  const openRuns = (job: any) => {
    setRunsJob(job);
    setRuns([]);
    setRunsPage(1);
    setRunsTotal(0);
    setRunsFailedOnly(false);
    void loadRuns(job, 1, false);
  };

  const closeRuns = () => {
    runsSeq.current++;
    setRunsJob(null);
    setRuns([]);
  };

  const triggerJob = async (j: any) => {
    if (runningId) return;
    setRunningId(j.id);
    toast.info(tr(`正在执行 ${j.name}...`, `Running ${j.name}...`));
    try {
      const res = await runCronJob(j.id);
      const runId = res?.run?.id;
      if (!runId) {
        toast.info(tr(`${j.name} 已进入执行队列`, `${j.name} queued`));
        await load();
        if (runsJob?.id === j.id) {
          await loadRuns(j, runsPage, runsFailedOnly);
        }
        return;
      }
      let finalRun: any = null;
      for (let i = 0; i < 30; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        try {
          const runsRes = await listCronRuns(j.id, { page: 1, page_size: 20 });
          const found = (runsRes?.items || runsRes?.runs || []).find((r) => r.id === runId);
          if (found && found.status !== 'running') {
            finalRun = found;
            break;
          }
        } catch {
          // ignore transient poll error
        }
      }
      await load();
      if (runsJob?.id === j.id) {
        await loadRuns(j, runsPage, runsFailedOnly);
      }
      if (!finalRun) {
        toast.info(tr(`${j.name} 仍在后台执行，请稍后刷新查看结果`, `${j.name} is still running in background; refresh shortly`));
      } else if (finalRun.status === 'success') {
        toast.success(tr(`${j.name} 执行成功`, `${j.name} succeeded`), finalRun.summary ? { details: [finalRun.summary] } : undefined);
      } else if (finalRun.status === 'skipped') {
        toast.info(tr(`${j.name} 已跳过`, `${j.name} skipped`), finalRun.summary ? { details: [finalRun.summary] } : undefined);
      } else {
        toast.error(tr(`${j.name} 执行失败`, `${j.name} failed`), finalRun.summary ? { details: [finalRun.summary] } : undefined);
      }
    } catch (ex: any) {
      toast.error(ex?.message || tr('触发失败', 'Failed to trigger cron job'));
    } finally {
      setRunningId(null);
    }
  };

  const deleteCustomJob = async (j: any) => {
    if (
      !(await askConfirm(tr(`确定要删除自定义定时任务「${j.name}」吗？`, `Delete custom cron job "${j.name}"?`), {
        title: tr('删除定时任务', 'Delete Cron Job'),
        confirmText: tr('确认删除', 'Delete'),
        danger: true,
      }))
    ) {
      return;
    }
    try {
      await deleteCronJob(j.id);
      toast.success(tr(`已删除定时任务 ${j.name}`, `Deleted cron job ${j.name}`));
      await load();
    } catch (ex: any) {
      toast.error(ex?.message || tr('删除失败', 'Failed to delete cron job'));
    }
  };

  const openDrConfig = () => {
    setBkPass('');
    setBkPassTouched(false);
    setDrTargets(backupCfg?.targets || []);
    setBkSelection(backupCfg?.selection?.items?.length ? backupCfg.selection : defaultBundleSelection());
    const firstSK = (backupCfg?.targets || []).find((t: any) => t.type === 'safekeep');
    setSkForm(firstSK ? { ...defaultSafeKeepTarget, ...firstSK, safekeep_api_key: '' } : { ...defaultSafeKeepTarget });
    setSkTest(null);
    setShowDrModal(true);
  };

  const buildBackupTargetPayload = (t: any): BackupTargetInput => {
    const out: BackupTargetInput = {
      id: t.id,
      name: t.name,
      type: 'safekeep',
      enabled: true,
      retention_count: Number(t.retention_count || 14),
      snapshot_retention_count: Number(t.snapshot_retention_count || 7),
      safekeep_url: t.safekeep_url || '',
      safekeep_targets: t.safekeep_targets || '',
      safekeep_subpath: t.safekeep_subpath || '',
      safekeep_mode: t.safekeep_mode || 'sync',
      safekeep_insecure_tls: Boolean(t.safekeep_insecure_tls),
    };
    if (t.safekeep_api_key) out.safekeep_api_key = t.safekeep_api_key;
    return out;
  };

  const applySafeKeepFormToList = () => {
    if (!skForm.safekeep_url?.trim()) return drTargets.filter((t) => t.type === 'safekeep');
    const item = {
      ...skForm,
      id: skForm.id || 'tgt_' + Math.random().toString(36).slice(2, 10),
      name: skForm.name?.trim() || 'SafeKeep-DR',
      type: 'safekeep',
      enabled: true,
    };
    const skOnly = drTargets.filter((t) => t.type === 'safekeep');
    const idx = skOnly.findIndex((x) => x.id === item.id);
    if (idx >= 0) {
      const next = [...skOnly];
      next[idx] = item;
      return next;
    }
    return [...skOnly, item];
  };

  const testSafeKeepTarget = async () => {
    setErr('');
    setSkTest(null);
    try {
      const res = await testBackupTarget(buildBackupTargetPayload({ ...skForm, type: 'safekeep' }));
      setSkTest(res.result);
    } catch (ex: any) {
      toast.error(ex?.message || tr('SafeKeep 测试失败', 'SafeKeep connection test failed'));
    }
  };

  const saveDrConfig = () => {
    if (bkPassTouched && bkPass && bkPass.length < 6) {
      toast.error(tr('灾备加密口令至少 6 位（或留空不加密）', 'DR encryption passphrase must be at least 6 characters (or leave blank for unencrypted)'));
      return;
    }
    const updatedTargets = applySafeKeepFormToList();
    setDrTargets(updatedTargets);
    setPwAction({
      title: tr('保存 SafeKeep 与灾备定时配置', 'Save SafeKeep & DR Schedule Settings'),
      run: async (pw) => {
        const payload: BackupConfigInput = {
          current_password: pw,
          enabled: updatedTargets.length > 0,
          include_history: backupCfg?.include_history || [],
          selection: { items: bkSelection.items },
          targets: updatedTargets.map(buildBackupTargetPayload),
        };
        if (bkPassTouched) payload.passphrase = bkPass;
        await putBackupConfig(payload);
        setBkPass('');
        setBkPassTouched(false);
        setShowDrModal(false);
        toast.success(tr('SafeKeep 与灾备定时配置已保存', 'SafeKeep & DR schedule settings saved'));
        await load();
      },
    });
  };

  const isCleanupEditing = RETENTION_JOBS.has(editing?.job_key);
  const isHealthReminderEditing = HEALTH_REMINDER_JOBS.has(editing?.job_key);
  const isAbnormalIntervalEditing = ABNORMAL_INTERVAL_JOBS.has(editing?.job_key);
  const isJobHealthEditing = editing?.job_key === 'job_health_check';
  const isBackupEditing = editing?.job_key === 'control_plane_backup';
  const needsBackupSelection = form.payload_type === 'safekeep_backup' && !form.cluster_id;
  const totalPages = Math.max(1, Math.ceil(runsTotal / runsPageSize));

  return {
    loading,
    setLoading,
    jobs,
    setJobs,
    clusters,
    setClusters,
    integrations,
    setIntegrations,
    backupCfg,
    setBackupCfg,
    err,
    setErr,
    togglingId,
    setTogglingId,
    runningId,
    setRunningId,
    drawerOpen,
    setDrawerOpen,
    creating,
    setCreating,
    editing,
    setEditing,
    saving,
    setSaving,
    formErr,
    setFormErr,
    initialSnap,
    setInitialSnap,
    form,
    setForm,
    previewRuns,
    setPreviewRuns,
    previewTimezone,
    setPreviewTimezone,
    previewValid,
    setPreviewValid,
    previewStatus,
    setPreviewStatus,
    previewError,
    setPreviewError,
    previewLoading,
    setPreviewLoading,
    runsJob,
    setRunsJob,
    runs,
    setRuns,
    runsPage,
    setRunsPage,
    runsTotal,
    setRunsTotal,
    runsFailedOnly,
    setRunsFailedOnly,
    runsLoading,
    setRunsLoading,
    runsError,
    setRunsError,
    showDrModal,
    setShowDrModal,
    bkPass,
    setBkPass,
    bkPassTouched,
    setBkPassTouched,
    bkSelection,
    setBkSelection,
    drTargets,
    setDrTargets,
    skForm,
    setSkForm,
    skTest,
    setSkTest,
    pwAction,
    setPwAction,
    toast,
    askConfirm,
    previewSeq,
    previewTimer,
    runsSeq,
    runsPageSize,
    load,
    safekeepTargets,
    safeKeepSyncTip,
    safeKeepAsyncTip,
    safeKeepModeTip,
    requestPreview,
    updateDraft,
    openCreateDrawer,
    openEditDrawer,
    isDirty,
    closeDrawer,
    handleSave,
    toggleJob,
    loadRuns,
    openRuns,
    closeRuns,
    triggerJob,
    deleteCustomJob,
    openDrConfig,
    buildBackupTargetPayload,
    applySafeKeepFormToList,
    testSafeKeepTarget,
    saveDrConfig,
    isCleanupEditing,
    isHealthReminderEditing,
    isAbnormalIntervalEditing,
    isJobHealthEditing,
    isBackupEditing,
    needsBackupSelection,
    totalPages,
    isAdmin,
    locale,
    isEn,
    tr,
    openTask,
  };
}

export type CronPageState = ReturnType<typeof useCronPage>;
