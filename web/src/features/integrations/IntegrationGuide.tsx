import { Link } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Plus,
} from 'lucide-react';
import {
  Badge,
  Button,
} from '../../components/UI';
import type { IntegrationsPageState } from './useIntegrationsPage';

/** Six-step onboarding guide; collapses to a status line once the integration is applied. */
export function IntegrationGuide({ v }: { v: IntegrationsPageState }) {
  const { applying, items, selected, guideExpanded, setGuideExpanded, vaultMounts, deletePending, applyPending, applyIntegration, openAddRole, readyNomad, readyVault, targetVaultId, hasBothClusters, hasKVMounts, hasIntegrationAndRole, needsApply, isApplied, lastDoc, doctorPassed, isAdmin, tr } = v;
  const pipelineSteps = [
    {
      num: '1',
      title: tr('准备 Nomad 与 Vault', 'Prepare Nomad & Vault'),
      desc: hasBothClusters
        ? tr(`${readyNomad.name} 与 ${readyVault.name} 已就绪`, `${readyNomad.name} and ${readyVault.name} are ready`)
        : tr('需要至少 1 个已部署 Nomad 和 1 个已解封 Vault', 'Requires at least 1 initialized Nomad and 1 unsealed Vault cluster'),
      done: hasBothClusters,
      cta: !readyNomad ? { label: tr('去建 Nomad', 'Setup Nomad'), to: '/nomad' } : !readyVault ? { label: tr('去建/解封 Vault', 'Setup / Unseal Vault'), to: '/vault' } : null,
    },
    {
      num: '2',
      title: tr('在 Vault 存入密钥', 'Store Secrets in Vault'),
      desc: hasKVMounts
        ? tr(`已启用 KV 存储：${vaultMounts.join(', ')}`, `KV mounts enabled: ${vaultMounts.join(', ')}`)
        : tr('在 Vault 启用 KV v2 并建一条应用密钥', 'Enable KV v2 in Vault and create an app secret'),
      done: hasKVMounts,
      cta: targetVaultId ? { label: tr('去 Vault 管理密钥', 'Manage Secrets'), to: `/vault?id=${targetVaultId}&tab=manage` } : { label: tr('前往 Vault', 'Go to Vault'), to: '/vault' },
    },
    {
      num: '3',
      title: tr('建联动并添加 Role', 'Create Integration & Role'),
      desc: hasIntegrationAndRole
        ? tr(`已配置 ${(selected.roles || []).length} 个工作负载 Role`, `${(selected.roles || []).length} workload role(s) configured`)
        : tr('Role 用来指定“哪个命名空间能读哪条路径”', 'A Role defines which Nomad namespace can read which secret paths'),
      done: hasIntegrationAndRole,
      cta: null,
    },
    {
      num: '4',
      title: tr('点击「应用联动」', 'Apply Integration'),
      desc: isApplied
        ? tr('配置已下发到 Nomad 与 Vault', 'Configuration synced to Nomad and Vault')
        : tr('草稿修改必须点「应用联动」后才真正生效', 'Draft edits take effect only after clicking "Apply Integration"'),
      done: isApplied,
      cta: null,
    },
    {
      num: '5',
      title: tr('体检与真实登录测试', 'Doctor & Live Login Test'),
      desc: doctorPassed
        ? tr(`最近体检：${lastDoc.summary}`, `Latest check: ${lastDoc.summary}`)
        : tr('一键检验双向信任并可实测 Job 获取密钥', 'Verify OIDC/JWT trust and test reading secrets from a live job'),
      done: doctorPassed,
      cta: null,
    },
    {
      num: '6',
      title: tr('在 Job 中使用', 'Use in Nomad Jobs'),
      desc: tr('点 Role 旁的「示例 Job」一键带入 Job 中心运行', 'Click "Sample Job" next to a Role to launch it in Job Center'),
      done: isApplied && doctorPassed,
      cta: readyNomad ? { label: tr('打开 Job 中心', 'Open Job Center'), to: `/jobs?cluster_id=${readyNomad.id}` } : { label: tr('打开 Job 中心', 'Open Job Center'), to: '/jobs' },
    },
  ];
  const showFullGuide = !isApplied || guideExpanded;
  const doneCount = pipelineSteps.filter((s) => s.done).length;
  if (!showFullGuide) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200/80 bg-emerald-50/40 px-4 py-3 text-xs dark:border-emerald-500/25 dark:bg-emerald-950/20">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300 shrink-0">
            <CheckCircle2 className="h-4 w-4" />
            {tr('联动配置已下发生效', 'Integration Applied & Active')}
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            {tr(
              <>已完成 {doneCount}/{pipelineSteps.length} 步 · Role 填路径不写 <code className="font-mono">data/</code>，Job 模板读 KV v2 需加 <code className="font-mono">/data/</code></>,
              <>Completed {doneCount}/{pipelineSteps.length} steps · Omit <code className="font-mono">data/</code> in Role paths; add <code className="font-mono">/data/</code> in KV v2 job templates</>,
            )}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <Link
            to={targetVaultId ? `/vault?id=${targetVaultId}&tab=manage` : '/vault'}
            className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
          >
            <span>{tr('Vault 密钥', 'Vault Secrets')}</span>
            <ArrowUpRight className="h-3 w-3" />
          </Link>
          <Link
            to={readyNomad ? `/jobs?cluster_id=${readyNomad.id}` : '/jobs'}
            className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
          >
            <span>{tr('Job 中心', 'Job Center')}</span>
            <ArrowUpRight className="h-3 w-3" />
          </Link>
          <button
            type="button"
            onClick={() => setGuideExpanded(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1 font-medium text-slate-600 hover:border-indigo-300 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          >
            <span>{tr('展开 6 步指南', 'Show 6-Step Guide')}</span>
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="rounded-2xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50/70 via-white to-white p-5 text-sm dark:border-indigo-500/30 dark:from-indigo-950/35 dark:via-slate-900 dark:to-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-semibold text-slate-900 dark:text-slate-100">{tr('联动上手 6 步通关路线', '6-Step Integration Setup Guide')}</h2>
            <Badge tone={isApplied ? 'green' : 'blue'}>{doneCount} / {pipelineSteps.length}</Badge>
          </div>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {tr(
              <>照着顺序完成每一步。小提醒：<strong>Role 里填路径不写 data/，Job 模板里读 KV v2 必须多写一层 /data/</strong>。</>,
              <>Follow each step in order. Tip: <strong>omit data/ in Role paths, and include /data/ inside KV v2 Job templates</strong>.</>,
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {selected && isAdmin && !selected.roles?.length && (
            <Button size="sm" variant="primary" onClick={openAddRole}>
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('添加第一个 Role', 'Add First Role')}</span>
            </Button>
          )}
          {selected && isAdmin && needsApply && (
            <Button size="sm" variant="primary" loading={applying} disabled={applyPending || deletePending} onClick={() => void applyIntegration()}>
              {applyPending ? tr('正在应用…', 'Applying...') : tr('立即应用联动', 'Apply Integration')}
            </Button>
          )}
          {isApplied && (
            <button
              type="button"
              onClick={() => setGuideExpanded(false)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:border-indigo-300 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            >
              <span>{tr('收起指南', 'Collapse Guide')}</span>
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {pipelineSteps.map((st) => (
          <div
            key={st.num}
            className={`flex flex-col justify-between rounded-xl border p-3.5 text-xs transition ${
              st.done
                ? 'border-emerald-200 bg-emerald-50/40 dark:border-emerald-500/30 dark:bg-emerald-950/20'
                : 'border-slate-200/90 bg-white/80 dark:border-slate-800 dark:bg-slate-950/40'
            }`}
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-800 dark:text-slate-100">
                  {st.num}. {st.title}
                </span>
                {st.done && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />}
              </div>
              <p className="mt-1.5 leading-5 text-slate-500 dark:text-slate-400">{st.desc}</p>
            </div>
            {st.cta && (
              <Link
                to={st.cta.to}
                className="mt-2.5 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
              >
                <span>{st.cta.label}</span>
                <ArrowRight className="h-3 w-3" />
              </Link>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
