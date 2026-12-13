import { FirewallRuleGroupHeader } from './FirewallRuleGroupHeader';
import { FirewallRuleRow } from './FirewallRuleRow';
import { ruleGroupDomId } from './rules';
import type { HostFirewallState } from './useHostFirewall';

/**
 * Rules of the selected chain. Without time slots it is a plain list; with slots the
 * rules are grouped under the permanent group and one group per slot, followed by
 * the auto-generated default-block gaps.
 */
export function FirewallRuleTable({ v }: { v: HostFirewallState }) {
  const { isAdmin, tr, draft, activeChainTab, chainRules, activeSlots, activeTimeline, ruleGroups } = v;
  const grouped = activeSlots.length > 0;
  const colCount = isAdmin ? 6 : 5;

  if (!grouped && chainRules.length === 0) {
    return (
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
    );
  }

  const groupHeaderCls = 'bg-slate-50 dark:bg-slate-900/70 px-3 py-2';
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
      <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-800 text-xs">
        <thead className="bg-slate-50/80 dark:bg-slate-900/60 text-slate-500 dark:text-slate-400">
          <tr>
            <th className="px-3 py-2.5 text-left font-medium w-14">{tr('启用', 'On')}</th>
            <th className="px-3 py-2.5 text-left font-medium">{tr('来源（域名 / IP / CIDR）', 'Source (Domain / IP / CIDR)')}</th>
            <th className="px-3 py-2.5 text-left font-medium">{tr('协议 / 目的端口', 'Proto / Dest Port')}</th>
            <th className="px-3 py-2.5 text-left font-medium">{tr('地址家族 / 前缀', 'Family / Prefix')}</th>
            <th className="px-3 py-2.5 text-left font-medium">{tr('备注', 'Comment')}</th>
            {isAdmin && <th className="px-3 py-2.5 text-right font-medium w-24">{tr('操作', 'Actions')}</th>}
          </tr>
        </thead>
        {ruleGroups.map((g, idx) => (
          <tbody
            key={g.key}
            id={ruleGroupDomId(activeChainTab, g.key)}
            className="divide-y divide-slate-100 dark:divide-slate-800/80 bg-white dark:bg-slate-950/30 border-t border-slate-200 dark:border-slate-800"
          >
            {grouped && (
              <tr>
                <td colSpan={colCount} className={groupHeaderCls}>
                  <FirewallRuleGroupHeader v={v} slot={g.slot} slotIndex={idx - 1} ruleCount={g.rules.length} />
                </td>
              </tr>
            )}
            {grouped && g.rules.length === 0 ? (
              <tr>
                <td colSpan={colCount} className="px-3 py-2.5 text-slate-400 dark:text-slate-500">
                  {g.slot
                    ? tr('该时段暂无规则：时段内仅常驻规则生效，其余新连接被拦截。', 'No rules in this slot: only permanent rules apply; other new connections are dropped.')
                    : tr('暂无常驻规则。', 'No permanent rules.')}
                </td>
              </tr>
            ) : (
              g.rules.map((r) => <FirewallRuleRow key={r.id} v={v} rule={r} />)
            )}
          </tbody>
        ))}
        {grouped && !activeTimeline.error && activeTimeline.gaps.length > 0 && (
          <tbody className="border-t border-slate-200 dark:border-slate-800">
            <tr>
              <td colSpan={colCount} className="bg-slate-100/70 px-3 py-2 text-[11px] text-slate-600 dark:bg-slate-800/40 dark:text-slate-300">
                <span className="inline-block h-2.5 w-2.5 rounded-full mr-2 align-middle bg-slate-400 dark:bg-slate-600" />
                <span className="font-medium text-slate-700 dark:text-slate-200">{tr('默认拦截：', 'Default block: ')}</span>
                <span className="font-mono">{activeTimeline.gaps.map((g) => `${g.start}–${g.end}`).join('、')}</span>
                <span>
                  {activeChainTab === 'forward'
                    ? tr(
                        '（自动生成，不能加规则；拦截新转发连接，常驻规则及已开启的容器出网/同网桥开关仍生效）',
                        ' (auto-generated, no rules; blocks new forwarded connections, permanent rules and enabled container outbound / same-bridge options still apply)',
                      )
                    : tr(
                        '（自动生成，不能加规则；拦截新入站连接，常驻规则与已建立的连接仍生效）',
                        ' (auto-generated, no rules; blocks new inbound connections, permanent rules and established connections still apply)',
                      )}
                </span>
              </td>
            </tr>
          </tbody>
        )}
      </table>
    </div>
  );
}
