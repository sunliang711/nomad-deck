import { Badge } from '../../../components/UI';
import type { HostFirewallState } from './useHostFirewall';

/** Independent INPUT and FORWARD switches with the FORWARD container options. */
export function FirewallChainToggles({ v }: { v: HostFirewallState }) {
  const { isAdmin, tr, draft, setDraft, inputRules, forwardRules } = v;
  return (
    <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div
              className={`flex items-center justify-between gap-3 rounded-xl border p-3.5 transition ${
                draft.input_enabled
                  ? 'border-indigo-200 bg-indigo-50/50 dark:border-indigo-500/35 dark:bg-indigo-500/10'
                  : 'border-slate-200 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-900/40'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  <span>INPUT {tr('链（宿主机入站）', 'Chain (Host Inbound)')}</span>
                  <Badge tone={draft.input_enabled ? 'green' : 'neutral'}>
                    {draft.input_enabled ? tr('已开启', 'Enabled') : tr('已关闭', 'Disabled')}
                  </Badge>
                </div>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  {tr(`已配置 ${inputRules.length} 条规则（启用 ${inputRules.filter((r) => r.enabled).length} 条）`, `${inputRules.length} rules (${inputRules.filter((r) => r.enabled).length} enabled)`)}
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  disabled={!isAdmin}
                  checked={draft.input_enabled}
                  onChange={(e) => setDraft((prev) => ({ ...prev, input_enabled: e.target.checked }))}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>{tr('启用', 'Enable')}</span>
              </label>
            </div>

            <div
              className={`rounded-xl border p-3.5 transition space-y-2.5 ${
                draft.forward_enabled
                  ? 'border-indigo-200 bg-indigo-50/50 dark:border-indigo-500/35 dark:bg-indigo-500/10'
                  : 'border-slate-200 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-900/40'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    <span>FORWARD {tr('链（转发流量）', 'Chain (Forwarded Traffic)')}</span>
                    <Badge tone={draft.forward_enabled ? 'green' : 'neutral'}>
                      {draft.forward_enabled ? tr('已开启', 'Enabled') : tr('已关闭', 'Disabled')}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {tr(`已配置 ${forwardRules.length} 条规则（启用 ${forwardRules.filter((r) => r.enabled).length} 条）`, `${forwardRules.length} rules (${forwardRules.filter((r) => r.enabled).length} enabled)`)}
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    disabled={!isAdmin}
                    checked={draft.forward_enabled}
                    onChange={(e) => setDraft((prev) => ({ ...prev, forward_enabled: e.target.checked }))}
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>{tr('启用', 'Enable')}</span>
                </label>
              </div>
              <div className="border-t border-slate-200/70 pt-2 space-y-2 dark:border-slate-800">
                <label
                  className={`flex items-start gap-2 text-xs ${
                    draft.forward_enabled
                      ? 'text-slate-700 dark:text-slate-200 cursor-pointer'
                      : 'text-slate-400 dark:text-slate-500 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!isAdmin || !draft.forward_enabled}
                    checked={draft.forward_allow_container_outbound}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, forward_allow_container_outbound: e.target.checked }))
                    }
                    className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>
                    {tr(
                      '允许容器主动访问公网（仅放行已确认容器网桥经默认出口网卡访问公网，拦截内网与跨网桥及外部入站转发）',
                      'Allow container public outbound (only permit confirmed container bridges out via default egress interface to public destinations)',
                    )}
                  </span>
                </label>
                <label
                  className={`flex items-start gap-2 text-xs ${
                    draft.forward_enabled
                      ? 'text-slate-700 dark:text-slate-200 cursor-pointer'
                      : 'text-slate-400 dark:text-slate-500 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!isAdmin || !draft.forward_enabled}
                    checked={draft.forward_allow_same_bridge}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, forward_allow_same_bridge: e.target.checked }))
                    }
                    className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>
                    {tr(
                      '允许同网桥容器互访（放行同一已确认容器网桥及同子网内的容器通信，如 docker0 内服务访问 Redis；跨网桥与外部入站仍拦截）',
                      'Allow same-bridge container traffic (permit container-to-container traffic within the same confirmed bridge and subnet, e.g. services accessing Redis on docker0; cross-bridge and unsolicited inbound remain blocked)',
                    )}
                  </span>
                </label>
              </div>
            </div>
          </div>
    </>
  );
}
