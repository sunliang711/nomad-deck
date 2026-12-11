import { revealProxyPassword } from '../../api/settings.ts';
import { Input, SecretInput, Select, Switch, TermLabel } from '../../components/ui';
import type { SettingsPageState } from './useSettingsPage';

/** Custom outbound proxy chain fields. */
export function ProxyCustomFields({ v }: { v: SettingsPageState }) {
  const { proxy, setProxy, pasteProxyURL, highlightClass, isAdmin, tr } = v;
  return (
    <>
                    {proxy.mode === 'custom' && (
                      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
                        <div className="xl:col-span-6 space-y-4">
                          <div
                            data-setting-focus="proxy-endpoint"
                            className={`rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/30 p-4 space-y-3.5 ${highlightClass('proxy-endpoint')}`}
                          >
                            <div className="space-y-0.5">
                              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">{tr('1. 代理服务器地址', '1. Proxy Server Endpoint')}</div>
                              <div className="text-[11px] text-slate-400 dark:text-slate-500">
                                {tr('支持在主机地址框直接粘贴 ', 'Paste ')}<code className="font-mono">http://user:pass@host:port</code>{tr(' 自动拆分', ' into Host to auto-split')}
                              </div>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-[112px_minmax(0,1fr)_92px] gap-3 items-start">
                              <Select
                                label={tr('协议', 'Protocol')}
                                disabled={!isAdmin}
                                value={proxy.type}
                                onChange={(e) => {
                                  const nextType = e.target.value;
                                  setProxy({
                                    ...proxy,
                                    type: nextType,
                                  });
                                }}
                              >
                                <option value="http">HTTP</option>
                                <option value="https">HTTPS</option>
                                <option value="socks5">SOCKS5</option>
                              </Select>
                              <Input
                                label={tr('主机地址', 'Host')}
                                required
                                disabled={!isAdmin}
                                placeholder={tr('例：10.0.0.1 或 proxy.example.com', 'e.g. 10.0.0.1 or proxy.example.com')}
                                value={proxy.host}
                                onPaste={(e) => {
                                  const text = e.clipboardData?.getData('text') || '';
                                  if (pasteProxyURL(text)) e.preventDefault();
                                }}
                                onBlur={(e) => {
                                  const val = e.target.value.trim();
                                  if (/^(https?|socks5h?):\/\//i.test(val)) pasteProxyURL(val);
                                }}
                                onChange={(e) => setProxy({ ...proxy, host: e.target.value })}
                              />
                              <Input
                                label={tr('端口', 'Port')}
                                type="number"
                                min={1}
                                max={65535}
                                required
                                disabled={!isAdmin}
                                placeholder={tr('例：3128', 'e.g. 3128')}
                                value={proxy.port}
                                onChange={(e) => setProxy({ ...proxy, port: Number(e.target.value) })}
                              />
                            </div>
                          </div>

                          <div
                            data-setting-focus="proxy-auth"
                            className={`rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/30 p-4 space-y-3.5 ${highlightClass('proxy-auth')}`}
                          >
                            <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">{tr('2. 身份认证与直连例外（可选）', '2. Auth & Bypass Rules (optional)')}</div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <Input
                                label={tr('用户名', 'Username')}
                                disabled={!isAdmin}
                                placeholder={tr('无需认证可留空', 'Optional')}
                                value={proxy.username}
                                onChange={(e) => setProxy({ ...proxy, username: e.target.value })}
                              />
                              <SecretInput
                                label={tr('密码', 'Password')}
                                disabled={!isAdmin}
                                value={proxy.password}
                                hasStoredValue={Boolean(proxy.password_set)}
                                resetKey={proxy.password_set}
                                onChangeValue={(v) => setProxy({ ...proxy, password: v })}
                                onRevealStored={
                                  isAdmin
                                    ? async () => {
                                        const r = await revealProxyPassword();
                                        return r.password || '';
                                      }
                                    : undefined
                                }
                              />
                            </div>
                            <Input
                              label={<TermLabel term={tr('直连例外（no_proxy）', 'Bypass List (no_proxy)')} tip={tr('不经过代理直连的主机名、IP 或 CIDR，多个值用英文逗号分隔。', 'Comma-separated hostnames, IPs, or CIDRs to bypass the proxy.')} />}
                              disabled={!isAdmin}
                              placeholder={tr('例：localhost,127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,.corp.local', 'e.g. localhost,127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,.corp.local')}
                              value={proxy.no_proxy}
                              onChange={(e) => setProxy({ ...proxy, no_proxy: e.target.value })}
                            />
                          </div>
                        </div>

                        <div
                          data-setting-focus="proxy-scope"
                          className={`xl:col-span-6 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/30 p-4 space-y-4 ${highlightClass('proxy-scope')}`}
                        >
                          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">{tr('3. 按场景启用下载代理', '3. Proxy Scope')}</div>
                          <div className="space-y-2">
                            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                              {tr('控制面出站（Control Plane · HTTP / HTTPS / SOCKS5）', 'Control Plane Outbound (HTTP / HTTPS / SOCKS5)')}
                            </div>
                            <div className="divide-y divide-slate-200/70 dark:divide-slate-800/80">
                              <div className="flex items-center justify-between gap-4 py-2.5 first:pt-0">
                                <div className="min-w-0">
                                  <div className="text-xs font-medium text-slate-800 dark:text-slate-200">{tr('Nomad 集群（部署 / 扩容 / 升级 / CNI 插件）', 'Nomad Clusters (Deploy / Scale / Upgrade / CNI)')}</div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('控制面获取 Nomad 官方版本列表、安装包及 CNI 插件包时使用系统代理', 'Control plane uses system proxy for Nomad release lists, binaries, and CNI plugins')}</div>
                                </div>
                                <Switch
                                  checked={Boolean(proxy.use_for_nomad)}
                                  disabled={!isAdmin}
                                  onChange={(v) => setProxy({ ...proxy, use_for_nomad: v })}
                                  label={tr('Nomad 集群使用系统代理', 'Use proxy for Nomad')}
                                />
                              </div>
                              <div className="flex items-center justify-between gap-4 py-2.5">
                                <div className="min-w-0">
                                  <div className="text-xs font-medium text-slate-800 dark:text-slate-200">{tr('Vault 集群（部署 / 扩容 / 升级 / 版本列表）', 'Vault Clusters (Deploy / Scale / Upgrade / Versions)')}</div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('控制面获取 Vault 官方版本列表、部署、扩容与滚动升级安装包时使用系统代理', 'Control plane uses system proxy for Vault release lists and cluster binaries')}</div>
                                </div>
                                <Switch
                                  checked={Boolean(proxy.use_for_vault)}
                                  disabled={!isAdmin}
                                  onChange={(v) => setProxy({ ...proxy, use_for_vault: v })}
                                  label={tr('Vault 集群使用系统代理', 'Use proxy for Vault')}
                                />
                              </div>
                              <div className="flex items-center justify-between gap-4 py-2.5">
                                <div className="min-w-0">
                                  <div className="text-xs font-medium text-slate-800 dark:text-slate-200">{tr('Consul 集群（部署 / 扩容 / 升级 / 版本列表）', 'Consul Clusters (Deploy / Scale / Upgrade / Versions)')}</div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('控制面获取 Consul 官方版本列表、部署、扩容与滚动升级安装包时使用系统代理', 'Control plane uses system proxy for Consul release lists and cluster binaries')}</div>
                                </div>
                                <Switch
                                  checked={Boolean(proxy.use_for_consul)}
                                  disabled={!isAdmin}
                                  onChange={(v) => setProxy({ ...proxy, use_for_consul: v })}
                                  label={tr('Consul 集群使用系统代理', 'Use proxy for Consul')}
                                />
                              </div>
                              <div className="flex items-center justify-between gap-4 py-2.5">
                                <div className="min-w-0">
                                  <div className="text-xs font-medium text-slate-800 dark:text-slate-200">{tr('Docker 安装 / 升级（获取安装包与版本列表）', 'Docker Install / Upgrade (Fetch Packages & Versions)')}</div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('控制面拉取 Docker 官方仓库索引及下载安装包时使用系统代理（不影响被控端包管理器）', 'Control plane uses system proxy when fetching Docker APT/RPM indices and packages (does not affect host pkg manager)')}</div>
                                </div>
                                <Switch
                                  checked={Boolean(proxy.use_for_docker_install)}
                                  disabled={!isAdmin}
                                  onChange={(v) => setProxy({ ...proxy, use_for_docker_install: v })}
                                  label={tr('Docker 安装与升级使用系统代理', 'Use proxy for Docker install')}
                                />
                              </div>
                              <div className="flex items-center justify-between gap-4 py-2.5 last:pb-0">
                                <div className="min-w-0">
                                  <div className="text-xs font-medium text-slate-800 dark:text-slate-200">{tr('控制面自更新与版本检查（GitHub）', 'Control Plane Self-Update (GitHub)')}</div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('控制面检测新版本并从 GitHub Release 下载二进制包时使用系统代理', 'Control plane uses system proxy for GitHub release checks and self-update downloads')}</div>
                                </div>
                                <Switch
                                  checked={Boolean(proxy.use_for_self_update)}
                                  disabled={!isAdmin}
                                  onChange={(v) => setProxy({ ...proxy, use_for_self_update: v })}
                                  label={tr('控制面自更新使用系统代理', 'Use proxy for self-update')}
                                />
                              </div>
                            </div>
                          </div>

                          <div className="border-t border-slate-200/80 pt-3 text-[11px] leading-relaxed text-slate-500 dark:border-slate-800 dark:text-slate-400">
                            {tr(
                              '被控主机的代理（包管理器、Docker 镜像拉取、Nomad Artifact 下载）在 Nomad 集群的「集群代理」和主机详情的「出站代理」中设置，可以引用这里的控制面代理（仅 HTTP / HTTPS）。被引用时不能改为 SOCKS5 或清空。',
                              'Managed-host proxies (package manager, Docker image pulls, Nomad artifacts) are set in the Nomad cluster proxy and the host detail "Outbound Proxy". They can reference this control-plane proxy (HTTP / HTTPS only); while referenced it cannot become SOCKS5 or be cleared.',
                            )}
                          </div>
                        </div>
                      </div>
                    )}
    </>
  );
}
