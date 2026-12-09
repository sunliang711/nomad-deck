import { RotateCcw } from 'lucide-react';
import { fmtTime } from '../../lib/api';
import { revertJob } from '../../api/jobs.ts';
import { Button } from '../../components/UI';
import type { JobComposerState } from './useJobComposer';

/** Stored revisions of the job being edited. */
export function ComposerRevisions({ c }: { c: JobComposerState }) {
  const { setErr, revisions, selectedJobId, toast, clusterId, effectiveBuilderNamespace, isAdmin, locale, tr } = c;
  return (
    <>
                {revisions.length > 0 && selectedJobId && (
                  <details className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                    <summary className="cursor-pointer font-semibold text-slate-700 dark:text-slate-200">
                      {tr(`历史修订记录：${selectedJobId}（${revisions.length} 条）`, `Revision History: ${selectedJobId} (${revisions.length})`)}
                    </summary>
                    <div className="mt-2.5 space-y-1.5">
                      {revisions.slice(0, 8).map((rv) => (
                        <div
                          key={rv.id}
                          className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900"
                        >
                          <span>
                            v{rv.revision_no} · {rv.source} · {rv.submit_status} · {fmtTime(rv.created_at, locale)}
                          </span>
                          {isAdmin && rv.remote_job_version != null && (
                            <Button
                              size="sm"
                              onClick={() =>
                                void revertJob(clusterId, effectiveBuilderNamespace, selectedJobId, rv.remote_job_version)
                                  .then(() => toast.success(tr('已回滚 Job 版本', 'Job version reverted')))
                                  .catch((ex) => setErr(ex.message))
                              }
                            >
                              <RotateCcw className="h-3 w-3" /> {tr('回滚', 'Revert')}
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  </details>
                )}
    </>
  );
}
