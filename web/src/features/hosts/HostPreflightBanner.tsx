import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { HostProxyCard } from './HostProxyCard';
import { Button, Card } from '../../components/UI';
import type { HostRecord, InfraPageState } from './useInfraPage';
import type { HostDetailView } from './detailView';

/** Preflight outcome shown above the overview and preflight tabs. */
export function HostPreflightBanner({ v, dn, d }: { v: InfraPageState; dn: HostRecord; d: HostDetailView }) {
  const { isAdmin, tr, hostTab, detailWarnings, detailClonePeers, resettingMidId, switchHostTab, resetNodeMachineID } = v;
  const { swapEncrypted } = d;
  return detailWarnings.length > 0 ? (
    <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 space-y-2.5 text-xs dark:border-amber-500/30 dark:bg-amber-500/10">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{tr(`环境预检提醒（${detailWarnings.length} 项）`, `Preflight Warnings (${detailWarnings.length})`)}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hostTab !== 'preflight' && (
            <Button size="sm" onClick={() => switchHostTab('preflight')}>
              {tr('查看预检明细 →', 'Inspect Preflight →')}
            </Button>
          )}
          {isAdmin && detailClonePeers.length > 0 && !dn.is_control_plane_host && (
            <Button
              size="sm"
              variant="primary"
              loading={resettingMidId === dn.id}
              onClick={() => void resetNodeMachineID(dn, detailClonePeers)}
            >
              {tr('立即重新生成节点 ID', 'Regenerate Machine ID')}
            </Button>
          )}
        </div>
      </div>
      {hostTab === 'proxy' && (
        <Card
          title={tr('出站代理', 'Outbound Proxy')}
          description={tr('生效顺序：各用途设置 → 主机默认出站代理 → 集群代理 → 直连', 'Order: per-use setting → host default → cluster proxy → direct')}
        >
          <HostProxyCard nodeId={dn.id} nodeName={dn.name} hideHeader />
        </Card>
      )}

      {hostTab === 'preflight' && (
        <>
          <ul className="list-disc space-y-1 pl-5 text-amber-900 dark:text-amber-200 leading-5">
            {detailWarnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
          {dn.swap_enabled && !swapEncrypted && (
            <div className="rounded-lg border border-amber-300/70 bg-white/75 px-3 py-2 text-[11px] leading-5 text-amber-950 dark:border-amber-500/30 dark:bg-slate-950/50 dark:text-amber-100">
              <div className="font-semibold">{tr('未加密 Swap 处理建议（仅部署 Vault 时涉及，只跑 Nomad 可忽略）：', 'Unencrypted Swap Recommendations (Vault only; Nomad ignores swap):')}</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                <li>
                  <b>{tr('禁用 Swap（推荐）', 'Disable Swap (recommended)')}</b>{tr('：在目标主机执行 ', ': run ')}
                  <code className="rounded bg-amber-100 px-1 font-mono dark:bg-amber-950/60">sudo swapoff -a</code> {tr('并注释 ', 'and comment out ')}
                  <code className="rounded bg-amber-100 px-1 font-mono dark:bg-amber-950/60">/etc/fstab</code> {tr('中的 ', 'entries for ')}
                  <code className="rounded bg-amber-100 px-1 font-mono dark:bg-amber-950/60">swap</code> {tr('行（若有 zram 或 ', '(and disable any zram / ')}
                  <code className="rounded bg-amber-100 px-1 font-mono dark:bg-amber-950/60">.swap</code> {tr('服务一并停用），完成后点击上方「重新探测」。', 'units), then click "Re-probe" above.')}
                </li>
                <li>
                  <b>{tr('改为加密 Swap', 'Use Encrypted Swap')}</b>{tr('：通过 ', ': mount via ')}
                  <code className="rounded bg-amber-100 px-1 font-mono dark:bg-amber-950/60">dm-crypt</code> /{' '}
                  <code className="rounded bg-amber-100 px-1 font-mono dark:bg-amber-950/60">cryptsetup</code> {tr('挂载为 ', 'on ')}
                  <code className="rounded bg-amber-100 px-1 font-mono dark:bg-amber-950/60">/dev/mapper/...</code>.
                </li>
                <li>
                  <b>{tr('测试环境兜底', 'Test Environment Override')}</b>{tr('：若暂不关闭，也可在部署或扩容 Vault 时勾选「确认未加密 Swap 风险」后继续。', ': check "Confirm unencrypted swap risk" when deploying or joining Vault nodes.')}
                </li>
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  ) : dn.status === 'online' ? (
    <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5 text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
      <CheckCircle2 className="h-4 w-4 shrink-0" />
      <span>{tr('所有环境预检项均通过，可用于组建或扩展集群。', 'All preflight checks passed. Ready to provision or join clusters.')}</span>
    </div>
  ) : (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-300">
      {tr('该主机尚未连通或探测，可先推送/配置 SSH 公钥后点击上方「重新探测」。', 'Host not yet connected or probed. Push or configure the SSH key first, then click "Re-probe".')}
    </div>
  );
}
