import { Copy } from 'lucide-react';
import { copyText } from '../../lib/clipboard';
import { Button } from '../../components/ui';
import { logModes } from './useJobRuntime';
import type { JobRuntimeState } from './useJobRuntime';

/** Live task logs of the selected allocation. */
export function AllocLogsTab({ r }: { r: JobRuntimeState }) {
  const { allocLogs, autoScrollLogs, setAutoScrollLogs, logTask, logType, allocTab, toast, updateRuntimeRoute, allocLogRef, tr } = r;
  return (
    <>
                {allocTab === 'logs' && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800 dark:text-slate-100">
                        {tr(`实时日志输出（${logTask || '-'}）`, `Live Log Stream (${logTask || '-'})`)}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <div role="group" aria-label={tr('日志输出流', 'Log Stream')} className="flex items-center gap-1">
                          {logModes.map((mode) => (
                            <Button
                              key={mode}
                              size="sm"
                              variant={logType === mode ? 'primary' : 'secondary'}
                              className={logType === mode ? 'border border-transparent' : undefined}
                              aria-pressed={logType === mode}
                              onClick={() => updateRuntimeRoute({ log_type: mode })}
                            >
                              {mode}
                            </Button>
                          ))}
                        </div>
                        <label className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 cursor-pointer select-none mx-1">
                          <input
                            type="checkbox"
                            checked={autoScrollLogs}
                            onChange={(e) => setAutoScrollLogs(e.target.checked)}
                          />
                          <span>{tr('自动滚动', 'Auto-scroll')}</span>
                        </label>
                        <Button
                          size="sm"
                          disabled={!allocLogs}
                          onClick={() =>
                            void copyText(allocLogs)
                              .then(() => toast.success(tr('已复制当前日志', 'Logs copied')))
                              .catch((ex) => toast.error(ex.message))
                          }
                        >
                          <Copy className="h-3.5 w-3.5" />
                          <span>{tr('复制', 'Copy')}</span>
                        </Button>
                      </div>
                    </div>
                    <pre
                      ref={allocLogRef}
                      className="h-[clamp(440px,calc(100dvh-380px),78dvh)] overflow-auto rounded-xl bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-100 whitespace-pre-wrap"
                    >
                      {allocLogs || tr('等待日志…', 'Waiting for logs...')}
                    </pre>
                  </div>
                )}
    </>
  );
}
