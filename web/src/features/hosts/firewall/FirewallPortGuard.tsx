import { CheckCircle2, Info, Plus, Shield } from 'lucide-react';
import { Button } from '../../../components/ui';
import { isLoopbackAddr } from './rules';
import type { HostFirewallState } from './useHostFirewall';

/** SSH and co-located control-plane port guards, with quick allow buttons. */
export function FirewallPortGuard({ v }: { v: HostFirewallState }) {
  const { isAdmin, tr, isControlPlaneHost, sshServerPort, controlPlanePort, webClientIP, effectiveSSHGuardIP, sshPortCovered, sshPortSlotOnly, webPortCovered, webPortSlotOnly, quickAddInputPortRule } = v;
  return (
    <>
          <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-900/50">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-slate-700 dark:text-slate-300">
                <Info className="h-4 w-4 shrink-0 text-indigo-500" />
                <span>
                  {tr('SSH 管理端口保护：', 'SSH Port Guard: ')}
                  <code className="rounded bg-white px-1.5 py-0.5 font-mono text-slate-900 border border-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:border-slate-700">
                    {effectiveSSHGuardIP ? `${effectiveSSHGuardIP} → tcp/${sshServerPort}` : `tcp/${sshServerPort}`}
                  </code>
                  {sshPortCovered ? (
                    <span className="ml-2 inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {tr('已在 INPUT 常驻规则中全天候放行', 'Covered 24/7 in permanent INPUT rules')}
                    </span>
                  ) : sshPortSlotOnly ? (
                    <span className="ml-2 text-amber-600 dark:text-amber-400">
                      {tr('（仅部分时间段放行：空白时段期间控制面 SSH 与定时同步将不可达，可一键加入常驻）', '(Allowed only in selected slots — unreachable in gap hours; click to add permanently)')}
                    </span>
                  ) : (
                    <span className="ml-2 text-amber-600 dark:text-amber-400">
                      {tr('（启用 INPUT 时必须放行，可不填源 IP 直接放行端口，或限定来源）', '(Required when INPUT is enabled — public port or source rule)')}
                    </span>
                  )}
                </span>
              </div>
              {isAdmin && !sshPortCovered && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    onClick={() =>
                      quickAddInputPortRule(
                        sshServerPort,
                        '',
                        tr('主机 SSH 端口', 'Host SSH Port'),
                      )
                    }
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{tr(`公开端口 ${sshServerPort}`, `Allow Port ${sshServerPort}`)}</span>
                  </Button>
                  {effectiveSSHGuardIP && !isLoopbackAddr(effectiveSSHGuardIP) && (
                    <Button
                      size="sm"
                      onClick={() =>
                        quickAddInputPortRule(
                          sshServerPort,
                          effectiveSSHGuardIP,
                          tr('控制面/管理员 SSH 来源', 'Control Plane / Admin SSH'),
                        )
                      }
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{tr(`仅放行 ${effectiveSSHGuardIP}`, `Allow ${effectiveSSHGuardIP} Only`)}</span>
                    </Button>
                  )}
                </div>
              )}
            </div>

            {isControlPlaneHost && controlPlanePort > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2 text-slate-700 dark:text-slate-300">
                  <Shield className="h-4 w-4 shrink-0 text-amber-500" />
                  <span>
                    {tr('控制面同机 Web 端口保护：', 'Control Plane Web Port Guard: ')}
                    <code className="rounded bg-white px-1.5 py-0.5 font-mono text-slate-900 border border-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:border-slate-700">
                      {webClientIP ? `${webClientIP} → tcp/${controlPlanePort}` : `tcp/${controlPlanePort}`}
                    </code>
                    {webPortCovered ? (
                      <span className="ml-2 inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {tr('已在 INPUT 常驻规则中全天候放行', 'Covered 24/7 in permanent INPUT rules')}
                      </span>
                    ) : webPortSlotOnly ? (
                      <span className="ml-2 text-amber-600 dark:text-amber-400">
                        {tr(`（仅部分时间段放行 tcp/${controlPlanePort}，其余时段控制台将不可达）`, `(tcp/${controlPlanePort} only allowed in selected slots; unreachable in gap hours)`)}
                      </span>
                    ) : (
                      <span className="ml-2 text-rose-600 dark:text-rose-400">
                        {tr(`（启用 INPUT 时必须放行 tcp/${controlPlanePort}，否则会断开控制面访问）`, `(Must allow tcp/${controlPlanePort} when INPUT is enabled to avoid UI lockout)`)}
                      </span>
                    )}
                  </span>
                </div>
                {isAdmin && !webPortCovered && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      onClick={() =>
                        quickAddInputPortRule(
                          controlPlanePort,
                          '',
                          tr('NomadDeck 控制面端口', 'NomadDeck Control Plane Port'),
                        )
                      }
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{tr(`公开端口 ${controlPlanePort}`, `Allow Port ${controlPlanePort}`)}</span>
                    </Button>
                    {webClientIP && !isLoopbackAddr(webClientIP) && (
                      <Button
                        size="sm"
                        onClick={() =>
                          quickAddInputPortRule(
                            controlPlanePort,
                            webClientIP,
                            tr('当前浏览器控制面访问', 'Current Browser Control Plane Access'),
                          )
                        }
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{tr(`仅放行 ${webClientIP}`, `Allow ${webClientIP} Only`)}</span>
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
    </>
  );
}
