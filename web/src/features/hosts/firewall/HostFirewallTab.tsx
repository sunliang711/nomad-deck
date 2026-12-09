import { ErrorAlert, LoadingState } from '../../../components/UI';
import { useHostFirewall, type FirewallHost } from './useHostFirewall';
import { FirewallAdvancedCard } from './FirewallAdvancedCard';
import { FirewallPreviewModal } from './FirewallPreviewModal';
import { FirewallRuleModal } from './FirewallRuleModal';
import { FirewallRulesCard } from './FirewallRulesCard';
import { FirewallSaveBar } from './FirewallSaveBar';
import { FirewallStatusCard } from './FirewallStatusCard';

/** Host detail tab for the NomadDeck managed host firewall. */
export function HostFirewallTab({
  node,
  onStatusChange,
}: {
  node: FirewallHost;
  onStatusChange?: (status: string) => void;
}) {
  const v = useHostFirewall(node, onStatusChange);
  const { loading, err, setErr, inspectErr, tr } = v;

  if (loading) {
    return <LoadingState label={tr('正在加载主机防火墙设置...', 'Loading host firewall settings...')} />;
  }

  return (
    <div className="space-y-4">
      <ErrorAlert message={err} onClose={() => setErr('')} />
      {inspectErr && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          {tr(`环境探测提示：${inspectErr}`, `Inspection notice: ${inspectErr}`)}
        </div>
      )}

      <FirewallStatusCard v={v} />

      <FirewallRulesCard v={v} />

      <FirewallAdvancedCard v={v} />

      <FirewallSaveBar v={v} />

      <FirewallRuleModal v={v} />

      <FirewallPreviewModal v={v} />
    </div>
  );
}
