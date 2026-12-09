import { ChevronDown, ChevronRight } from 'lucide-react';
import type { FirewallConfig } from '../../../api/firewall.ts';
import { Card, Select } from '../../../components/ui';
import type { HostFirewallState } from './useHostFirewall';

/** Collapsible backend, IPv6 and ICMPv6 settings. */
export function FirewallAdvancedCard({ v }: { v: HostFirewallState }) {
  const { isAdmin, tr, draft, setDraft, showAdvanced, setShowAdvanced } = v;
  return (
    <>
      {/* Card 3: Advanced Settings (Collapsible) */}
      <Card bodyClassName="p-0">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex w-full items-center justify-between px-5 py-3.5 text-left text-sm font-semibold text-slate-900 dark:text-slate-100 hover:bg-slate-50/70 dark:hover:bg-slate-900/40 rounded-2xl transition"
        >
          <span>{tr('高级参数（防火墙后端、IPv6 与 ICMPv6）', 'Advanced Settings (Backend, IPv6 & ICMPv6)')}</span>
          {showAdvanced ? <ChevronDown className="h-4 w-4 text-slate-400" /> : <ChevronRight className="h-4 w-4 text-slate-400" />}
        </button>
        {showAdvanced && (
          <div className="border-t border-slate-100 dark:border-slate-800/90 p-5 space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('防火墙后端', 'Firewall Backend')}
                </label>
                <Select
                  disabled={!isAdmin}
                  value={draft.backend}
                  onChange={(e) => setDraft((prev) => ({ ...prev, backend: e.target.value as FirewallConfig['backend'] }))}
                >
                  <option value="auto">{tr('自动选择（优先 nftables，回退 iptables + ipset）', 'Auto (prefer nftables, fallback iptables + ipset)')}</option>
                  <option value="nft">nftables</option>
                  <option value="iptables">iptables + ipset</option>
                </Select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('IPv6 处理模式', 'IPv6 Mode')}
                </label>
                <Select
                  disabled={!isAdmin}
                  value={draft.ipv6_mode}
                  onChange={(e) => setDraft((prev) => ({ ...prev, ipv6_mode: e.target.value as 'on' | 'off' }))}
                >
                  <option value="on">{tr('开启（放行必要 ICMPv6 及 IPv6 白名单）', 'On (allow essential ICMPv6 & IPv6 allowlist)')}</option>
                  <option value="off">{tr('关闭（在防火墙层丢弃全部入站 IPv6）', 'Off (drop all IPv6 traffic in firewall)')}</option>
                </Select>
              </div>
            </div>

            {draft.ipv6_mode === 'on' && (
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="font-medium text-slate-700 dark:text-slate-300">
                  {tr('ICMPv6 附加放行项（差错报文与邻居发现 NS/NA 默认放行）', 'Additional ICMPv6 Allowances (Errors & NS/NA always allowed)')}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={draft.icmpv6_accept_ra}
                      onChange={(e) => setDraft((prev) => ({ ...prev, icmpv6_accept_ra: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                    <span>{tr('放行路由通告 RS/RA（SLAAC 自动配置依赖）', 'Accept Router Advertisements (RS/RA)')}</span>
                  </label>
                  <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={draft.icmpv6_accept_mld}
                      onChange={(e) => setDraft((prev) => ({ ...prev, icmpv6_accept_mld: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                    <span>{tr('放行组播监听发现 MLD', 'Accept MLD')}</span>
                  </label>
                  <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={draft.icmpv6_accept_echo}
                      onChange={(e) => setDraft((prev) => ({ ...prev, icmpv6_accept_echo: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                    <span>{tr('放行 ICMPv6 Echo（ping6）', 'Accept ICMPv6 Echo (ping6)')}</span>
                  </label>
                  <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={draft.icmpv6_accept_redirect}
                      onChange={(e) => setDraft((prev) => ({ ...prev, icmpv6_accept_redirect: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                    <span>{tr('放行 ICMPv6 重定向（默认关闭）', 'Accept ICMPv6 Redirect (off by default)')}</span>
                  </label>
                </div>
              </div>
            )}
          </div>
        )}
      </Card>
    </>
  );
}
