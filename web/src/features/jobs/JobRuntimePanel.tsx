import { lazy } from 'react';
import { Card, ErrorAlert, LoadingState, Modal } from '../../components/ui';
import { Drawer } from '../../components/Drawer';
import { DeferredContent } from '../../components/DeferredContent';
import { useJobRuntime, type JobRuntimePanelProps } from './useJobRuntime';
import { AllocationDrawer } from './AllocationDrawer';
import { JobAllocationsCard } from './JobAllocationsCard';
import { JobDeploymentsCard } from './JobDeploymentsCard';
import { JobGroupSummary } from './JobGroupSummary';
import { JobHistoryCards } from './JobHistoryCards';
import { JobRuntimeHeader } from './JobRuntimeHeader';

export type { JobRuntimeRef } from './useJobRuntime';

const TerminalModal = lazy(() => import('../../components/TerminalModal').then((module) => ({ default: module.TerminalModal })));

/** Runtime view of one job: groups, deployments, allocations, history and the allocation drawer. */
export function JobRuntimePanel(props: JobRuntimePanelProps) {
  const r = useJobRuntime(props);
  const { selectedJob, jobSummary, err, setErr, selectedAlloc, filePreview, setFilePreview, terminal, setTerminal, tr, clusterId } = r;

  return (
    <div className="space-y-4">
      {/* Top Breadcrumb & Quick Actions */}
      <JobRuntimeHeader r={r} />

      <ErrorAlert message={err} onClose={() => setErr('')} />

      {!jobSummary ? (
        <Card>
          <LoadingState label={tr(`正在加载 Job ${selectedJob.id} 运行态…`, `Loading runtime for Job ${selectedJob.id}...`)} />
        </Card>
      ) : (
        <div className="space-y-4">
          {/* Task Group Summary & Inline Scale Cards */}
          <JobGroupSummary r={r} />

          <JobDeploymentsCard r={r} />

          <JobAllocationsCard r={r} />

          <JobHistoryCards r={r} />
        </div>
      )}

      {/* Allocation Inspection Drawer */}
      {selectedAlloc && (
        <AllocationDrawer r={r} />
      )}

      <Modal open={Boolean(filePreview)} title={tr(`文件预览：${filePreview?.path}`, `File Preview: ${filePreview?.path}`)} onClose={() => setFilePreview(null)} wide>
        <pre className="max-h-96 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-xs text-slate-100 whitespace-pre-wrap">
          {filePreview?.text}
        </pre>
      </Modal>

      {terminal && <DeferredContent><TerminalModal
        open={Boolean(terminal)}
        onClose={() => setTerminal(null)}
        clusterId={clusterId}
        allocId={terminal?.allocId || ''}
        task={terminal?.task || ''}
        action={terminal?.action}
      /></DeferredContent>}
    </div>
  );
}
