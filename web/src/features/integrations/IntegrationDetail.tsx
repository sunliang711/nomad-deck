import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  Pencil,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { planIntegration } from '../../api/integrations.ts';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  StatusBadge,
  TermLabel,
} from '../../components/ui';
import type { IntegrationsPageState } from './useIntegrationsPage';

/** Selected integration: settings, roles and actions. */
export function IntegrationDetail({ v }: { v: IntegrationsPageState }) {
  const { deleting, applying, items, selected, setPlan, toast, deletePending, applyPending, applyIntegration, openEditIntegration, openAddRole, openEditRole, deleteIntegration, deleteRole, openDoctorModal, openExampleForRole, needsApply, integrationDisplayStatus, isAdmin, tr } = v;
  return (
    <div className="space-y-4">
      <Card
        title={`${selected.name} (${selected.source_cluster || selected.source_cluster_id} ↔ ${selected.target_cluster || selected.target_cluster_id})`}
        actions={
          isAdmin && (
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" onClick={openEditIntegration}>
                <Pencil className="h-3.5 w-3.5" />
                <span>{tr('编辑', 'Edit')}</span>
              </Button>
              <Button
                size="sm"
                title={tr('对比 Nomad 联动配置、Vault JWT Auth 挂载、Role 与 Policy 期望状态与当前线上状态的差异', 'Preview changes across Nomad config, Vault JWT Auth mount, Roles, and Policies')}
                onClick={() =>
                  void planIntegration(selected.id)
                    .then((r) => setPlan(r.plan))
                    .catch((ex) => toast.error(ex.message))
                }
              >
                {tr('Plan 预览', 'Plan Preview')}
              </Button>
              <Button
                size="sm"
                variant={needsApply ? 'primary' : 'secondary'}
                loading={applying}
                disabled={applyPending || deletePending}
                onClick={() => void applyIntegration()}
              >
                {applyPending ? tr('正在应用…', 'Applying...') : needsApply ? tr('应用联动', 'Apply Integration') : tr('重新应用', 'Re-apply')}
              </Button>
              <Button
                size="sm"
                title={tr('依次检验 Nomad JWKS 公钥、节点配置、Vault JWT 挂载与 Role，并支持直接跑一次真实任务验证登录读密钥', 'Verify Nomad JWKS, node config, Vault JWT mount, and Roles, with optional live job test')}
                onClick={openDoctorModal}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>{tr('链路体检', 'Doctor Check')}</span>
              </Button>
              <Button size="sm" variant="danger-outline" loading={deleting} disabled={deletePending} onClick={() => void deleteIntegration()}>
                {deletePending ? tr('正在删除…', 'Deleting...') : tr('删除', 'Delete')}
              </Button>
            </div>
          )
        }
      >
        <div className="mb-5 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/40">
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                <TermLabel term="Auth Mount" tip={tr('Vault 中启用 JWT 认证引擎的挂载路径，用于校验 Nomad 签发给工作负载的身份 JWT（OIDC / JWKS）。', 'Vault JWT Auth mount path used to verify workload identity JWTs issued by Nomad.')} />
              </div>
              <div className="mt-1 font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">{selected.auth_path}</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('JWKS 模式', 'JWKS Mode')}</div>
              <div className="mt-1 font-mono font-semibold text-slate-900 dark:text-slate-100">{selected.config?.jwks_mode || 'url'}</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Audience</div>
              <div className="mt-1 font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">{(selected.config?.aud || ['vault.io']).join(', ')}</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('身份 TTL', 'Identity TTL')}</div>
              <div className="mt-1 font-mono font-semibold text-slate-900 dark:text-slate-100">{selected.config?.identity_ttl || '1h'}</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('当前状态', 'Status')}</div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <StatusBadge value={integrationDisplayStatus(selected)} />
                {selected.config?.default_role && (
                  <Badge>{tr('默认', 'Default')} {selected.config.default_role}</Badge>
                )}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-4 text-[11px]">
            <Link
              to={`/nomad?id=${encodeURIComponent(selected.source_cluster_id)}`}
              className="inline-flex items-center gap-0.5 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
            >
              <span>{tr('查看 Nomad 集群', 'Open Nomad Cluster')}</span>
              <ArrowUpRight className="h-3 w-3" />
            </Link>
            <Link
              to={`/vault?id=${encodeURIComponent(selected.target_cluster_id)}`}
              className="inline-flex items-center gap-0.5 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
            >
              <span>{tr('查看 Vault 集群', 'Open Vault Cluster')}</span>
              <ArrowUpRight className="h-3 w-3" />
            </Link>
            <Link
              to={`/jobs?cluster_id=${encodeURIComponent(selected.source_cluster_id)}`}
              className="inline-flex items-center gap-0.5 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
            >
              <span>{tr('前往 Job 中心', 'Go to Job Center')}</span>
              <ArrowUpRight className="h-3 w-3" />
            </Link>
          </div>
        </div>

        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div>
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">{tr('工作负载 Roles', 'Workload Roles')}</span>
            <span className="ml-2 text-[11px] text-slate-500">{tr('每个 Role 决定 Job 的 vault.role 能读 Vault 里哪几条路径', 'Each Role controls which Vault secret paths a Job referencing vault.role may access')}</span>
          </div>
          {isAdmin && (
            <Button size="sm" onClick={openAddRole}>
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('添加 Role', 'Add Role')}</span>
            </Button>
          )}
        </div>
        {(selected.roles || []).length === 0 ? (
          <EmptyState title={tr('暂无 Role', 'No Roles')} description={tr('添加至少一个工作负载 Role（例如 postgres），授权它读取 Vault 里的某个密钥路径。', 'Add at least one workload Role (e.g. postgres) authorizing it to read a Vault secret path.')} />
        ) : (
          <div className="space-y-2 text-xs">
            {selected.roles.map((r: any) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{r.role_name}</span>
                  <StatusBadge value={r.status} />
                  {r.custom_policy_hcl && <Badge tone="blue">{tr('自定义 Policy', 'Custom Policy')}</Badge>}
                  <span className="text-slate-500 break-all">
                    {r.custom_policy_hcl
                      ? tr('自定义 Vault Policy HCL', 'Custom Vault Policy HCL')
                      : `${r.policy_mode === 'explicit' ? tr('指定固定路径', 'Explicit Paths') : tr('按任务自动隔离', 'Templated Per-Job')} · ${(r.secret_paths || []).join(', ') || tr('默认挂载', 'Default Mount')}`} · Namespace: {r.bound_claims?.nomad_namespace || 'default'} · {tr('周期', 'Period')}: {r.token_period || '1h'}
                  </span>
                </div>
                {isAdmin && (
                  <div className="flex flex-wrap gap-1.5 shrink-0">
                    <Button size="sm" aria-label={tr(`编辑 Role ${r.role_name}`, `Edit Role ${r.role_name}`)} onClick={() => openEditRole(r)}>
                      <Pencil className="h-3.5 w-3.5" />
                      <span>{tr('编辑', 'Edit')}</span>
                    </Button>
                    <Button size="sm" onClick={() => openExampleForRole(r)}>
                      <Play className="h-3.5 w-3.5 text-indigo-500" />
                      <span>{tr('示例 Job', 'Sample Job')}</span>
                    </Button>
                    <Button size="sm" variant="danger-outline" aria-label={tr(`删除 Role ${r.role_name}`, `Delete Role ${r.role_name}`)} onClick={() => void deleteRole(r)}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
