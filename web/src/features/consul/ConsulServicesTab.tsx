import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import {
  getConsulConnectCARoots,
  getConsulServiceHealth,
  listConsulServices,
  type ConsulConnectCARoot,
  type ConsulServiceInstance,
  type ConsulServiceSummary,
} from '../../api/consul.ts';
import { Badge, Button, Card, EmptyState, ErrorAlert } from '../../components/ui';
import { fmtTime } from '../../lib/api';
import type { ConsulPageState } from './useConsulPage';

export function ConsulServicesTab({ c }: { c: ConsulPageState }) {
  const { selectedId, cluster, locale, tr } = c;
  const [services, setServices] = useState<ConsulServiceSummary[]>([]);
  const [selectedSvc, setSelectedSvc] = useState('');
  const [instances, setInstances] = useState<ConsulServiceInstance[]>([]);
  const [caRoots, setCARoots] = useState<{ trustDomain: string; activeId: string; roots: ConsulConnectCARoot[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  const loadServices = useCallback(async () => {
    if (!selectedId || cluster?.init_state !== 'initialized') return;
    setLoading(true);
    setErr('');
    try {
      const [sr, ca] = await Promise.all([
        listConsulServices(selectedId),
        getConsulConnectCARoots(selectedId).catch(() => null),
      ]);
      const list = sr.services || [];
      setServices(list);
      if (ca?.roots) {
        setCARoots({
          trustDomain: ca.roots.TrustDomain,
          activeId: ca.roots.ActiveRootID,
          roots: ca.roots.Roots || [],
        });
      }
      if (list.length > 0 && !selectedSvc) {
        setSelectedSvc(list[0].name);
      }
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : tr('加载 Consul 服务列表失败', 'Failed to load Consul services'));
    } finally {
      setLoading(false);
    }
  }, [selectedId, cluster?.init_state, selectedSvc, tr]);

  useEffect(() => {
    void loadServices();
  }, [loadServices]);

  useEffect(() => {
    if (!selectedId || !selectedSvc || cluster?.init_state !== 'initialized') {
      setInstances([]);
      return;
    }
    void getConsulServiceHealth(selectedId, selectedSvc)
      .then((r) => setInstances(r.instances || []))
      .catch(() => setInstances([]));
  }, [selectedId, selectedSvc, cluster?.init_state]);

  if (cluster?.init_state !== 'initialized') {
    return (
      <Card>
        <EmptyState title={tr('集群尚未部署完成', 'Cluster Not Initialized')} description={tr('部署并初始化 Consul 集群后即可查看服务目录与 Connect CA 状态。', 'Deploy and initialize the Consul cluster first.')} />
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <ErrorAlert message={err} onClose={() => setErr('')} />
      {caRoots && (
        <Card title={tr('Consul Connect CA 状态', 'Consul Connect CA')} actions={<Badge tone="green">TrustDomain: {caRoots.trustDomain}</Badge>}>
          <div className="grid gap-2 text-xs sm:grid-cols-2">
            {caRoots.roots.map((r) => (
              <div key={r.ID} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-medium">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                    <span className="truncate">{r.Name || r.ID}</span>
                    {r.Active && <Badge tone="green">{tr('当前根 CA', 'Active')}</Badge>}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    {tr('有效期：', 'Valid: ')}{fmtTime(r.NotBefore, locale)} → {fmtTime(r.NotAfter, locale)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <Card
          title={tr('已注册服务', 'Registered Services')}
          actions={
            <Button size="sm" loading={loading} onClick={() => void loadServices()}>
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          }
        >
          <div className="space-y-1.5 text-xs">
            {services.length === 0 && <p className="text-slate-500 py-4 text-center">{tr('暂无注册服务', 'No registered services')}</p>}
            {services.map((svc) => (
              <button
                key={svc.name}
                type="button"
                onClick={() => setSelectedSvc(svc.name)}
                className={`w-full rounded-lg border p-2.5 text-left transition ${
                  selectedSvc === svc.name
                    ? 'border-indigo-400 bg-indigo-50/70 dark:border-indigo-500/70 dark:bg-indigo-500/10'
                    : 'border-slate-200 hover:border-slate-300 dark:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold break-all">{svc.name}</span>
                  <Badge tone={svc.critical > 0 ? 'red' : svc.warning > 0 ? 'amber' : 'green'}>
                    {svc.passing}/{svc.instances}
                  </Badge>
                </div>
                {svc.tags?.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {svc.tags.map((t) => (
                      <Badge key={t}>{t}</Badge>
                    ))}
                  </div>
                )}
              </button>
            ))}
          </div>
        </Card>

        <Card title={selectedSvc ? `${tr('实例与健康检查', 'Instances & Health')} · ${selectedSvc}` : tr('实例详情', 'Instance Details')}>
          {!selectedSvc || instances.length === 0 ? (
            <EmptyState title={tr('选择一个服务', 'Select a service')} description={tr('点击左侧服务查看各节点实例 IP、端口及健康检查输出。', 'Select a service on the left to inspect instance endpoints and health checks.')} />
          ) : (
            <div className="space-y-3 text-xs">
              {instances.map((inst) => (
                <div key={`${inst.Node.ID}-${inst.Service.ID}`} className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-700 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {inst.Service.Service} @ {inst.Service.Address || inst.Node.Address}:{inst.Service.Port}
                    </div>
                    <Badge>{inst.Node.Node}</Badge>
                  </div>
                  <div className="space-y-1">
                    {(inst.Checks || []).map((chk) => (
                      <div key={chk.CheckID} className="flex flex-wrap items-center gap-2 rounded bg-slate-50 px-2.5 py-1.5 dark:bg-slate-900">
                        <Badge tone={chk.Status === 'passing' ? 'green' : chk.Status === 'warning' ? 'amber' : 'red'}>{chk.Status}</Badge>
                        <span className="font-medium">{chk.Name}</span>
                        {chk.Output && <span className="text-slate-500 break-all font-mono text-[11px]">{chk.Output}</span>}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
