import { Activity, KeyRound } from 'lucide-react';
import { getBlueprintDesc } from '../../lib/jobBlueprints';
import { Badge, Button, Card, ErrorAlert, LoadingState, Modal, Select } from '../../components/ui';
import { JobPreflightPanel } from './JobPreflightPanel';
import { JobUsagePanel } from './JobUsagePanel';
import { VaultKVQuickFixModal } from './VaultKVQuickFixModal';
import { VaultRoleQuickFixModal } from './VaultRoleQuickFixModal';
import { useJobComposer, type JobComposerPanelProps } from './useJobComposer';
import { ComposeImportModal } from './ComposeImportModal';
import { ComposerActionBar } from './ComposerActionBar';
import { ComposerEditor } from './ComposerEditor';
import { ComposerPlanPreview } from './ComposerPlanPreview';
import { ComposerRevisions } from './ComposerRevisions';
import { ComposerToolbar } from './ComposerToolbar';
import { VaultSecretWizardModal } from './VaultSecretWizardModal';

/** Composer for one job draft: edit, validate, plan and apply. */
export function JobComposerPanel(props: JobComposerPanelProps) {
  const c = useJobComposer(props);
  const { namespace, setNamespace, err, setErr, sourceError, setSourceAttempt, applying, editMode, hcl, modeBusy, setShowCompose, validationWarnings, preflightErrors, preflightChecks, preflightLoading, preflightCheckErr, selectedJobId, activeCustomTemplateDesc, roleFixAction, setRoleFixAction, kvFixAction, setKvFixAction, setShowVaultWizard, clusterId, selectedCluster, needsDeployment, effectiveBuilderNamespace, clearPlan, runLivePreflight, handleFixAction, handleFixCompleted, namespaceOptions, activeSample, draft, onViewRuntime, isAdmin, locale, tr } = c;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex min-w-0 items-center gap-2 text-slate-600 dark:text-slate-300"><span className="truncate font-semibold">{selectedCluster?.name || draft.clusterName}</span><Badge tone={selectedJobId ? 'blue' : 'neutral'}>{selectedJobId ? tr('编辑已有 Job', 'Edit existing Job') : tr('新建任务草稿', 'New job draft')}</Badge></div>
        <div className="w-52"><Select label={tr('命名空间', 'Namespace')} size="sm" value={namespace} disabled={applying || modeBusy} onChange={(event) => { setNamespace(event.target.value); clearPlan(); }}>{namespaceOptions.map((ns) => <option key={ns} value={ns}>{ns}</option>)}</Select></div>
      </div>
      <ErrorAlert message={err} onClose={() => setErr('')} />
      <ErrorAlert message={sourceError} />
      {!draft.sourceLoaded ? (
        sourceError ? <Button onClick={() => setSourceAttempt((previous) => previous + 1)}>{tr('重新加载 Job', 'Retry loading Job')}</Button> : <LoadingState label={tr('正在读取 Job 配置…', 'Loading Job definition...')} />
      ) : (
        <Card
          className="min-w-0"
          title={
            <div className="flex flex-wrap items-center gap-2">
              <span>{tr('编排工作台', 'Job Composer')}</span>
              <Badge tone={selectedJobId ? 'blue' : 'neutral'}>
                {selectedJobId ? tr(`编辑运行中任务：${selectedJobId}`, `Editing job: ${selectedJobId}`) : tr('新建任务草稿', 'New job draft')}
              </Badge>
            </div>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {selectedJobId && !needsDeployment && (
                <Button
                  size="sm"
                  onClick={() => {
                    onViewRuntime();
                  }}
                >
                  <Activity className="h-3.5 w-3.5" />
                  <span>{tr(`查看 ${selectedJobId} 运行态`, `View ${selectedJobId} Runtime`)}</span>
                </Button>
              )}
              {isAdmin && (
                <>
                  <Button size="sm" disabled={needsDeployment} onClick={() => setShowVaultWizard(true)}>
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>{tr('插入 Vault 密钥', 'Insert Vault Secret')}</span>
                  </Button>
                  <Button size="sm" onClick={() => setShowCompose(true)}>
                    {tr('Compose 导入', 'Import Compose')}
                  </Button>
                </>
              )}
            </div>
          }
        >
          <div className="space-y-3 text-xs">
            <ComposerToolbar c={c} />

            {activeSample && (
              <p className="rounded-lg bg-slate-50 px-3 py-1.5 text-[11px] text-slate-600 dark:bg-slate-950/50 dark:text-slate-400">
                {tr('当前蓝图：', 'Current blueprint: ')}{getBlueprintDesc(activeSample, locale)}
              </p>
            )}

            <JobPreflightPanel
              checks={preflightChecks}
              loading={preflightLoading}
              error={preflightCheckErr}
              blueprint={activeSample}
              customDescription={activeCustomTemplateDesc}
              clusterName={selectedCluster?.name}
              needsDeployment={needsDeployment}
              isAdmin={isAdmin}
              defaultExpanded={false}
              stickyWhenCollapsed
              onRefresh={() => void runLivePreflight()}
              onFixAction={handleFixAction}
            />

            <JobUsagePanel
              source={hcl}
              clusterId={clusterId}
              namespace={effectiveBuilderNamespace}
              inputType={editMode === 'json' ? 'json' : 'hcl'}
              isAdmin={isAdmin}
            />

            <ComposerEditor c={c} />

            {/* 3-Step Validate -> Plan -> Apply Action Bar */}
            <ComposerActionBar c={c} />

            {preflightErrors.length > 0 && (
              <div
                role="alert"
                className="rounded-xl border border-rose-300 bg-rose-50/90 p-3 text-xs text-rose-950 space-y-1 dark:border-rose-500/40 dark:bg-rose-950/35 dark:text-rose-100"
              >
                <div className="font-semibold">{tr('环境前置检查未通过（当前无法在该集群调度运行）：', 'Preflight checks failed (cannot schedule on this cluster):')}</div>
                {preflightErrors.map((msg, idx) => (
                  <p key={idx} className="leading-5">
                    • {msg}
                  </p>
                ))}
              </div>
            )}

            {validationWarnings.length > 0 && (
              <div
                role="alert"
                className="rounded-xl border border-amber-300 bg-amber-50/90 p-3 text-xs text-amber-950 space-y-1 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100"
              >
                <div className="font-semibold">{tr('校验提醒（含 Nomad-Vault 联动核对）：', 'Validation warnings (including Nomad-Vault checks):')}</div>
                {validationWarnings.map((w, idx) => (
                  <p key={idx} className="leading-5">
                    • {w}
                  </p>
                ))}
              </div>
            )}

            <ComposerPlanPreview c={c} />

            <ComposerRevisions c={c} />
          </div>
        </Card>
      )}
      {/* Docker Compose Import Modal */}
      <ComposeImportModal c={c} />

      {/* Vault Secret Wizard Modal */}
      <VaultSecretWizardModal c={c} />
      <VaultRoleQuickFixModal
        open={Boolean(roleFixAction)}
        action={roleFixAction}
        clusterMode={selectedCluster?.mode}
        onClose={() => setRoleFixAction(null)}
        onFixed={handleFixCompleted}
      />

      <VaultKVQuickFixModal
        open={Boolean(kvFixAction)}
        action={kvFixAction}
        secretHints={activeSample?.secretHints}
        onClose={() => setKvFixAction(null)}
        onFixed={handleFixCompleted}
      />
    </div>
  );
}
