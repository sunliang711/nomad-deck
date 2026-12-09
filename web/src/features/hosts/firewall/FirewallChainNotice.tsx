import type { HostFirewallState } from './useHostFirewall';

/** Guidance for the selected chain, following the FORWARD container options. */
export function FirewallChainNotice({ v }: { v: HostFirewallState }) {
  const { tr, draft, activeChainTab } = v;
  return (
    <>
          {activeChainTab === 'input' ? (
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-300 leading-5">
              {tr(
                'INPUT 链管控发往宿主机本机服务（如 SSH、Nomad、Vault）的新入站流量，自动放行回环 lo 与已建立连接（established,related），未命中白名单的新连接将被丢弃。',
                'INPUT gates new inbound connections to host services (SSH, Nomad, Vault). Loopback and established/related traffic are always allowed; unmatched new connections are dropped.',
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-sky-200/90 bg-sky-50/70 px-3.5 py-2.5 text-xs text-sky-900 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-200 leading-5">
              <div className="font-semibold mb-0.5">{tr('Docker 与容器转发流量提示', 'Docker & Container Forwarding Notice')}</div>
              {draft.forward_allow_container_outbound && draft.forward_allow_same_bridge
                ? tr(
                    '已开启「允许容器主动访问公网」与「允许同网桥容器互访」：放行已确认容器网桥（Docker bridge / Nomad CNI）经默认出口网卡访问公网，以及同一网桥内同子网容器互访；跨网桥流量、发往其他内网/链路本地/元数据的流量及外部入站流量仍默认拦截。如需放行外部访问或特定内网目标，请在下方添加规则（目的端口填容器内实际监听端口）。',
                    'Both container public outbound and same-bridge traffic are enabled: confirmed container bridges (Docker bridge / Nomad CNI) may reach public destinations via default-route interfaces and communicate within the same bridge/subnet. Cross-bridge traffic, other private/link-local/metadata destinations, and unsolicited inbound forwarding remain dropped.',
                  )
                : draft.forward_allow_container_outbound
                  ? tr(
                      '已开启「允许容器主动访问公网」（未开启同网桥容器互访）：仅放行主机已确认的容器网桥经默认出口网卡访问公网；同网桥容器互访、发往私有内网/链路本地/元数据的流量、跨网桥流量及外部入站流量均默认拦截。如需同网桥容器互相访问（如连同网桥 Redis），请勾选上方「允许同网桥容器互访」或在下方添加白名单规则。',
                      'Container public outbound is enabled (same-bridge traffic is disabled): only confirmed container bridges exiting via default-route interfaces to public destinations are permitted. Same-bridge container traffic, private/link-local/metadata destinations, cross-bridge traffic, and unsolicited inbound forwarding remain dropped.',
                    )
                  : draft.forward_allow_same_bridge
                    ? tr(
                        '已开启「允许同网桥容器互访」（未开启容器访问公网）：仅放行同一已确认容器网桥内同子网容器互相通信；容器访问公网及外部入站转发仍受 FORWARD 链拦截。如需容器访问公网，请勾选上方「允许容器主动访问公网」或在下方添加规则。',
                        'Same-bridge container traffic is enabled (public outbound is disabled): containers on the same confirmed bridge and subnet may communicate, while internet egress and unsolicited inbound forwarding remain blocked by FORWARD.',
                      )
                    : tr(
                        '未开启容器公网出站与同网桥互访：外部进入容器、容器主动出网及同网桥容器互访均受 FORWARD 链拦截。可按需勾选上方开关或手动添加容器网段规则；如需放行外部访问容器映射端口，请填写容器内实际监听端口（例如 -p 8080:80 应填 80）。',
                        'Neither container public outbound nor same-bridge traffic is exempted: inbound, container-initiated outbound, and same-bridge container traffic are all gated by FORWARD. Enable the options above or add container subnet rules as needed.',
                      )}
            </div>
          )}
    </>
  );
}
