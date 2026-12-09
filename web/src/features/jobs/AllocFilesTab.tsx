import { ChevronRight, FileText, Folder } from 'lucide-react';
import { apiDownload, fmtBytes } from '../../lib/api';
import { allocationFileDownloadPath } from '../../api/nomad.ts';
import { Button } from '../../components/ui';
import type { JobRuntimeState } from './useJobRuntime';

/** File browser of the selected allocation. */
export function AllocFilesTab({ r }: { r: JobRuntimeState }) {
  const { setErr, selectedAlloc, fsPath, fsFiles, fsLoading, allocTab, browseAllocDir, previewAllocFile, isAdmin, tr, clusterId } = r;
  return (
    <>
                {allocTab === 'files' && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1 min-w-0">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">{tr('文件浏览器', 'File Browser')}</span>
                        <div className="flex flex-wrap items-center gap-0.5 font-mono text-xs text-slate-500 dark:text-slate-400">
                          <span>(</span>
                          {fsPath ? (
                            <button
                              type="button"
                              disabled={fsLoading}
                              onClick={() => void browseAllocDir('')}
                              className="rounded px-1 text-indigo-600 hover:bg-indigo-50 hover:underline disabled:opacity-50 dark:text-indigo-400 dark:hover:bg-indigo-950/40"
                            >
                              /
                            </button>
                          ) : (
                            <span className="px-0.5 text-slate-700 dark:text-slate-200">/</span>
                          )}
                          {fsPath
                            .split('/')
                            .filter(Boolean)
                            .map((seg, idx, arr) => {
                              const target = arr.slice(0, idx + 1).join('/');
                              const isLast = idx === arr.length - 1;
                              return (
                                <span key={target} className="inline-flex items-center gap-0.5">
                                  {idx > 0 && <ChevronRight className="h-3 w-3 text-slate-400" />}
                                  {isLast ? (
                                    <span className="px-0.5 font-semibold text-slate-800 dark:text-slate-100">{seg}</span>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={fsLoading}
                                      onClick={() => void browseAllocDir(target)}
                                      className="rounded px-1 text-indigo-600 hover:bg-indigo-50 hover:underline disabled:opacity-50 dark:text-indigo-400 dark:hover:bg-indigo-950/40"
                                    >
                                      {seg}
                                    </button>
                                  )}
                                </span>
                              );
                            })}
                          <span>)</span>
                        </div>
                      </div>
                      {fsPath && (
                        <Button
                          size="sm"
                          disabled={fsLoading}
                          onClick={() => {
                            const parent = fsPath.split('/').slice(0, -1).join('/');
                            void browseAllocDir(parent);
                          }}
                        >
                          {tr('上级目录', 'Up')}
                        </Button>
                      )}
                    </div>
                    <div className="h-[440px] overflow-auto rounded-xl border border-slate-200 p-2.5 dark:border-slate-800">
                      {fsLoading && (fsFiles || []).length === 0 ? (
                        <div className="py-10 text-center text-slate-400">{tr('正在读取目录…', 'Reading directory...')}</div>
                      ) : (fsFiles || []).length === 0 ? (
                        <div className="py-10 text-center text-slate-400">{tr('当前目录为空', 'Directory is empty')}</div>
                      ) : (
                        <div className={fsLoading ? 'opacity-60 transition-opacity' : undefined}>
                          {(fsFiles || []).map((f: any) => {
                            const entryPath = fsPath ? `${fsPath}/${f.name}` : f.name;
                            const canReadFile = !f.is_dir && isAdmin && f.readable !== false;
                            const entryContent = (
                              <>
                                <span
                                  className={`flex min-w-0 items-center gap-2 font-mono ${
                                    !f.is_dir && !canReadFile ? 'text-slate-500 dark:text-slate-400' : ''
                                  }`}
                                >
                                  {f.is_dir ? (
                                    <Folder className="h-4 w-4 shrink-0 text-amber-500" />
                                  ) : (
                                    <FileText className="h-4 w-4 shrink-0 text-slate-400" />
                                  )}
                                  <span className="truncate">{f.is_dir ? `${f.name}/` : f.name}</span>
                                </span>
                                <span className="shrink-0 text-slate-500">{fmtBytes(f.size)}</span>
                              </>
                            );
                            return (
                              <div
                                key={f.name}
                                className="flex items-center justify-between gap-2 rounded-lg pr-2 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/60"
                              >
                                {f.is_dir || canReadFile ? (
                                  <button
                                    type="button"
                                    disabled={f.is_dir && fsLoading}
                                    onClick={() =>
                                      void (f.is_dir ? browseAllocDir(entryPath) : previewAllocFile(entryPath))
                                    }
                                    className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:text-indigo-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-wait dark:hover:text-indigo-300"
                                  >
                                    {entryContent}
                                  </button>
                                ) : (
                                  <div className="flex min-w-0 flex-1 items-center justify-between gap-2 px-2 py-1.5">
                                    {entryContent}
                                  </div>
                                )}
                                <div className="flex shrink-0 items-center gap-1.5">
                                  {f.is_dir ? (
                                    <Button
                                      size="sm"
                                      disabled={fsLoading}
                                      onClick={() => void browseAllocDir(entryPath)}
                                    >
                                      {tr('进入', 'Open')}
                                    </Button>
                                  ) : (
                                    canReadFile && (
                                      <>
                                        <Button size="sm" onClick={() => void previewAllocFile(entryPath)}>
                                          {tr('预览', 'Preview')}
                                        </Button>
                                        <Button
                                          size="sm"
                                          onClick={() => {
                                            void apiDownload(
                                              allocationFileDownloadPath(clusterId, selectedAlloc.ID, entryPath),
                                              undefined,
                                              f.name,
                                            ).catch((ex) => setErr(ex.message));
                                          }}
                                        >
                                          {tr('下载', 'Download')}
                                        </Button>
                                      </>
                                    )
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )}
    </>
  );
}
