import { Button, Card, StatusBadge } from '../../components/ui';
import type { SettingsPageState } from './useSettingsPage';
import { ProxyCustomFields } from './ProxyCustomFields';
import { ProxyTestReport } from './ProxyTestReport';

/** Outbound proxy used for downloads and release checks. */
export function ProxySettingsCard({ v }: { v: SettingsPageState }) {
  const { loading, savingProxy, testingProxy, clearingProxy, proxy, tab, proxyDirty, switchProxyMode, saveProxy, clearProxy, testProxy, isFocusHighlighted, highlightClass, isAdmin, tr } = v;
  return (
    <>
              {tab === 'proxy' && (
                <Card
                  title={tr('控制面代理（HTTP / HTTPS / SOCKS5）', 'Control-Plane Proxy (HTTP / HTTPS / SOCKS5)')}
                  actions={<StatusBadge value={proxy.configured ? 'enabled' : 'disabled'} label={proxy.configured ? tr('已启用自定义代理', 'Custom Proxy Active') : tr('直连', 'Direct')} />}
                >
                  <form onSubmit={saveProxy} className="max-w-[1040px] space-y-5">
                    <p className="max-w-3xl text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      {tr(
                        '集中控制 Nomad 集群、Vault 集群、Docker 安装/升级及镜像拉取、控制面 GitHub 自更新与版本检查是否走系统代理，保存后立即生效。',
                        'Centrally control whether Nomad, Vault, Docker install/upgrade & image pulls, and GitHub self-update use the system proxy. Changes take effect immediately.',
                      )}
                    </p>

                    <div
                      data-setting-focus="proxy-mode"
                      className={`max-w-2xl space-y-2 ${isFocusHighlighted('proxy-mode') ? `p-2.5 -m-2.5 ${highlightClass('proxy-mode')}` : ''}`}
                    >
                      <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">{tr('出站方式', 'Outbound Mode')}</div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <button
                          type="button"
                          disabled={!isAdmin}
                          onClick={() => switchProxyMode('direct')}
                          className={`text-left rounded-xl border p-3 transition ${
                            proxy.mode === 'direct'
                              ? 'border-indigo-500 bg-indigo-50/70 dark:border-indigo-400 dark:bg-indigo-500/15'
                              : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tr('直连网络', 'Direct Network')}</span>
                            <span className={`h-2.5 w-2.5 rounded-full ${proxy.mode === 'direct' ? 'bg-indigo-600 dark:bg-indigo-400' : 'bg-slate-200 dark:bg-slate-700'}`} />
                          </div>
                          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{tr('直接访问官方下载源与 GitHub，适合出网畅通环境。', 'Connect directly to upstream mirrors and GitHub.')}</p>
                        </button>
                        <button
                          type="button"
                          disabled={!isAdmin}
                          onClick={() => switchProxyMode('custom')}
                          className={`text-left rounded-xl border p-3 transition ${
                            proxy.mode === 'custom'
                              ? 'border-indigo-500 bg-indigo-50/70 dark:border-indigo-400 dark:bg-indigo-500/15'
                              : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tr('自定义下载代理', 'Custom Proxy')}</span>
                            <span className={`h-2.5 w-2.5 rounded-full ${proxy.mode === 'custom' ? 'bg-indigo-600 dark:bg-indigo-400' : 'bg-slate-200 dark:bg-slate-700'}`} />
                          </div>
                          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{tr('通过 HTTP / HTTPS / SOCKS5 代理出站，支持连通性测试。', 'Route outbound traffic via HTTP / HTTPS / SOCKS5 proxy with connectivity testing.')}</p>
                        </button>
                      </div>
                    </div>

                    <ProxyCustomFields v={v} />

                    <ProxyTestReport v={v} />

                    {isAdmin && (
                      <div
                        data-setting-focus="proxy-actions"
                        className={`flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800 ${isFocusHighlighted('proxy-actions') ? `px-2.5 py-2 -mx-2.5 ${highlightClass('proxy-actions')}` : ''}`}
                      >
                        <span role="status" className={`text-xs ${proxyDirty ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'}`}>
                          {proxyDirty ? tr('代理配置有未保存更改', 'Unsaved proxy changes') : tr('已与服务器配置同步', 'Synced with server')}
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          {proxy.configured && (
                            <Button variant="danger-outline" loading={clearingProxy} onClick={() => void clearProxy()}>
                              {tr('清空代理', 'Clear Proxy')}
                            </Button>
                          )}
                          {proxy.mode === 'custom' && (
                            <Button type="button" onClick={() => void testProxy()} loading={testingProxy}>
                              {testingProxy ? tr('测试中...', 'Testing...') : tr('测试代理', 'Test Proxy')}
                            </Button>
                          )}
                          <Button type="submit" variant="primary" loading={savingProxy} disabled={!proxyDirty && proxy.mode !== 'direct'}>
                            {savingProxy ? tr('保存中...', 'Saving...') : tr('保存代理', 'Save Proxy')}
                          </Button>
                        </div>
                      </div>
                    )}
                  </form>
                </Card>
              )}
    </>
  );
}
