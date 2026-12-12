import { lazy } from 'react';
import { Boxes, Download, FilePlus2, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button, Card, EmptyState, ErrorAlert, LoadingState, Modal, PageHeader } from '../../components/ui';
import { JobExportModal } from './JobExportModal';
import { JobRelationsModal } from './JobRelationsModal';
import { DeferredContent } from '../../components/DeferredContent';
import { VaultKVQuickFixModal } from './VaultKVQuickFixModal';
import { VaultRoleQuickFixModal } from './VaultRoleQuickFixModal';
import { useJobCenterPage } from './useJobCenterPage';
import { BlueprintLibrary } from './BlueprintLibrary';
import { CustomTemplatesCard } from './CustomTemplatesCard';
import { JobCenterToolbar } from './JobCenterToolbar';
import { JobListFilters } from './JobListFilters';
import { JobListTable } from './JobListTable';
import { TemplatePreviewModal } from './TemplatePreviewModal';

const JobRuntimePanel = lazy(() => import('./JobRuntimePanel').then((module) => ({ default: module.JobRuntimePanel })));

export function JobCenterPage() {
  const v = useJobCenterPage();
  const { clusters, clusterId, namespace, templates, exportScope, setExportScope, previewTarget, roleFixAction, setRoleFixAction, kvFixAction, setKvFixAction, err, setErr, loadingClusters, pageTab, inspectingJob, setInspectingJob, jobs, relationsTarget, setRelationsTarget, setRelationFocusKey, effectiveBuilderNamespace, formatDependentImpactWarning, selectedCluster, needsDeployment, loadClusters, loadJobs, handleFixCompleted, loadJobForEdit, startFreshDraft, isAdmin, tr } = v;

  if (loadingClusters) return <LoadingState label={tr('正在加载 Job 工作区…', 'Loading Job workspace...')} />;

  if (!clusters.length) {
    return (
      <div className="space-y-5">
        <PageHeader title={tr('Nomad Job 中心', 'Nomad Job Center')} subtitle={tr('统一管理工作负载运行态、可视化编排、日志终端与模板复用', 'Manage workload runtime, visual composer, logs/exec, and reusable blueprints')} />
        <ErrorAlert message={err} onClose={() => setErr('')} />
        <Card>
          <EmptyState
            icon={<Boxes className="h-6 w-6" />}
            title={tr('先搭建一个 Nomad 集群', 'Set up a Nomad cluster first')}
            description={tr('Job 需要在 Nomad Client 上运行。集群部署完成后，即可在这里可视化编排并运行第一个任务。', 'Jobs run on Nomad Clients. Once a cluster is deployed, you can visually compose and run your first job here.')}
            action={
              <Link to="/nomad" className="primary-button">
                {tr('前往 Nomad 集群', 'Go to Nomad Clusters')}
              </Link>
            }
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('Nomad Job 中心', 'Nomad Job Center')}
        subtitle={tr('一站式完成工作负载运行监控、日志终端排障、可视化编排与模板复用', 'Unified workload runtime monitoring, live logs & shell exec, visual composer, and templates')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => {
                void loadClusters();
                void loadJobs();
              }}
            >
              <RefreshCw className="h-4 w-4" />
              <span>{tr('刷新', 'Refresh')}</span>
            </Button>
            {isAdmin && clusterId && (
              <>
                <Button
                  disabled={!selectedCluster || needsDeployment}
                  onClick={() => setExportScope({
                    clusterId,
                    clusterName: selectedCluster.name,
                    namespace,
                  })}
                >
                  <Download className="h-4 w-4" />
                  <span>{tr('导出 HCL', 'Export HCL')}</span>
                </Button>
                <Button variant="primary" onClick={startFreshDraft}>
                  <FilePlus2 className="h-4 w-4" />
                  <span>{tr('新建任务', 'New Job')}</span>
                </Button>
              </>
            )}
          </div>
        }
      />

      {/* Cluster + Namespace + 3-Tab Switcher */}
      <JobCenterToolbar v={v} />

      <ErrorAlert message={err} onClose={() => setErr('')} />

      {needsDeployment && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200"
        >
          <p>{tr(`「${selectedCluster.name}」尚未部署。可以先编写配置，部署完成后再校验和运行。`, `"${selectedCluster.name}" is not deployed yet. You can draft configs now and validate or apply once deployed.`)}</p>
          <Link to={`/nomad?id=${clusterId}`} className="primary-button">
            {tr('前往部署集群', 'Deploy Cluster')}
          </Link>
        </div>
      )}

      {/* TAB 1: RUNTIME JOBS LIST OR INLINE RUNTIME PANEL */}
      {pageTab === 'list' &&
        (inspectingJob ? (
          <DeferredContent>
          <JobRuntimePanel
            key={`${clusterId}:${inspectingJob.namespace}:${inspectingJob.id}`}
            clusterId={clusterId}
            job={inspectingJob}
            onBack={() => {
              setInspectingJob(null);
              void loadJobs();
            }}
            onEdit={(j) => void loadJobForEdit(j)}
            getImpactWarning={() => {
              const match = jobs.find(
                (item) => item.id === inspectingJob.id && (item.namespace || effectiveBuilderNamespace) === (inspectingJob.namespace || effectiveBuilderNamespace),
              );
              return match ? formatDependentImpactWarning([match]) : '';
            }}
            onChanged={() => void loadJobs()}
            onDeleted={() => {
              setInspectingJob(null);
              void loadJobs();
            }}
          />
          </DeferredContent>
        ) : (
          <div className="space-y-4">
            <JobListFilters v={v} />

            <JobListTable v={v} />
          </div>
        ))}

      {/* TAB 3: BLUEPRINTS & CUSTOM TEMPLATES */}
      {pageTab === 'templates' && (
        <div className="space-y-5">
          <BlueprintLibrary v={v} />

          <CustomTemplatesCard v={v} />
        </div>
      )}

      {isAdmin && exportScope && <JobExportModal scope={exportScope} onClose={() => setExportScope(null)} />}

      <JobRelationsModal
        open={Boolean(relationsTarget)}
        clusterId={clusterId}
        job={relationsTarget}
        allJobs={jobs}
        defaultNamespace={effectiveBuilderNamespace}
        showNamespace={namespace === '*'}
        isAdmin={isAdmin}
        onClose={() => setRelationsTarget(null)}
        onChanged={loadJobs}
        onInspectJob={(target) => setInspectingJob(target)}
        onFocusChain={(key) => setRelationFocusKey(key)}
      />

      {/* Template Library Live Preflight Preview Modal */}
      <TemplatePreviewModal v={v} />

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
        secretHints={previewTarget?.blueprint?.secretHints}
        onClose={() => setKvFixAction(null)}
        onFixed={handleFixCompleted}
      />
    </div>
  );
}
