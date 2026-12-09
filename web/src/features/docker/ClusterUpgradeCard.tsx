import { Badge, Button, Card, Input } from '../../components/ui';
import { useI18n } from '../../lib/i18n';
import { dockerModeLabelOf } from './labels';
import type { ClusterDockerState } from './useClusterDocker';

/** Cluster rolling Docker upgrade: preview the plan, then roll out one client at a time. */
export function ClusterUpgradeCard({ cluster, isAdmin }: { cluster: ClusterDockerState; isAdmin: boolean }) {
  const { locale, tr } = useI18n();
  const { upgradeTargetVer, setUpgradeTargetVer, upgradePlan, setUpgradePlan, planBusy, upgradeBusy, upgradeDrain, setUpgradeDrain, upgradeConfirm, setUpgradeConfirm, upgradeAllowInt, setUpgradeAllowInt, handlePlanClusterUpgrade, handleStartClusterUpgrade } = cluster;
  return (
    <Card
      title={tr('集群级 Docker 滚动升级', 'Cluster Rolling Docker Upgrade')}
      description={tr('先生成预演计划确认升级方式（原地热升 vs 疏散后升级），再逐台滚动执行，遇错自动熔断。', 'Preview upgrade strategy (in-place vs drain) per Client node, then roll out sequentially with fail-fast circuit breaking.')}
    >
      <div className="space-y-4 text-xs">
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-56">
            <Input
              label={tr('目标 Docker 版本', 'Target Docker Version')}
              placeholder={tr('例：27.5.1', 'e.g. 27.5.1')}
              value={upgradeTargetVer}
              onChange={(e) => {
                setUpgradeTargetVer(e.target.value);
                setUpgradePlan(null);
              }}
            />
          </div>
          {isAdmin && (
            <Button loading={planBusy} disabled={!upgradeTargetVer.trim()} onClick={() => void handlePlanClusterUpgrade()}>
              {tr('生成升级预演', 'Preview Upgrade Plan')}
            </Button>
          )}
        </div>

        {upgradePlan && (
          <div className="space-y-3">
            <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
              {tr(`预演结果（目标版本 ${upgradePlan.target_version}）`, `Upgrade Plan (Target: ${upgradePlan.target_version})`)}
            </div>
            {upgradePlan.items.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 p-3 text-slate-500 dark:border-slate-700">
                {tr('该集群暂无 Client 节点。', 'No Client nodes in this cluster.')}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950/60">
                    <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                      <th className="px-3 py-2">{tr('节点', 'Node')}</th>
                      <th className="px-3 py-2">{tr('当前版本', 'Current')}</th>
                      <th className="px-3 py-2">{tr('动作 / 方式', 'Action / Strategy')}</th>
                      <th className="px-3 py-2">{tr('说明', 'Reason')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {upgradePlan.items.map((it) => (
                      <tr key={it.node_id}>
                        <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100">{it.node}</td>
                        <td className="px-3 py-2 font-mono text-slate-600 dark:text-slate-300">
                          {it.current_version || '-'} ({dockerModeLabelOf(it.mode, locale)})
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {it.action === 'upgrade' ? (
                            <Badge tone={it.kind === 'in_place' ? 'green' : 'amber'}>
                              {it.kind === 'in_place' ? tr('升级 · 原地', 'Upgrade · In-place') : tr('升级 · 需疏散', 'Upgrade · Drain')}
                            </Badge>
                          ) : (
                            <Badge tone="neutral">{tr('跳过', 'Skip')}</Badge>
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-500">{it.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {isAdmin && (
          <div className="space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/60 p-3 dark:border-slate-800 dark:bg-slate-950/40">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={upgradeDrain} onChange={(e) => setUpgradeDrain(e.target.checked)} />
              <span>{tr('升级前强制疏散 Client 工作负载（推荐）', 'Drain Client workloads before upgrade (recommended)')}</span>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={upgradeConfirm} onChange={(e) => setUpgradeConfirm(e.target.checked)} />
              <span>{tr('确认允许跨主版本升级', 'Confirm major version upgrade')}</span>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={upgradeAllowInt} onChange={(e) => setUpgradeAllowInt(e.target.checked)} />
              <span>{tr('单机或无法疏散时允许容器短时中断', 'Allow brief container interruption when drain is impossible')}</span>
            </label>
            <div className="pt-1">
              <Button
                variant="primary"
                loading={upgradeBusy}
                disabled={!upgradeTargetVer.trim()}
                onClick={() => void handleStartClusterUpgrade()}
              >
                {tr('执行集群滚动升级', 'Start Cluster Rolling Upgrade')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
