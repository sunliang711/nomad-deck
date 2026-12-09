import { RotateCcw } from 'lucide-react';
import { fmtTime } from '../../lib/api';
import { revertJob } from '../../api/jobs.ts';
import { Badge, Button, Card, StatusBadge } from '../../components/UI';
import type { JobRuntimeState } from './useJobRuntime';

/** Evaluations and stored revisions of the job. */
export function JobHistoryCards({ r }: { r: JobRuntimeState }) {
  const { selectedJob, jobEvals, revisions, setErr, toast, askConfirm, loadJobRuntime, isAdmin, locale, tr, clusterId } = r;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card title={tr(`最近调度评估 (${jobEvals.length})`, `Recent Evaluations (${jobEvals.length})`)} bodyClassName="p-4">
        {jobEvals.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-400">{tr('暂无调度评估记录', 'No evaluations yet')}</div>
        ) : (
          <div className="space-y-2 text-xs">
            {jobEvals.slice(0, 6).map((ev) => (
              <div
                key={ev.ID}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/50 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/30"
              >
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">{ev.ID.slice(0, 8)}</span>
                  <span className="text-slate-500">{ev.TriggeredBy || '-'}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <StatusBadge value={ev.Status} />
                  {ev.BlockedEval && <Badge tone="amber">blocked</Badge>}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title={tr(`修订历史与回滚 (${revisions.length})`, `Revision History & Revert (${revisions.length})`)} bodyClassName="p-4">
        {revisions.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-400">{tr('暂无控制面修订记录', 'No revision history')}</div>
        ) : (
          <div className="space-y-2 text-xs">
            {revisions.slice(0, 6).map((rv) => (
              <div
                key={rv.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/50 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/30"
              >
                <div className="min-w-0">
                  <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">v{rv.revision_no}</span>
                  <span className="ml-2 text-slate-500">
                    {rv.source} · {rv.submit_status} · {fmtTime(rv.created_at, locale)}
                  </span>
                </div>
                {isAdmin && rv.remote_job_version != null && (
                  <Button
                    size="sm"
                    onClick={async () => {
                      if (
                        !(await askConfirm(tr(`确认将 Job「${selectedJob.id}」回滚至修订 v${rv.revision_no}吗？`, `Revert Job "${selectedJob.id}" to revision v${rv.revision_no}?`), {
                          title: tr('回滚 Job 版本', 'Revert Job Version'),
                          confirmText: tr('确认回滚', 'Revert'),
                        }))
                      ) {
                        return;
                      }
                      void revertJob(clusterId, selectedJob.namespace, selectedJob.id, rv.remote_job_version)
                        .then(() => {
                          toast.success(tr(`已回滚至 v${rv.revision_no}`, `Reverted to v${rv.revision_no}`));
                          return loadJobRuntime(true);
                        })
                        .catch((ex) => setErr(ex.message));
                    }}
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>{tr('回滚', 'Revert')}</span>
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
