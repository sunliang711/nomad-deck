import { ArrowLeft, ChevronRight, CircleStop, Pencil, Play, RefreshCw, Trash2 } from 'lucide-react';
import { dispatchJob, forcePeriodicJob } from '../../api/jobs.ts';
import { Badge, Button, StatusBadge } from '../../components/ui';
import { isJobStopped } from '../../lib/jobSelection';
import type { JobRuntimeState } from './useJobRuntime';

/** Breadcrumb, job status and lifecycle actions. */
export function JobRuntimeHeader({ r }: { r: JobRuntimeState }) {
  const { selectedJob, busyAction, setErr, toast, loadJobRuntime, handleLifecycle, isAdmin, tr, clusterId, job, onBack, onEdit } = r;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#e3e8f1] bg-white px-4 py-3 text-xs shadow-[0_2px_10px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-[#0f172a]/95">
      <nav aria-label={tr('Job 运行态路径', 'Job runtime breadcrumb')} className="flex flex-wrap items-center gap-2 min-w-0">
        <Button
          type="button"
          variant="primary"
          onClick={onBack}
        >
          <ArrowLeft className="h-4 w-4" />
          <span>{tr('返回 Jobs 列表', 'Back to Jobs')}</span>
        </Button>
        <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
        <span className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
          {selectedJob.id}
        </span>
        <Badge>{selectedJob.namespace}</Badge>
        {selectedJob.type && <Badge tone="blue">{selectedJob.type}</Badge>}
        <StatusBadge value={selectedJob.stop ? 'stopped' : selectedJob.status} />
      </nav>

      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
        {isAdmin && (
          <>
            <Button size="sm" variant="primary" onClick={() => onEdit(selectedJob)}>
              <Pencil className="h-3.5 w-3.5" />
              <span>{tr('编排编辑', 'Edit Spec')}</span>
            </Button>
            {selectedJob.periodic && (
              <Button
                size="sm"
                onClick={() =>
                  void forcePeriodicJob(clusterId, selectedJob.namespace, selectedJob.id)
                    .then(() => {
                      toast.success(tr('已立即触发 Periodic 运行', 'Forced periodic run'));
                      return loadJobRuntime(true);
                    })
                    .catch((ex) => setErr(ex.message))
                }
              >
                {tr('立即触发', 'Force Run')}
              </Button>
            )}
            {selectedJob.parameterized && (
              <Button
                size="sm"
                onClick={() =>
                  void dispatchJob(clusterId, selectedJob.namespace, selectedJob.id)
                    .then(() => {
                      toast.success(tr('已派发 Parameterized 子任务', 'Dispatched parameterized job'));
                      return loadJobRuntime(true);
                    })
                    .catch((ex) => setErr(ex.message))
                }
              >
                {tr('Dispatch 派发', 'Dispatch')}
              </Button>
            )}
            {selectedJob.stop ? (
              <Button size="sm" loading={busyAction === 'start'} onClick={() => void handleLifecycle('start')}>
                <Play className="h-3.5 w-3.5" />
                <span>{tr('启动', 'Start')}</span>
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={isJobStopped(selectedJob) || !selectedJob.status}
                title={isJobStopped(selectedJob) ? tr('Job 已停止', 'Job is already stopped') : undefined}
                loading={busyAction === 'stop'}
                onClick={() => void handleLifecycle('stop')}
              >
                <CircleStop className="h-3.5 w-3.5" />
                <span>{tr('停止', 'Stop')}</span>
              </Button>
            )}
            <Button
              size="sm"
              variant="danger-outline"
              loading={busyAction === 'purge'}
              onClick={() => void handleLifecycle('purge')}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{tr('清理', 'Purge')}</span>
            </Button>
          </>
        )}
        <Button size="sm" onClick={() => void loadJobRuntime(true)}>
          <RefreshCw className="h-3.5 w-3.5" />
          <span>{tr('刷新', 'Refresh')}</span>
        </Button>
      </div>
    </div>
  );
}
