import {
  Badge,
  Button,
  Modal,
} from '../../components/ui';
import type { IntegrationsPageState } from './useIntegrationsPage';

/** Plan preview: summary first, raw JSON below. */
export function IntegrationPlanModal({ v }: { v: IntegrationsPageState }) {
  const { applying, items, plan, setPlan, tr } = v;
  return (
    <Modal open={Boolean(plan)} title={tr('联动 Plan 预览', 'Integration Plan Preview')} onClose={() => setPlan(null)} wide>
      {plan && (
        <div className="space-y-3 text-xs">
          {plan.errors?.length > 0 && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-rose-900 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
              <div className="font-semibold mb-1">{tr('预检未通过（应用前需先处理）：', 'Preflight errors (resolve before applying):')}</div>
              <ul className="list-disc pl-4 space-y-1">
                {plan.errors.map((e: string, idx: number) => <li key={idx}>{e}</li>)}
              </ul>
            </div>
          )}
          {plan.warnings?.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
              <div className="font-semibold mb-1">{tr('注意事项：', 'Warnings:')}</div>
              <ul className="list-disc pl-4 space-y-1">
                {plan.warnings.map((w: string, idx: number) => <li key={idx}>{w}</li>)}
              </ul>
            </div>
          )}
          {(() => {
            const isConsulPlan = Boolean(plan.service_auth_method || plan.scope?.startsWith('consul'));
            const updatesNomad = plan.scope === 'vault_and_nomad' || plan.scope === 'consul_and_nomad';
            return (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2 dark:border-slate-800 dark:bg-slate-950/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">{tr('本次应用将会做什么', 'What Apply Will Do')}</span>
                  <Badge tone={updatesNomad ? 'amber' : 'green'}>
                    {updatesNomad
                      ? tr(`会更新 ${isConsulPlan ? 'Consul' : 'Vault'} 并滚动重启 Nomad 节点`, `Updates ${isConsulPlan ? 'Consul' : 'Vault'} & restarts Nomad nodes`)
                      : tr(`仅更新 ${isConsulPlan ? 'Consul' : 'Vault'}，不重启 Nomad`, `${isConsulPlan ? 'Consul' : 'Vault'}-only update, no Nomad restart`)}
                  </Badge>
                </div>
                <ul className="space-y-1 text-slate-600 dark:text-slate-300">
                  {isConsulPlan ? (
                    <>
                      <li>
                        • <strong>Consul</strong>
                        {tr(
                          <>：签发 Nomad Server/Client 专用 Token，写入 JWT Auth Method（<code className="font-mono">{plan.service_auth_method}</code> / <code className="font-mono">{plan.task_auth_method}</code>）及服务自动绑定规则，并同步 {Object.keys(plan.roles || {}).length} 个工作负载 Role。</>,
                          <>: Provision Nomad agent ACL tokens, JWT Auth Methods (<code className="font-mono">{plan.service_auth_method}</code> / <code className="font-mono">{plan.task_auth_method}</code>), service auto-binding rules, and {Object.keys(plan.roles || {}).length} task role(s).</>,
                        )}
                      </li>
                      <li>
                        • <strong>Nomad</strong>
                        {updatesNomad
                          ? tr(`：下发 65-consul.hcl 与 Consul CA（同机节点 ${plan.colocated_nomad_nodes ?? 0} 台启用本地 127.0.0.1 + Connect gRPC TLS；远端直连节点 ${plan.remote_nomad_nodes ?? 0} 台连接 ${plan.consul_address || ''}）。`, `: Push 65-consul.hcl & Consul CA (${plan.colocated_nomad_nodes ?? 0} co-located with Connect gRPC TLS, ${plan.remote_nomad_nodes ?? 0} remote via ${plan.consul_address || ''}).`)
                          : tr('：Nomad 节点侧 65-consul.hcl 无变化，无需重启任何节点。', ': No Nomad 65-consul.hcl changes required; zero restarts.')}
                      </li>
                    </>
                  ) : (
                    <>
                      <li>
                        • <strong>{tr('Vault 侧', 'Vault')}</strong>
                        {tr(
                          <>：配置 JWT 认证路径 <code className="font-mono">{plan.auth_path}</code>（公钥来源：<code className="font-mono">{plan.jwks_url}</code>），同步 {Object.keys(plan.roles || {}).length} 个 Role 与对应 Policy。</>,
                          <>: Configure JWT auth mount <code className="font-mono">{plan.auth_path}</code> (JWKS: <code className="font-mono">{plan.jwks_url}</code>) and sync {Object.keys(plan.roles || {}).length} role(s) and policies.</>,
                        )}
                      </li>
                      <li>
                        • <strong>{tr('Nomad 侧', 'Nomad')}</strong>
                        {updatesNomad
                          ? tr(`：下发 Vault 联动地址（${plan.vault_address}）与 CA 证书到 Nomad 节点，并触发节点配置生效。`, `: Push Vault address (${plan.vault_address}) and CA cert to Nomad nodes and apply config.`)
                          : tr('：Nomad 节点侧配置无变化，无需重启任何节点。', ': No Nomad node config changes required; zero restarts.')}
                      </li>
                    </>
                  )}
                </ul>
              </div>
            );
          })()}
          <details>
            <summary className="cursor-pointer py-1 font-medium text-slate-600 dark:text-slate-300">{tr('查看完整 Plan JSON 详情', 'View Full Plan JSON')}</summary>
            <pre className="mt-2 max-h-80 overflow-auto rounded-xl bg-slate-950 p-4 font-mono text-[11px] text-slate-100">
              {JSON.stringify(plan, null, 2)}
            </pre>
          </details>
          <div className="flex justify-end">
            <Button size="sm" variant="primary" onClick={() => setPlan(null)}>{tr('关闭', 'Close')}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
