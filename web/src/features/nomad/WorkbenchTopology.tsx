import { RefreshCw } from 'lucide-react';
import { Button, Card, StatusBadge } from '../../components/ui';
import type { NomadWorkbenchState } from './useNomadWorkbench';

/** Cluster topology by datacenter and node. */
export function WorkbenchTopology({ w }: { w: NomadWorkbenchState }) {
  const { subTab, clients, topology, loadInfraViews, tr } = w;
  return (
    <>
          {subTab === 'topology' && (() => {
            const totals = topology?.totals || {};
            const dcs: Record<string, any[]> = topology?.datacenters || {};
            const cpuTotal = Number(totals.cpu_total_mhz || 0);
            const cpuUsed = Number(totals.cpu_allocated_mhz || 0);
            const memTotal = Number(totals.memory_total_mb || 0);
            const memUsed = Number(totals.memory_allocated_mb || 0);
            const cpuPct = cpuTotal > 0 ? Math.min(100, Math.round((cpuUsed / cpuTotal) * 100)) : 0;
            const memPct = memTotal > 0 ? Math.min(100, Math.round((memUsed / memTotal) * 100)) : 0;
            return (
              <Card
                title={tr('拓扑容量视图', 'Topology & Capacity')}
                actions={
                  <Button size="sm" onClick={() => void loadInfraViews('topology')}>
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                }
              >
                <div className="space-y-5 text-xs">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
                      <div className="flex justify-between">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">{tr('集群总 CPU 分配', 'Cluster CPU Allocated')}</span>
                        <span className="font-mono">
                          {cpuUsed} / {cpuTotal} MHz ({cpuPct}%)
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                        <div className="h-full bg-indigo-500 transition-all" style={{ width: `${cpuPct}%` }} />
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
                      <div className="flex justify-between">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">{tr('集群总内存分配', 'Cluster Memory Allocated')}</span>
                        <span className="font-mono">
                          {memUsed} / {memTotal} MB ({memPct}%)
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                        <div className="h-full bg-sky-500 transition-all" style={{ width: `${memPct}%` }} />
                      </div>
                    </div>
                  </div>

                  {Object.entries(dcs).map(([dc, dcNodes]) => (
                    <div key={dc} className="space-y-2.5">
                      <div className="font-semibold text-sm text-slate-800 dark:text-slate-100">
                        {tr('数据中心：', 'Datacenter: ')}{dc} <span className="text-xs font-normal text-slate-500">({dcNodes.length} {tr('个 Client', 'clients')})</span>
                      </div>
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        {dcNodes.map((n: any) => (
                          <div key={n.id} className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <div>
                                <span className="font-semibold text-slate-900 dark:text-slate-100">{n.name}</span>
                                <span className="ml-2 font-mono text-[11px] text-slate-500">{(n.id || '').slice(0, 8)}</span>
                              </div>
                              <StatusBadge value={n.status} />
                            </div>
                            <div className="flex flex-wrap gap-4 text-slate-500 dark:text-slate-400">
                              <span>
                                {tr('总 CPU：', 'Total CPU: ')}<strong className="font-mono text-slate-700 dark:text-slate-200">{n.cpu_total_mhz ?? 0} MHz</strong>
                              </span>
                              <span>
                                {tr('总内存：', 'Total Mem: ')}<strong className="font-mono text-slate-700 dark:text-slate-200">{n.memory_total_mb ?? 0} MB</strong>
                              </span>
                              <span>
                                {tr('运行 Allocation：', 'Allocations: ')}<strong className="font-mono text-slate-700 dark:text-slate-200">{(n.allocations || []).length}</strong>
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}

                  <details className="rounded-lg border border-slate-200/80 dark:border-slate-800 p-2.5">
                    <summary className="cursor-pointer text-slate-500 hover:text-indigo-600">{tr('查看原始 JSON 数据', 'View Raw JSON')}</summary>
                    <pre className="mt-2 max-h-64 overflow-auto rounded bg-slate-950 p-3 font-mono text-xs text-slate-100">
                      {JSON.stringify(topology, null, 2)}
                    </pre>
                  </details>
                </div>
              </Card>
            );
          })()}
    </>
  );
}
