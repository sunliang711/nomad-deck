import { Pencil, Trash2 } from 'lucide-react';
import type { FirewallRule } from '../../../api/firewall';
import { Badge } from '../../../components/ui';
import type { HostFirewallState } from './useHostFirewall';

/** One allowlist rule as a table row: switch, source with resolved IPs, port, family, comment, actions. */
export function FirewallRuleRow({ v, rule: r }: { v: HostFirewallState; rule: FirewallRule }) {
  const { isAdmin, tr, openEditRule, toggleRuleEnabled, deleteRule, getDomainResolved } = v;
  const domInfo = getDomainResolved(r.src);
  return (
    <tr className={!r.enabled ? 'opacity-55' : undefined}>
      <td className="px-3 py-2.5 align-top">
        <input
          type="checkbox"
          disabled={!isAdmin}
          checked={r.enabled}
          onChange={() => toggleRuleEnabled(r.id)}
          className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
        />
      </td>
      <td className="px-3 py-2.5 align-top">
        <div className="font-mono text-slate-900 dark:text-slate-100">
          {r.src ? r.src : <Badge tone="blue">{tr('任意来源（公开端口）', 'Any Source (Public Port)')}</Badge>}
        </div>
        {domInfo && (
          <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
            {domInfo.v4.map((ip) => (
              <span key={`v4-${ip}`} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {ip}
              </span>
            ))}
            {domInfo.v6.map((ip) => (
              <span key={`v6-${ip}`} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {ip}
              </span>
            ))}
            {domInfo.usedCache && <Badge tone="amber">{tr('缓存回退', 'Cached Fallback')}</Badge>}
            {domInfo.v4.length === 0 && domInfo.v6.length === 0 && (
              <span className="text-amber-600 dark:text-amber-400">{domInfo.error || tr('待解析', 'Pending DNS')}</span>
            )}
          </div>
        )}
      </td>
      <td className="px-3 py-2.5 align-top font-mono text-slate-800 dark:text-slate-200">
        {r.proto && r.dport ? `${r.proto.toUpperCase()} ${r.dport}` : <span className="font-sans text-slate-500">{tr('全部端口', 'All Ports')}</span>}
      </td>
      <td className="px-3 py-2.5 align-top">
        <div className="flex flex-wrap items-center gap-1">
          <Badge tone="neutral">{r.family === 'v4only' ? 'IPv4' : r.family === 'v6only' ? 'IPv6' : tr('双栈', 'Dual')}</Badge>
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
}
