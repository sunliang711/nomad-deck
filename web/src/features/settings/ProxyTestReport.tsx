import { CheckCircle2, X, XCircle } from 'lucide-react';
import type { SettingsPageState } from './useSettingsPage';

/** Result of the outbound proxy test. */
export function ProxyTestReport({ v }: { v: SettingsPageState }) {
  const { proxyTestReport, setProxyTestReport, tr } = v;
  return (
    <>
                    {proxyTestReport && (
                      <div
                        role="status"
                        className={`rounded-xl border p-4 text-xs space-y-2.5 ${
                          proxyTestReport.tone === 'ok'
                            ? 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-500/30 dark:bg-emerald-950/25'
                            : proxyTestReport.tone === 'partial'
                              ? 'border-amber-200 bg-amber-50/60 dark:border-amber-500/30 dark:bg-amber-950/25'
                              : 'border-rose-200 bg-rose-50/60 dark:border-rose-500/30 dark:bg-rose-950/25'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                            <span>{proxyTestReport.title}</span>
                            {proxyTestReport.exit_ip && (
                              <span className="rounded-md bg-white/80 px-2 py-0.5 font-mono text-[11px] font-normal text-slate-600 dark:bg-slate-900 dark:text-slate-300">
                                {tr('出口 IP：', 'Exit IP: ')}{proxyTestReport.exit_ip}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            aria-label={tr('关闭测试报告', 'Dismiss test report')}
                            onClick={() => setProxyTestReport(null)}
                            className="rounded p-1 text-slate-400 hover:bg-white/60 hover:text-slate-700 dark:hover:bg-slate-800"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <p className="text-xs">{tr('本测试仅使用 HEAD 检查站点连通性。HTTP 403/404 表示已收到站点响应；未验证具体安装包、Release 资产或持续下载。', 'HEAD checks site connectivity only. HTTP 403/404 means the site responded; package assets and sustained downloads have not been verified.')}</p>
                        {proxyTestReport.results.length > 0 && (
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                            {proxyTestReport.results.map((r) => (
                              <div
                                key={r.name}
                                className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white/90 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/80"
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  {r.ok ? (
                                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                                  ) : (
                                    <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                                  )}
                                  <span className="truncate font-medium text-slate-800 dark:text-slate-200">{r.name}</span>
                                </div>
                                <span className="shrink-0 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                  {r.ok
                                    ? `${tr('站点可达', 'Site reachable')} · HTTP ${r.status_code ?? 200}${typeof r.latency_ms === 'number' ? ` · ${r.latency_ms}ms` : ''}`
                                    : r.error || tr('失败', 'Failed')}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
    </>
  );
}
