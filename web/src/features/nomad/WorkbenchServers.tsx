import { RefreshCw } from 'lucide-react';
import { Badge, Button, Card, EmptyState, StatusBadge } from '../../components/ui';
import type { NomadWorkbenchState } from './useNomadWorkbench';

/** Server members and Raft state. */
export function WorkbenchServers({ w }: { w: NomadWorkbenchState }) {
  const { subTab, servers, loadInfraViews, tr } = w;
  return (
    <>
          {subTab === 'servers' && (() => {
            const ap = (servers as any)?.autopilot || {};
            const apServers: any[] = Array.isArray(ap.Servers) ? ap.Servers : Array.isArray(servers) ? servers : [];
            const serfMembers: any[] = Array.isArray((servers as any)?.members?.Members) ? (servers as any).members.Members : [];
            return (
              <Card
                title={tr('Nomad Server 成员', 'Nomad Server Members')}
                actions={
                  <Button size="sm" onClick={() => void loadInfraViews('servers')}>
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                }
              >
                <div className="space-y-4 text-xs">
                  {ap.Healthy !== undefined && (
                    <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-3 dark:border-slate-800 dark:bg-slate-950/40">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="text-slate-500">{tr('Autopilot 状态：', 'Autopilot Status: ')}</span>
                        <StatusBadge value={ap.Healthy ? 'healthy' : 'degraded'} />
                      </span>
                      <span>
                        <span className="text-slate-500">{tr('可容忍节点故障：', 'Failure Tolerance: ')}</span>
                        <strong className="font-mono">{ap.FailureTolerance ?? 0}</strong> {tr('台', 'nodes')}
                      </span>
                      <span>
                        <span className="text-slate-500">{tr('Server 总数：', 'Total Servers: ')}</span>
                        <strong className="font-mono">{apServers.length || serfMembers.length}</strong> {tr('台', 'nodes')}
                      </span>
                    </div>
                  )}

                  {apServers.length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                            <th className="py-2 pr-3">{tr('节点名称', 'Node Name')}</th>
                            <th className="py-2 pr-3">{tr('RPC 地址', 'RPC Address')}</th>
                            <th className="py-2 pr-3">{tr('角色', 'Role')}</th>
                            <th className="py-2 pr-3">{tr('Serf / 健康', 'Serf / Health')}</th>
                            <th className="py-2 pr-3">{tr('版本', 'Version')}</th>
                            <th className="py-2 text-right">Raft Index</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {apServers.map((s: any, idx: number) => (
                            <tr key={s.ID || s.Name || idx}>
                              <td className="py-2.5 pr-3 font-medium text-slate-900 dark:text-slate-100">{s.Name || s.ID}</td>
                              <td className="py-2.5 pr-3 font-mono text-slate-600 dark:text-slate-300">{s.Address || '-'}</td>
                              <td className="py-2.5 pr-3">
                                <div className="flex flex-wrap gap-1">
                                  {s.Leader && <Badge tone="blue">Leader</Badge>}
                                  {!s.Leader && <Badge>Follower</Badge>}
                                  {s.Voter && <Badge tone="green">Voter</Badge>}
                                </div>
                              </td>
                              <td className="py-2.5 pr-3">
                                <div className="flex items-center gap-1.5">
                                  <StatusBadge value={s.SerfStatus || 'unknown'} />
                                  {s.Healthy !== undefined && <StatusBadge value={s.Healthy ? 'healthy' : 'degraded'} />}
                                </div>
                              </td>
                              <td className="py-2.5 pr-3 font-mono">{s.Version || '-'}</td>
                              <td className="py-2.5 text-right font-mono tabular-nums">{s.LastIndex ?? '-'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <EmptyState title={tr('暂无 Server 信息', 'No Server Data')} description={tr('集群部署完成后将展示 Autopilot 与 Raft 成员状态。', 'Autopilot and Raft member details will appear after cluster deployment.')} />
                  )}

                  <details className="rounded-lg border border-slate-200/80 dark:border-slate-800 p-2.5">
                    <summary className="cursor-pointer text-slate-500 hover:text-indigo-600">{tr('查看原始 JSON 数据', 'View Raw JSON')}</summary>
                    <pre className="mt-2 max-h-64 overflow-auto rounded bg-slate-950 p-3 font-mono text-xs text-slate-100">
                      {JSON.stringify(servers, null, 2)}
                    </pre>
                  </details>
                </div>
              </Card>
            );
          })()}
    </>
  );
}
