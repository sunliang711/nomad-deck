import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, ChevronDown, Loader2, RefreshCw, RotateCcw } from 'lucide-react';
import { api, apiDelete, apiGet, apiPost, fmtTime } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useOpsDrawer } from '../lib/opsDrawer';
import {
  formatCountdown,
  formatDuration,
  upgradeStage,
  VersionCheckTimeoutError,
  waitForVersion,
  type UpgradeStage,
} from '../lib/selfUpdate';
import { useTaskProgress } from '../lib/useTaskProgress';
import { useConfirm } from '../components/ConfirmDialog';
import { ScheduleModal } from '../components/ScheduleModal';
import { useToast } from '../components/Toast';
import { UpgradeProgress } from '../components/UpgradeProgress';
import { Badge, Button, Card, ErrorAlert, Modal, PageHeader, StatusBadge } from '../components/UI';

type UpdatePhase =
  | 'idle'
  | 'submitting'
  | 'unknown'
  | 'updating'
  | 'restarting'
  | 'verifying'
  | 'complete'
  | 'failed'
  | 'timeout';

const hasTime = (value?: string | null) => Boolean(value && !value.startsWith('0001'));

export function VersionPage() {
  const { isAdmin } = useAuth();
  const { locale, isEn, tr } = useI18n();
  const { openTask, openTaskList } = useOpsDrawer();
  const toast = useToast();
  const askConfirm = useConfirm();

  const [info, setInfo] = useState<any>(null);
  const [proxyEnabled, setProxyEnabled] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [rollbackBusy, setRollbackBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // 预约升级状态
  const [schedule, setSchedule] = useState<any>(null);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleError, setScheduleError] = useState('');
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [scheduleUnreachable, setScheduleUnreachable] = useState(false);
  const [scheduleDetailsOpen, setScheduleDetailsOpen] = useState(false);

  // 立即更新 / 回退模态窗状态
  const [updatePhase, setUpdatePhase] = useState<UpdatePhase>('idle');
  const [updateError, setUpdateError] = useState('');
  const [updateTarget, setUpdateTarget] = useState('');
  const [updateTaskId, setUpdateTaskId] = useState('');
  const [lastStage, setLastStage] = useState<UpgradeStage>('resolve');

  const submitCtrlRef = useRef<AbortController | null>(null);
  const probeCtrlRef = useRef<AbortController | null>(null);
  const reloadTimerRef = useRef<number | undefined>(undefined);
  const scheduleReloadTimerRef = useRef<number | undefined>(undefined);
  const prevScheduleActiveRef = useRef(false);
  const scheduleStatusRef = useRef('');
  scheduleStatusRef.current = schedule?.status || '';

  const scheduleActive = schedule?.status === 'waiting' || schedule?.status === 'upgrading';
  const scheduleFinished = Boolean(schedule && !scheduleActive && schedule.status !== 'idle');

  const clearUpgradeSchedule = useCallback(async () => {
    try {
      const r = await apiDelete('/api/v1/system/self-update/schedule');
      if (r?.schedule) setSchedule(r.schedule);
    } catch {
      // 清除已结束预约失败时不阻断后续检查操作。
    }
  }, []);

  const checkUpdate = useCallback(
    async (clearFinished = false) => {
      setChecking(true);
      setCheckError('');
      if (clearFinished && isAdmin) {
        await clearUpgradeSchedule();
      }
      try {
        const res = await apiGet('/api/v1/system/version?refresh=true');
        setInfo(res.system);
        setCheckedAt(new Date());
      } catch (ex: any) {
        setCheckedAt(new Date());
        setCheckError(ex?.message || tr('检查新版本失败', 'Failed to check for updates'));
      } finally {
        setChecking(false);
      }
    },
    [clearUpgradeSchedule, isAdmin, tr],
  );

  const loadSchedule = useCallback(async () => {
    try {
      const res = await apiGet('/api/v1/system/self-update/schedule');
      setScheduleUnreachable(false);
      const next = res.schedule;
      const wasActive = prevScheduleActiveRef.current;
      prevScheduleActiveRef.current = next?.status === 'waiting' || next?.status === 'upgrading';
      setSchedule(next);
      if (wasActive && next?.status === 'completed' && scheduleReloadTimerRef.current === undefined) {
        scheduleReloadTimerRef.current = window.setTimeout(() => window.location.reload(), 1200);
      }
      return next;
    } catch {
      setScheduleUnreachable(scheduleStatusRef.current === 'upgrading');
      return undefined;
    }
  }, []);

  // 页面加载：读取系统信息、代理偏好和预约状态；若当前无进行中的预约，自动检查一次新版本。
  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        const [vRes, sRes, setRes] = await Promise.all([
          apiGet('/api/v1/system/version'),
          apiGet('/api/v1/system/self-update/schedule'),
          apiGet('/api/v1/settings').catch(() => ({ settings: {} })),
        ]);
        if (!mounted) return;
        setInfo(vRes.system);
        if (vRes.system?.latest?.checked_at) {
          const parsed = new Date(vRes.system.latest.checked_at);
          if (!Number.isNaN(parsed.getTime())) setCheckedAt(parsed);
        }
        const sc = sRes.schedule;
        setSchedule(sc);
        const activeNow = sc?.status === 'waiting' || sc?.status === 'upgrading';
        prevScheduleActiveRef.current = activeNow;
        setProxyEnabled(Boolean(setRes?.settings?.['proxy.use_for_self_update']));
        if (!activeNow) {
          void checkUpdate();
        }
      } catch (ex: any) {
        if (mounted) setCheckError(ex?.message || tr('获取版本信息失败', 'Failed to fetch version info'));
      }
    })();

    return () => {
      mounted = false;
    };
    // 仅在挂载时初始化加载一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 预约等待/升级期间每秒推进倒计时，每 5 秒同步后台预约状态。
  useEffect(() => {
    if (!scheduleActive) return;
    const tick = window.setInterval(() => setNowMs(Date.now()), 1000);
    const poll = window.setInterval(() => {
      void loadSchedule();
    }, 5000);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(poll);
    };
  }, [loadSchedule, scheduleActive]);

  useEffect(
    () => () => {
      submitCtrlRef.current?.abort();
      submitCtrlRef.current = null;
      probeCtrlRef.current?.abort();
      probeCtrlRef.current = null;
      if (reloadTimerRef.current !== undefined) window.clearTimeout(reloadTimerRef.current);
      if (scheduleReloadTimerRef.current !== undefined) window.clearTimeout(scheduleReloadTimerRef.current);
    },
    [],
  );

  const stopUpdateMonitor = useCallback(() => {
    probeCtrlRef.current?.abort();
    probeCtrlRef.current = null;
  }, []);

  const startUpdateMonitor = useCallback(
    (targetVersion: string) => {
      stopUpdateMonitor();
      const ctrl = new AbortController();
      probeCtrlRef.current = ctrl;
      void waitForVersion({
        targetVersion,
        signal: ctrl.signal,
        probe: async (signal) => {
          const resp = await fetch('/api/v1/system/version', { credentials: 'same-origin', signal });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const json = await resp.json();
          const cur = json?.system?.current_version;
          if (!cur) throw new Error('system version unavailable');
          return cur;
        },
        onReachable: () => {
          setUpdatePhase((prev) => (prev === 'restarting' ? 'verifying' : prev));
        },
        onUnavailable: () => {
          setUpdatePhase((prev) => (prev !== 'complete' ? 'restarting' : prev));
        },
      })
        .then(() => {
          if (probeCtrlRef.current !== ctrl) return;
          probeCtrlRef.current = null;
          setUpdatePhase('complete');
          reloadTimerRef.current = window.setTimeout(() => window.location.reload(), 1200);
        })
        .catch((cause) => {
          if (ctrl.signal.aborted || probeCtrlRef.current !== ctrl) return;
          probeCtrlRef.current = null;
          if (cause instanceof VersionCheckTimeoutError) {
            setUpdateError(tr(`等待 ${targetVersion} 启动超时，请检查服务状态后手动刷新页面`, `Timed out waiting for ${targetVersion} to start; verify service health and refresh manually`));
            setUpdatePhase('timeout');
          } else {
            setUpdateError(tr('检查更新结果失败，请手动刷新页面', 'Failed to verify update result; please refresh manually'));
            setUpdatePhase('failed');
          }
        });
    },
    [stopUpdateMonitor, tr],
  );

  // 立即更新模态窗的任务进度订阅
  const updateTask = useTaskProgress(updateTaskId || null, {
    onRestartStage: () => {
      if (!updateTarget) return;
      setUpdatePhase('restarting');
      startUpdateMonitor(updateTarget);
    },
    onDone: (status, errMsg) => {
      if (updatePhase === 'complete') return;
      if (status && status !== 'success' && status !== 'succeeded') {
        stopUpdateMonitor();
        setUpdateError(errMsg || tr('更新任务失败，请查看任务日志', 'Update task failed; check task logs'));
        setUpdatePhase('failed');
      } else if (updateTarget) {
        setUpdatePhase('restarting');
        startUpdateMonitor(updateTarget);
      }
    },
    onError: (stageWhenClosed) => {
      if ((stageWhenClosed === 'restart' || stageWhenClosed === 'install') && updateTarget) {
        setUpdatePhase('restarting');
        startUpdateMonitor(updateTarget);
      }
    },
  });

  // 预约升级自动进入 upgrading 时的内联进度订阅
  const scheduleTaskId = schedule?.status === 'upgrading' ? schedule.task_id || null : null;
  const scheduleTask = useTaskProgress(scheduleTaskId, {
    onDone: () => {
      void loadSchedule();
    },
  });

  const liveStage: UpgradeStage = useMemo(() => {
    switch (updatePhase) {
      case 'updating':
        return upgradeStage(updateTask.progress?.stage) ?? 'resolve';
      case 'restarting':
        return 'restart';
      case 'verifying':
        return 'confirm';
      case 'complete':
        return 'done';
      case 'timeout':
        return 'confirm';
      default:
        return 'resolve';
    }
  }, [updatePhase, updateTask.progress?.stage]);

  useEffect(() => {
    if (updatePhase !== 'failed') setLastStage(liveStage);
  }, [liveStage, updatePhase]);

  const effectiveStage = updatePhase === 'failed' ? lastStage : liveStage;
  const updateBusy = !['idle', 'failed', 'timeout'].includes(updatePhase);
  const updateModalVisible = updatePhase !== 'idle';
  const updateModalClosable = ['failed', 'timeout', 'unknown'].includes(updatePhase);
  const updateModalTitle = {
    idle: '',
    submitting: tr(`更新到 ${updateTarget}`, `Updating to ${updateTarget}`),
    unknown: tr('更新状态待确认', 'Update Status Uncertain'),
    updating: tr(`更新到 ${updateTarget}`, `Updating to ${updateTarget}`),
    restarting: tr(`更新到 ${updateTarget}`, `Updating to ${updateTarget}`),
    verifying: tr(`更新到 ${updateTarget}`, `Updating to ${updateTarget}`),
    complete: tr('更新完成', 'Update Complete'),
    failed: tr('更新失败', 'Update Failed'),
    timeout: tr('确认更新超时', 'Update Verification Timed Out'),
  }[updatePhase];

  const runImmediateUpdate = async () => {
    const latestVer = info?.latest?.version;
    if (!info?.update_available || !latestVer || updateBusy) return;
    if (scheduleActive) {
      setCheckError(tr('请先取消正在进行的预约升级', 'Please cancel the active scheduled upgrade first'));
      return;
    }
    if (!info.available) {
      setCheckError(info.unavailable_reason || tr('当前环境不支持原地自更新', 'In-place self-update is not available in this environment'));
      return;
    }
    const ok = await askConfirm(
      tr(
        `下载并校验 ${latestVer} 后将自动备份数据库、替换程序并重启控制面，页面会短暂断开，托管中的 Nomad / Vault 集群不受影响。继续？`,
        `After downloading and verifying ${latestVer}, the database will be backed up, the binary replaced, and the control plane restarted. The UI will briefly disconnect; managed Nomad / Vault clusters are unaffected. Continue?`,
      ),
      { title: tr(`更新到 ${latestVer}`, `Update to ${latestVer}`), confirmText: tr('立即更新', 'Update Now') },
    );
    if (!ok) return;

    setCheckError('');
    setUpdateError('');
    setUpdateTarget(latestVer);
    setUpdateTaskId('');
    setLastStage('resolve');
    setUpdatePhase('submitting');

    const ctrl = new AbortController();
    submitCtrlRef.current = ctrl;
    try {
      const res = await api('/api/v1/system/self-update', {
        method: 'POST',
        body: JSON.stringify({ target_version: latestVer }),
        signal: ctrl.signal,
      });
      if (submitCtrlRef.current !== ctrl) return;
      submitCtrlRef.current = null;
      const tid = res?.task?.id || '';
      setUpdateTaskId(tid);
      setUpdatePhase('updating');
    } catch (ex: any) {
      if (ctrl.signal.aborted || submitCtrlRef.current !== ctrl) return;
      submitCtrlRef.current = null;
      if (ex instanceof TypeError) {
        setUpdatePhase('unknown');
      } else {
        setUpdateError(ex?.message || tr('发起更新失败', 'Failed to start update'));
        setUpdatePhase('failed');
      }
    }
  };

  const handleCreateSchedule = async (payload: {
    target_version: string;
    wait_seconds: number;
    interval_seconds: number;
  }) => {
    setScheduleBusy(true);
    setScheduleError('');
    try {
      const res = await apiPost('/api/v1/system/self-update/schedule', payload);
      setSchedule(res.schedule);
      prevScheduleActiveRef.current = true;
      setScheduleDetailsOpen(false);
      setScheduleModalOpen(false);
    } catch (ex: any) {
      setScheduleError(ex?.message || tr('预约升级失败', 'Failed to schedule upgrade'));
    } finally {
      setScheduleBusy(false);
    }
  };

  const handleCancelSchedule = async () => {
    setScheduleBusy(true);
    try {
      const res = await apiDelete('/api/v1/system/self-update/schedule');
      setSchedule(res.schedule);
      prevScheduleActiveRef.current = false;
    } catch (ex: any) {
      setCheckError(ex?.message || tr('取消预约升级失败', 'Failed to cancel scheduled upgrade'));
    } finally {
      setScheduleBusy(false);
    }
  };

  const handleManualRollback = async () => {
    const target = info?.manual_rollback?.target_version;
    if (!target) return;
    const ok = await askConfirm(tr(`确认将控制面回退到上一版本 ${target} 吗？`, `Roll back the control plane to previous version ${target}?`), {
      title: tr('确认版本回退', 'Confirm Version Rollback'),
      confirmText: tr('确认回退', 'Rollback'),
      danger: true,
    });
    if (!ok) return;

    setRollbackBusy(true);
    try {
      const res = await apiPost('/api/v1/system/self-update/rollback');
      setUpdateError('');
      setUpdateTarget(target);
      setUpdateTaskId(res?.task?.id || '');
      setLastStage('restart');
      setUpdatePhase('restarting');
      startUpdateMonitor(target);
    } catch (ex: any) {
      toast.error(ex?.message || tr('版本回退失败', 'Version rollback failed'));
    } finally {
      setRollbackBusy(false);
    }
  };

  const closeUpdateModal = () => {
    if (!updateModalClosable) return;
    stopUpdateMonitor();
    setUpdatePhase('idle');
    setUpdateError('');
  };

  // 预约状态展示视图：短徽章与主体说明分开，避免长版本号挤占操作空间。
  const scheduleStage: UpgradeStage = scheduleUnreachable
    ? 'restart'
    : upgradeStage(scheduleTask.progress?.stage) ?? 'resolve';

  const scheduleView = useMemo(() => {
    if (!schedule) return { tone: 'blue' as const, status: '', label: '' };
    const isLatest = schedule.target_version === 'latest';
    const ver = schedule.resolved_version || schedule.target_version;
    switch (schedule.status) {
      case 'waiting':
        return {
          tone: 'blue' as const,
          status: tr('等待发布', 'Waiting'),
          label: isLatest ? tr('等待新版本发布', 'Waiting for new release') : tr(`等待 ${schedule.target_version} 发布`, `Waiting for ${schedule.target_version}`),
        };
      case 'upgrading':
        return {
          tone: 'blue' as const,
          status: tr('正在升级', 'Upgrading'),
          label: tr(`正在升级到 ${ver}`, `Upgrading to ${ver}`),
        };
      case 'completed':
        return {
          tone: 'green' as const,
          status: tr('已完成', 'Completed'),
          label: tr(`已升级到 ${ver}`, `Upgraded to ${ver}`),
        };
      case 'timed_out':
        return isLatest
          ? { tone: 'blue' as const, status: tr('等待结束', 'Wait Ended'), label: tr('等待结束，没有发布新版本', 'Timed out; no new release published') }
          : { tone: 'amber' as const, status: tr('等待结束', 'Wait Ended'), label: tr(`等待结束，${schedule.target_version} 没有发布`, `Timed out; ${schedule.target_version} not published`) };
      case 'cancelled':
        return { tone: 'neutral' as const, status: tr('已取消', 'Cancelled'), label: tr('预约已取消', 'Schedule cancelled') };
      default:
        return { tone: 'red' as const, status: tr('升级失败', 'Failed'), label: tr('预约升级失败', 'Scheduled upgrade failed') };
    }
  }, [schedule, tr]);

  const scheduleRemaining = useMemo(() => {
    return formatCountdown((Date.parse(schedule?.deadline_at) - nowMs) / 1000);
  }, [nowMs, schedule?.deadline_at]);

  const scheduleNextCheck = useMemo(() => {
    if (!schedule?.next_check_at) return '';
    const next = Date.parse(schedule.next_check_at);
    if (!Number.isFinite(next) || next <= 0) return '';
    const sec = Math.round((next - nowMs) / 1000);
    return sec > 0 ? tr(`${sec} 秒后`, `in ${sec}s`) : tr('马上', 'now');
  }, [nowMs, schedule?.next_check_at, tr]);

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('版本与升级', 'Version & Upgrade')}
        subtitle={tr('检查 NomadDeck 控制面 Release 更新、实时进度升级、预约升级或回退上一版本', 'Check NomadDeck control plane releases, upgrade with live progress, schedule upgrades, or roll back')}
      />

      <Card title={tr('系统信息', 'System Info')}>
        {info ? (
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs sm:text-sm">
            <div className="rounded-xl border border-slate-200/70 bg-slate-50/60 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/40">
              <dt className="text-[11px] text-slate-500 dark:text-slate-400">{tr('构建提交', 'Git Commit')}</dt>
              <dd className="mt-1 font-mono font-medium text-slate-800 dark:text-slate-200 truncate">{info.commit || 'dev'}</dd>
            </div>
            <div className="rounded-xl border border-slate-200/70 bg-slate-50/60 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/40">
              <dt className="text-[11px] text-slate-500 dark:text-slate-400">{tr('构建时间', 'Build Date')}</dt>
              <dd className="mt-1 font-mono font-medium text-slate-800 dark:text-slate-200 truncate">{info.build_date || '-'}</dd>
            </div>
            <div className="rounded-xl border border-slate-200/70 bg-slate-50/60 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/40">
              <dt className="text-[11px] text-slate-500 dark:text-slate-400">{tr('运行环境', 'Runtime')}</dt>
              <dd className="mt-1 font-mono font-medium text-slate-800 dark:text-slate-200 truncate">
                {[info.go_version, info.platform].filter(Boolean).join(' · ') || '-'}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-200/70 bg-slate-50/60 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/40">
              <dt className="text-[11px] text-slate-500 dark:text-slate-400">{tr('发布通道', 'Release Channel')}</dt>
              <dd className="mt-1 flex flex-wrap items-center gap-2 text-slate-800 dark:text-slate-200">
                <span className="font-medium">{info.channel === 'prerelease' ? tr('预发布', 'Prerelease') : tr('正式版 (stable)', 'Stable')}</span>
                <Link to="/settings" className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline">
                  {tr('调整', 'Change')}
                </Link>
              </dd>
            </div>
          </dl>
        ) : (
          <div className="flex items-center gap-2 py-4 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
            <span>{tr('正在加载系统信息…', 'Loading system info...')}</span>
          </div>
        )}
      </Card>

      <Card title={tr('版本与升级', 'Version & Upgrade')}>
        <div className="space-y-4">
          {/* 双栏版本对比框 */}
          <div className="flex flex-col md:flex-row md:items-stretch gap-3">
            <div className="flex-1 rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-3 dark:border-slate-800 dark:bg-slate-950/60">
              <span className="block text-xs text-slate-500 dark:text-slate-400">{tr('当前版本', 'Current Version')}</span>
              <div className="my-1 flex flex-wrap items-center gap-2 min-h-[30px]">
                <strong className="text-lg font-mono font-semibold text-slate-900 dark:text-slate-100">
                  {info?.current_version ?? '…'}
                </strong>
                {info?.dev_mode ? (
                  <Badge tone="amber">{tr('开发模式', 'Dev Mode')}</Badge>
                ) : info && !info.available ? (
                  <Badge tone="amber">{tr('不可自更新', 'Self-Update Unavailable')}</Badge>
                ) : info?.available ? (
                  <Badge tone="green">{tr('支持自更新', 'Self-Update Ready')}</Badge>
                ) : null}
              </div>
            </div>

            <div className="hidden md:flex items-center text-lg text-slate-400 dark:text-slate-500 select-none" aria-hidden="true">
              →
            </div>

            <div className="flex-1 rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-3 dark:border-slate-800 dark:bg-slate-950/60">
              <span className="block text-xs text-slate-500 dark:text-slate-400">{tr('最新版本', 'Latest Version')}</span>
              <div className="my-1 flex flex-wrap items-center gap-2 min-h-[30px]">
                {checking ? (
                  <span className="inline-flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
                    <span>{tr('正在检查…', 'Checking...')}</span>
                  </span>
                ) : checkError && !info?.latest ? (
                  <span className="text-sm font-medium text-rose-600 dark:text-rose-400">{tr('检查失败', 'Check Failed')}</span>
                ) : info?.latest ? (
                  <>
                    <strong className="text-lg font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {info.latest.version}
                    </strong>
                    {info.update_available ? <Badge tone="green">{tr('有新版本', 'Update Available')}</Badge> : <Badge tone="neutral">{tr('已是最新', 'Up to Date')}</Badge>}
                  </>
                ) : (
                  <span className="text-sm text-slate-400 dark:text-slate-500">{tr('未检查', 'Not Checked')}</span>
                )}
              </div>
              {checkedAt && !checking && (
                <span className="block text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {tr('检查于 ', 'Checked at ')}{checkedAt.toLocaleTimeString(isEn ? 'en-US' : 'zh-CN', { hour12: false })}
                </span>
              )}
            </div>
          </div>

          {/* 操作按钮栏 + 代理开关 */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {isAdmin && info?.update_available && info?.latest?.version && (
                <Button
                  variant="primary"
                  loading={updateBusy}
                  disabled={updateBusy || !info?.available || scheduleActive}
                  onClick={() => void runImmediateUpdate()}
                >
                  {tr(`立即更新到 ${info.latest.version}`, `Update to ${info.latest.version}`)}
                </Button>
              )}
              <Button
                loading={checking}
                disabled={updateBusy || scheduleActive}
                onClick={() => void checkUpdate(scheduleFinished)}
              >
                {!checking && <RefreshCw className="h-3.5 w-3.5" />}
                <span>{tr('重新检查', 'Check Again')}</span>
              </Button>
              {isAdmin && (
                <Button
                  disabled={updateBusy || !info?.available || scheduleActive}
                  onClick={() => {
                    setScheduleError('');
                    setScheduleModalOpen(true);
                  }}
                >
                  {tr('预约升级', 'Schedule Upgrade')}
                </Button>
              )}
            </div>

            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>{tr('GitHub 访问：', 'GitHub access: ')}{proxyEnabled ? tr('通过系统代理', 'Via System Proxy') : tr('直连', 'Direct')}</span>
              <Link to="/settings?tab=proxy" className="text-indigo-600 dark:text-indigo-400 hover:underline">
                {tr('前往下载代理设置', 'Proxy Settings')}
              </Link>
            </div>
          </div>

          <ErrorAlert message={checkError} onClose={() => setCheckError('')} />

          {info && !info.available && info.unavailable_reason && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/90 px-3.5 py-2.5 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              {info.unavailable_reason}{tr('，「立即更新」和「预约升级」仅在正式部署环境中可用。', '. Immediate and scheduled upgrades are only available in deployed environments.')}
            </div>
          )}

          {/* 更新说明（发现新版本时默认展开） */}
          {info?.update_available && info?.latest?.notes && (
            <details
              open
              className="rounded-xl border border-slate-200/80 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/60"
            >
              <summary className="cursor-pointer px-4 py-2.5 text-xs font-semibold text-slate-800 dark:text-slate-200 select-none">
                {info.latest.version} {tr('更新说明', 'Release Notes')}
              </summary>
              <pre className="border-t border-slate-200/70 dark:border-slate-800 px-4 py-3 text-xs leading-relaxed whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300 max-h-60 overflow-auto">
                {info.latest.notes}
              </pre>
            </details>
          )}

          {/* 预约升级紧凑状态卡：等待时突出时间，升级开始后展示实际任务进度。 */}
          {schedule && schedule.status !== 'idle' && (
            <section
              aria-labelledby="scheduled-upgrade-title"
              className="min-w-0 rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900/70"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-t-xl border-b border-slate-200/70 bg-slate-50/70 px-4 py-2.5 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="flex flex-wrap items-center gap-2">
                  <CalendarClock aria-hidden="true" className="h-4 w-4 shrink-0 text-indigo-500 dark:text-indigo-400" />
                  <strong id="scheduled-upgrade-title" className="text-xs text-slate-800 dark:text-slate-200">{tr('预约升级', 'Scheduled Upgrade')}</strong>
                  <Badge tone={scheduleView.tone}>{scheduleView.status}</Badge>
                </div>
                <span className="ml-auto min-w-0 break-all text-xs text-slate-500 dark:text-slate-400">
                  {tr('当前 ', 'Current ')}<span className="font-mono">{info?.current_version ?? '—'}</span>
                </span>
              </div>

              <div className="space-y-4 px-4 py-4">
                <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                  <div className="min-w-0">
                    <h3 className="break-words text-sm font-semibold text-slate-900 dark:text-slate-100">{scheduleView.label}</h3>
                    {schedule.status === 'waiting' && (
                      <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                        {tr('发现目标版本后，自动下载、校验并升级。', 'Once the target release is found, it will be downloaded, verified, and installed automatically.')}
                      </p>
                    )}
                  </div>
                  {schedule.status === 'waiting' && (
                    <div className="shrink-0 sm:text-right">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('等待窗口剩余', 'Time left to find release')}</div>
                      <div className="mt-1 font-mono text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 tabular-nums">{scheduleRemaining}</div>
                    </div>
                  )}
                </div>

                {schedule.status === 'waiting' ? (
                  <dl className="grid grid-cols-1 gap-x-5 gap-y-3 text-xs sm:grid-cols-3">
                    <div className="min-w-0">
                      <dt className="text-[11px] text-slate-500 dark:text-slate-400">{tr('升级目标', 'Upgrade Target')}</dt>
                      <dd className="mt-1 break-words font-medium text-slate-800 dark:text-slate-200">{schedule.target_version === 'latest' ? tr('最新正式版', 'Latest Release') : schedule.target_version}</dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11px] text-slate-500 dark:text-slate-400">{tr('下次检查', 'Next Check')}</dt>
                      <dd className="mt-1 text-slate-800 dark:text-slate-200 tabular-nums">
                        <span className="font-medium">{scheduleNextCheck || '—'}</span>
                        <span className="text-slate-500 dark:text-slate-400"> · {tr(`每 ${formatDuration(schedule.interval_seconds, locale)}`, `Every ${formatDuration(schedule.interval_seconds, locale)}`)}</span>
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11px] text-slate-500 dark:text-slate-400">{tr('等待截止', 'Wait Deadline')}</dt>
                      <dd className="mt-1 font-medium text-slate-800 dark:text-slate-200 tabular-nums">{fmtTime(schedule.deadline_at, locale)}</dd>
                    </div>
                  </dl>
                ) : schedule.status === 'upgrading' ? (
                  <>
                    <UpgradeProgress
                      stage={scheduleStage}
                      progress={scheduleTask.progress}
                      speed={scheduleTask.speed}
                      target={schedule.resolved_version || schedule.target_version}
                    />
                    {scheduleUnreachable && (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {tr('控制面正在重启，恢复后页面自动刷新。', 'Control plane is restarting; page will refresh automatically once back.')}
                      </p>
                    )}
                  </>
                ) : (
                  <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    <span className="min-w-0 break-words">{tr('目标：', 'Target: ')}{schedule.target_version === 'latest' ? tr('最新正式版', 'Latest Release') : schedule.target_version}</span>
                    {hasTime(schedule.finished_at) && <span>{tr('结束于 ', 'Finished at ')}{fmtTime(schedule.finished_at, locale)}</span>}
                  </div>
                )}

                {schedule.message && (
                  <p
                    className={`break-words text-xs ${
                      schedule.status === 'failed' || schedule.status === 'waiting'
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {schedule.message}
                  </p>
                )}
              </div>

              <div id="scheduled-upgrade-details" hidden={!scheduleDetailsOpen} className="border-t border-slate-200/70 px-4 py-3 dark:border-slate-800">
                <dl className="grid grid-cols-1 gap-x-5 gap-y-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
                  {[
                    [tr('预约时间', 'Scheduled At'), fmtTime(schedule.created_at, locale)],
                    [tr('检查间隔', 'Check Interval'), formatDuration(schedule.interval_seconds, locale)],
                    [tr('等待截止', 'Wait Deadline'), fmtTime(schedule.deadline_at, locale)],
                    [tr('上次检查', 'Last Checked'), hasTime(schedule.last_checked_at) ? fmtTime(schedule.last_checked_at, locale) : tr('尚未检查', 'Not checked yet')],
                    [tr('已发现版本', 'Resolved Version'), schedule.resolved_version || '—'],
                  ].map(([label, value]) => (
                    <div key={label} className="min-w-0">
                      <dt className="text-slate-500 dark:text-slate-400">{label}</dt>
                      <dd className="mt-1 break-words text-slate-700 dark:text-slate-300 tabular-nums">{value}</dd>
                    </div>
                  ))}
                </dl>
                {schedule.status === 'waiting' && schedule.resolved_version && schedule.target_version === 'latest' && (
                  <p className="mt-3 break-words text-xs text-slate-500 dark:text-slate-400">
                    {tr(`目前最新为 ${schedule.resolved_version}，不比当前版本新，继续等待。`, `Current latest is ${schedule.resolved_version} (not newer than current); continuing to wait.`)}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-b-xl border-t border-slate-200/70 bg-slate-50/50 px-4 py-2.5 dark:border-slate-800 dark:bg-slate-950/30">
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {scheduleActive ? tr('后台执行，关闭页面后继续', 'Runs in the background, even after closing this page') : tr('预约已结束，可查看详情', 'Schedule ended; details are available')}
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    aria-expanded={scheduleDetailsOpen}
                    aria-controls="scheduled-upgrade-details"
                    onClick={() => setScheduleDetailsOpen((open) => !open)}
                    className="inline-flex items-center gap-1 rounded text-xs font-medium text-slate-600 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-slate-300 dark:hover:text-white"
                  >
                    {tr('预约详情', 'Schedule Details')}
                    <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 transition-transform ${scheduleDetailsOpen ? 'rotate-180' : ''}`} />
                  </button>
                  {schedule.task_id && (
                    <button
                      type="button"
                      onClick={() => openTask(schedule.task_id, tr('预约自更新任务', 'Scheduled Self-Update Task'))}
                      className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                      {tr('查看任务', 'View Task')}
                    </button>
                  )}
                  {isAdmin && schedule.status === 'waiting' && (
                    <Button size="sm" loading={scheduleBusy} onClick={() => void handleCancelSchedule()}>
                      {tr('取消预约', 'Cancel Schedule')}
                    </Button>
                  )}
                  {isAdmin && scheduleFinished && (
                    <button
                      type="button"
                      disabled={scheduleBusy}
                      onClick={() => void clearUpgradeSchedule()}
                      className="text-xs text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                    >
                      {tr('清除', 'Clear')}
                    </button>
                  )}
                </div>
              </div>
            </section>
          )}

          <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            {tr('更新只替换控制面服务本身，托管中的 Nomad / Vault 集群不受影响。版本检查与下载是否使用系统代理，可在「', 'Updating only replaces the control plane binary; managed Nomad / Vault clusters are unaffected. Proxy usage can be toggled in "')}
            <Link to="/settings?tab=proxy" className="text-indigo-600 dark:text-indigo-400 hover:underline">
              {tr('系统设置 → 下载代理', 'Settings → Download Proxy')}
            </Link>
            {tr('」中按需开启；替换前会校验 Ed25519 签名与 SHA-256、试运行新程序并在线备份数据库，保留上一版本。', '". Ed25519 signatures, SHA-256 checksums, binary dry-run, and online DB backup are performed prior to swap, keeping the previous version.')}
          </p>
        </div>
      </Card>

      <Card title={tr('上次自更新与手动回退', 'Last Self-Update & Manual Rollback')}>
        <div className="space-y-3 text-xs">
          {info?.last_result ? (
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 space-y-2 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-500 dark:text-slate-400">{tr('状态：', 'Status: ')}</span>
                <StatusBadge value={info.last_result.state} />
                <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                  {info.last_result.from_version} → {info.last_result.to_version}
                </span>
                {info.last_result.finished_at && (
                  <span className="text-slate-400 dark:text-slate-500 tabular-nums">
                    {fmtTime(info.last_result.finished_at, locale)}
                  </span>
                )}
              </div>
              {info.last_result.error_message && (
                <div className="text-rose-600 dark:text-rose-400 break-words">{info.last_result.error_message}</div>
              )}
              {info.last_result.task_id && (
                <div>
                  <Button size="sm" onClick={() => openTask(info.last_result.task_id, tr('控制面自更新日志', 'Self-Update Logs'))}>
                    {tr('查看该次任务日志', 'View Task Logs')}
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="text-slate-500 dark:text-slate-400">{tr('暂无自更新记录', 'No self-update history')}</div>
          )}

          {isAdmin &&
            (info?.manual_rollback?.available ? (
              <Button variant="danger-outline" loading={rollbackBusy} onClick={() => void handleManualRollback()}>
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{tr(`回退到 ${info.manual_rollback.target_version}`, `Rollback to ${info.manual_rollback.target_version}`)}</span>
              </Button>
            ) : info?.manual_rollback?.unavailable_note ? (
              <div className="text-slate-500 dark:text-slate-400">{info.manual_rollback.unavailable_note}</div>
            ) : null)}
        </div>
      </Card>

      <ScheduleModal
        open={scheduleModalOpen}
        currentVersion={info?.current_version}
        suggestedVersion={info?.update_available ? info?.latest?.version : undefined}
        busy={scheduleBusy}
        error={scheduleError}
        onClearError={() => setScheduleError('')}
        onClose={() => !scheduleBusy && setScheduleModalOpen(false)}
        onSubmit={handleCreateSchedule}
      />

      <Modal
        open={updateModalVisible}
        title={updateModalTitle}
        size="md"
        busy={!updateModalClosable}
        dismissible={updateModalClosable}
        onClose={closeUpdateModal}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            {updateTaskId ? (
              <Button size="sm" onClick={() => openTask(updateTaskId, tr('控制面自更新日志', 'Self-Update Logs'))}>
                {tr('查看任务日志', 'View Task Logs')}
              </Button>
            ) : updatePhase === 'unknown' ? (
              <Button size="sm" onClick={openTaskList}>
                {tr('打开后台任务', 'Open Tasks')}
              </Button>
            ) : null}
            {(updatePhase === 'unknown' || updatePhase === 'failed' || updatePhase === 'timeout') && (
              <Button size="sm" onClick={() => window.location.reload()}>
                {tr('刷新页面', 'Refresh Page')}
              </Button>
            )}
            {updateModalClosable && (
              <Button size="sm" variant="primary" onClick={closeUpdateModal}>
                {tr('关闭', 'Close')}
              </Button>
            )}
          </div>
        }
      >
        <div className="space-y-4">
          {updatePhase === 'unknown' ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-200 leading-relaxed">
              {tr('没有收到提交结果，可能是网络中断或控制面正在重启。请在后台任务中确认是否已创建自更新任务，再决定是否重试。', 'No response received; the network may have dropped or the control plane is restarting. Check Background Tasks before retrying.')}
            </div>
          ) : (
            <>
              <UpgradeProgress
                stage={effectiveStage}
                failed={updatePhase === 'failed' || updatePhase === 'timeout'}
                progress={updateTask.progress}
                speed={updateTask.speed}
                target={updateTarget}
              />
              {updatePhase === 'complete' && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200">
                  {tr(`已更新到 ${updateTarget}，正在刷新页面…`, `Updated to ${updateTarget}; refreshing page...`)}
                </div>
              )}
              {updateError && (
                <div
                  className={`rounded-xl border px-3.5 py-2.5 text-xs break-words ${
                    updatePhase === 'timeout'
                      ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
                      : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-200'
                  }`}
                >
                  {updateError}
                </div>
              )}
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}
