import { Badge, Modal } from '../../../components/ui';
import { backendLabel } from './rules';
import type { HostFirewallState } from './useHostFirewall';

/** Dry-run preview of the generated ruleset. */
export function FirewallPreviewModal({ v }: { v: HostFirewallState }) {
  const { tr, previewResult, setPreviewResult } = v;
  return (
    <>
      {/* Dry-run Preview Modal */}
      <Modal
        open={Boolean(previewResult)}
        onClose={() => setPreviewResult(null)}
        title={tr('防火墙规则预览（Dry-run，未修改目标主机）', 'Firewall Ruleset Preview (Dry-run)')}
        size="lg"
      >
        {previewResult && (
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="blue">{backendLabel(previewResult.backend, tr)}</Badge>
              <Badge tone="neutral">ndfw:{previewResult.fingerprint}</Badge>
              {previewResult.effective_timezone && (
                <Badge tone="neutral">{tr(`时区 ${previewResult.effective_timezone}`, `TZ ${previewResult.effective_timezone}`)}</Badge>
              )}
              {previewResult.degraded && (
                <Badge tone="amber">{tr('存在 DNS 降级（已使用缓存）', 'DNS degraded (cached fallback)')}</Badge>
              )}
            </div>

            {previewResult.lockout_risk && (
              <div className="rounded-xl border border-rose-200 bg-rose-50/90 px-3.5 py-2.5 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
                {previewResult.lockout_risk}
              </div>
            )}

            {previewResult.schedule_warnings && previewResult.schedule_warnings.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200 space-y-1">
                {previewResult.schedule_warnings.map((w, i) => (
                  <div key={i}>{w}</div>
                ))}
              </div>
            )}

            {Object.keys(previewResult.domains || {}).length > 0 && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
                <div className="font-semibold text-slate-700 dark:text-slate-200">
                  {tr('控制面域名解析结果', 'Control-Plane DNS Resolution')}
                </div>
                {Object.values(previewResult.domains).map((d) => (
                  <div key={d.domain} className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">{d.domain}</span>
                    <span className="text-slate-400">→</span>
                    {[...(d.v4 || []), ...(d.v6 || [])].length > 0 ? (
                      [...(d.v4 || []), ...(d.v6 || [])].map((ip) => (
                        <span key={ip} className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">
                          {ip}
                        </span>
                      ))
                    ) : (
                      <span className="text-rose-600 dark:text-rose-400">{d.error || tr('无记录', 'No records')}</span>
                    )}
                    {d.used_cache && <Badge tone="amber">{tr('缓存', 'Cached')}</Badge>}
                  </div>
                ))}
              </div>
            )}

            <pre className="max-h-[420px] overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-3.5 font-mono text-[11px] leading-5 text-slate-100 dark:border-slate-800">
              {previewResult.ruleset}
            </pre>
          </div>
        )}
      </Modal>
    </>
  );
}
