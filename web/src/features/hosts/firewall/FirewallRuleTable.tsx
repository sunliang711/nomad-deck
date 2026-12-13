import { Pencil, Trash2 } from 'lucide-react';
import { Badge } from '../../../components/ui';
import { slotDisplayName } from './rules';
import type { HostFirewallState } from './useHostFirewall';

/** Rules of the selected chain, or the empty-list explanation. */
export function FirewallRuleTable({ v }: { v: HostFirewallState }) {
  const { isAdmin, tr, draft, activeChainTab, activeSlots, slotMap, visibleRules, openEditRule, toggleRuleEnabled, deleteRule, getDomainResolved } = v;
  const showScopeCol = activeSlots.length > 0 || visibleRules.some((r) => Boolean(r.slot_id));
  return (
    <>
          {visibleRules.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              {activeChainTab === 'input'
                ? tr('暂未配置 INPUT 白名单规则。可点击右上角添加域名、IP/CIDR 或公开端口。', 'No INPUT rules yet. Add a domain, IP/CIDR, or public port.')
                : draft.forward_enabled
                  ? draft.forward_allow_container_outbound && draft.forward_allow_same_bridge
                    ? tr('当前 FORWARD 白名单规则为空：已默认拦截所有外部入站与跨网桥转发流量，并自动放行容器公网出站及同网桥容器互访。', 'FORWARD allowlist is empty: unsolicited inbound and cross-bridge forwarding are blocked while container public outbound and same-bridge traffic remain allowed.')
                    : draft.forward_allow_container_outbound
                      ? tr('当前 FORWARD 白名单规则为空：已默认拦截所有外部入站与同网桥/内网转发流量，并自动放行容器主动访问公网。', 'FORWARD allowlist is empty: unsolicited inbound and internal/same-bridge forwarding are blocked while container public outbound remains allowed.')
                      : draft.forward_allow_same_bridge
                        ? tr('当前 FORWARD 白名单规则为空：已默认拦截所有外部入站与容器公网出站流量，仅放行同网桥容器互访。', 'FORWARD allowlist is empty: unsolicited inbound and container internet egress are blocked while same-bridge container traffic remains allowed.')
                        : tr('当前 FORWARD 白名单规则为空：已默认拦截所有转发流量（含容器出站与容器互访）。', 'FORWARD allowlist is empty: all forwarded traffic is blocked (including container outbound and container-to-container traffic).')
                  : tr('暂未配置 FORWARD 白名单规则。开启 FORWARD 链后即使规则为空也会生效，默认拦截未授权转发流量。', 'No FORWARD rules yet. Enabling FORWARD works even with an empty list to drop unsolicited forwarded traffic.')}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                <thead className="bg-slate-50/80 dark:bg-slate-900/60 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5 text-left font-medium w-14">{tr('启用', 'On')}</th>
                    {showScopeCol && <th className="px-3 py-2.5 text-left font-medium">{tr('生效范围', 'Scope')}</th>}
                    <th className="px-3 py-2.5 text-left font-medium">{tr('来源（域名 / IP / CIDR）', 'Source (Domain / IP / CIDR)')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{tr('协议 / 目的端口', 'Proto / Dest Port')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{tr('地址家族 / 前缀', 'Family / Prefix')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{tr('备注', 'Comment')}</th>
                    {isAdmin && <th className="px-3 py-2.5 text-right font-medium w-24">{tr('操作', 'Actions')}</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 bg-white dark:bg-slate-950/30">
                  {visibleRules.map((r) => {
                    const domInfo = getDomainResolved(r.src);
                    const slot = r.slot_id ? slotMap[r.slot_id] : undefined;
                    return (
                      <tr key={r.id} className={!r.enabled ? 'opacity-55' : undefined}>
                        <td className="px-3 py-2.5 align-top">
                          <input
                            type="checkbox"
                            disabled={!isAdmin}
                            checked={r.enabled}
                            onChange={() => toggleRuleEnabled(r.id)}
                            className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                        </td>
                        {showScopeCol && (
                          <td className="px-3 py-2.5 align-top whitespace-nowrap">
                            {slot ? (
                              <Badge tone="blue">
                                <span className="font-mono" title={slotDisplayName(slot).title}>
                                  {slotDisplayName(slot).text}
                                </span>
                              </Badge>
                            ) : (
                              <Badge tone="green">{tr('常驻 (24h)', 'Permanent (24h)')}</Badge>
                            )}
                          </td>
                        )}
                        <td className="px-3 py-2.5 align-top">
                          <div className="font-mono text-slate-900 dark:text-slate-100">
                            {r.src ? r.src : <Badge tone="blue">{tr('任意来源（公开端口）', 'Any Source (Public Port)')}</Badge>}
                          </div>
                          {domInfo && (
                            <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
                              {domInfo.v4.map((ip) => (
                                <span
                                  key={`v4-${ip}`}
                                  className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                                >
                                  {ip}
                                </span>
                              ))}
                              {domInfo.v6.map((ip) => (
                                <span
                                  key={`v6-${ip}`}
                                  className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                                >
                                  {ip}
                                </span>
                              ))}
                              {domInfo.usedCache && (
                                <Badge tone="amber">{tr('缓存回退', 'Cached Fallback')}</Badge>
                              )}
                              {domInfo.v4.length === 0 && domInfo.v6.length === 0 && (
                                <span className="text-amber-600 dark:text-amber-400">
                                  {domInfo.error || tr('待解析', 'Pending DNS')}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 align-top font-mono text-slate-800 dark:text-slate-200">
                          {r.proto && r.dport ? `${r.proto.toUpperCase()} ${r.dport}` : <span className="font-sans text-slate-500">{tr('全部端口', 'All Ports')}</span>}
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge tone="neutral">
                              {r.family === 'v4only'
                                ? 'IPv4'
                                : r.family === 'v6only'
                                  ? 'IPv6'
                                  : tr('双栈', 'Dual')}
                            </Badge>
                            {r.v6_prefix ? <Badge tone="blue">v6 /{r.v6_prefix}</Badge> : null}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 align-top text-slate-600 dark:text-slate-400 max-w-[220px] truncate" title={r.comment || ''}>
                          {r.comment || '-'}
                        </td>
                        {isAdmin && (
                          <td className="px-3 py-2.5 align-top text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEditRule(r)}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800"
                                title={tr('编辑规则', 'Edit Rule')}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => deleteRule(r.id)}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                                title={tr('删除规则', 'Delete Rule')}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
    </>
  );
}
