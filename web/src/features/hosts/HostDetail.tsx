import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { infraListPath } from './navigation';
import { HostFirewallTab } from './firewall/HostFirewallTab';
import { HostProxyCard } from './HostProxyCard';
import { Button, Card, EmptyState, ErrorAlert } from '../../components/ui';
import { hostDetailView } from './detailView';
import { HostDetailHeader } from './HostDetailHeader';
import { HostIdentityTab } from './HostIdentityTab';
import { HostOverviewTab } from './HostOverviewTab';
import { HostPreflightTab } from './HostPreflightTab';
import type { InfraPageState } from './useInfraPage';

/** Host detail view: breadcrumb, header and the selected tab. */
export function HostDetail({ v }: { v: InfraPageState }) {
  const { nodeId, navigate, locale, tr, hostTab, keys, err, detailProbe, detailLoading, detailErr, setDetailErr, selectedHost } = v;
  return (
    <>
          <nav aria-label={tr('主机详情导航', 'Host Detail Navigation')} className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <Link to={infraListPath('nodes')} className="inline-flex items-center gap-1.5 text-indigo-600 hover:underline dark:text-indigo-400">
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              {tr('返回主机节点', 'Back to Host Nodes')}
            </Link>
            <span aria-hidden="true">/</span>
            <span aria-current="page">{selectedHost?.name || nodeId}</span>
          </nav>

          {selectedHost ? (() => {
            const dn = selectedHost;
            const d = hostDetailView(dn, detailProbe, keys, locale, tr);
            return (
              <div className="space-y-4">
                <HostDetailHeader v={v} dn={dn} d={d} />

                <ErrorAlert message={detailErr} onClose={() => setDetailErr('')} />

                {detailLoading && (
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {tr('正在加载完整探测档案…', 'Loading full probe profile...')}
                  </div>
                )}

                {hostTab === 'overview' && (
                  <HostOverviewTab v={v} dn={dn} d={d} />
                )}

                {hostTab === 'proxy' && (
                  <Card
                    title={tr('出站代理', 'Outbound Proxy')}
                    description={tr('生效顺序：各用途设置 → 主机默认出站代理 → 集群代理 → 直连', 'Order: per-use setting → host default → cluster proxy → direct')}
                  >
                    <HostProxyCard nodeId={dn.id} nodeName={dn.name} hideHeader />
                  </Card>
                )}

                {hostTab === 'preflight' && (
                  <HostPreflightTab v={v} dn={dn} d={d} />
                )}

                {hostTab === 'identity' && (
                  <HostIdentityTab v={v} dn={dn} d={d} />
                )}

                {hostTab === 'firewall' && (
                  <HostFirewallTab node={dn} />
                )}
              </div>
            );
          })() : (
            <Card>
              <EmptyState
                title={tr('未找到该主机节点', 'Host Not Found')}
                description={detailErr || err || tr('该主机可能已被移除，请返回主机节点列表选择现有主机。', 'This host may have been removed. Return to the host list and select an existing host.')}
                action={<Button onClick={() => navigate(infraListPath('nodes'))}>{tr('返回主机节点', 'Back to Host Nodes')}</Button>}
              />
            </Card>
          )}
    </>
  );
}
