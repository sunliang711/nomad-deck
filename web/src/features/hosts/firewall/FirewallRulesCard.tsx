import { AlertTriangle, Plus } from 'lucide-react';
import { Button, Card } from '../../../components/ui';
import { FirewallChainNotice } from './FirewallChainNotice';
import { FirewallChainToggles } from './FirewallChainToggles';
import { FirewallRuleTable } from './FirewallRuleTable';
import { FirewallSchedulePanel } from './FirewallSchedulePanel';
import { FirewallScheduleTimezone } from './FirewallScheduleTimezone';
import type { HostFirewallState } from './useHostFirewall';

/** Chain switches and the INPUT / FORWARD allowlist rules. */
export function FirewallRulesCard({ v }: { v: HostFirewallState }) {
  const { isAdmin, tr, view, activeChainTab, setActiveChainTab, inputRules, forwardRules, openAddRule } = v;
  return (
    <>
      {/* Card 2: Chain Toggles & Peer INPUT / FORWARD Rules */}
      <Card
        title={tr('白名单规则配置（INPUT / FORWARD 平级）', 'Allowlist Rules (Peer INPUT & FORWARD)')}
        description={tr(
          '两条链相互独立、各自启停；域名由控制面定期解析，仅在地址变动或主机重启规则丢失时通过 SSH 原子刷新。',
          'Both chains are peers with independent toggles. Domains are resolved periodically by the control plane and pushed via SSH on change or host reboot.',
        )}
      >
        <div className="space-y-4">
          {/* Independent chain toggles */}
          <FirewallChainToggles v={v} />

          {/* Schedule timezone shared by both chains */}
          <FirewallScheduleTimezone v={v} />

          {/* Sub-tabs for INPUT vs FORWARD rules */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveChainTab('input')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition ${
                  activeChainTab === 'input'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {tr('INPUT 规则', 'INPUT Rules')} ({inputRules.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveChainTab('forward')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition ${
                  activeChainTab === 'forward'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {tr('FORWARD 规则', 'FORWARD Rules')} ({forwardRules.length})
              </button>
            </div>
            {isAdmin && (
              <Button size="sm" variant="primary" onClick={() => openAddRule(activeChainTab)}>
                <Plus className="h-3.5 w-3.5" />
                <span>
                  {activeChainTab === 'input'
                    ? tr('添加 INPUT 规则', 'Add INPUT Rule')
                    : tr('添加 FORWARD 规则', 'Add FORWARD Rule')}
                </span>
              </Button>
            )}
          </div>

          {/* Chain-specific guidance */}
          <FirewallChainNotice v={v} />

          {/* Per-chain 24h schedule overview */}
          <FirewallSchedulePanel v={v} />

          {/* Shadow warnings */}
          {view?.warnings && view.warnings.filter((w) => w.chain === activeChainTab).length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200 space-y-1">
              {view.warnings
                .filter((w) => w.chain === activeChainTab)
                .map((w, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>{w.message}</span>
                  </div>
                ))}
            </div>
          )}

          {/* Rules table */}
          <FirewallRuleTable v={v} />
        </div>
      </Card>
    </>
  );
}
