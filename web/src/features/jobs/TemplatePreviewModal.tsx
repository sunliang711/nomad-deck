import { LayoutGrid } from 'lucide-react';
import { Button, Modal } from '../../components/UI';
import { JobPreflightPanel } from '../../components/JobPreflightPanel';
import { JobUsagePanel } from './JobUsagePanel';
import { getBlueprintDesc } from '../../lib/jobBlueprints';
import type { JobCenterPageState } from './useJobCenterPage';

/** Template preview with live preflight checks. */
export function TemplatePreviewModal({ v }: { v: JobCenterPageState }) {
  const { clusterId, namespace, previewTarget, setPreviewTarget, previewChecks, previewLoading, previewErr, selectedCluster, needsDeployment, effectiveBuilderNamespace, runPreviewPreflight, handleFixAction, loadDraftIntoComposer, isAdmin, locale, tr } = v;
  return (
    <Modal
      open={Boolean(previewTarget)}
      title={
        previewTarget
          ? tr(`模板指引 · ${previewTarget.title}`, `Template Guide · ${previewTarget.title}`)
          : ''
      }
      onClose={() => setPreviewTarget(null)}
      wide
    >
      {previewTarget && (
        <div className="space-y-4 text-xs">
          {previewTarget.blueprint && (
            <p className="leading-5 text-slate-600 dark:text-slate-300">
              {getBlueprintDesc(previewTarget.blueprint, locale)}
            </p>
          )}
          <JobPreflightPanel
            checks={previewChecks}
            loading={previewLoading}
            error={previewErr}
            blueprint={previewTarget.blueprint}
            customDescription={previewTarget.customDescription}
            clusterName={selectedCluster?.name}
            needsDeployment={needsDeployment}
            isAdmin={isAdmin}
            defaultExpanded={!previewTarget.connectionGuide}
            onRefresh={() => void runPreviewPreflight(previewTarget)}
            onFixAction={handleFixAction}
          />
          <JobUsagePanel
            source={previewTarget.hcl}
            clusterId={clusterId}
            namespace={effectiveBuilderNamespace}
            isAdmin={isAdmin}
            defaultExpanded={previewTarget.connectionGuide}
          />
          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200/70 pt-3 dark:border-slate-800">
            <Button size="sm" onClick={() => setPreviewTarget(null)}>
              {tr('关闭', 'Close')}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                const target = previewTarget;
                setPreviewTarget(null);
                loadDraftIntoComposer(target.hcl, 'hcl', {
                  blueprintId: target.blueprint?.id,
                  customDescription: target.customDescription,
                });
              }}
            >
              {tr('载入 HCL 源码', 'Load HCL')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                const target = previewTarget;
                setPreviewTarget(null);
                loadDraftIntoComposer(target.hcl, isAdmin ? 'visual' : 'hcl', {
                  blueprintId: target.blueprint?.id,
                  customDescription: target.customDescription,
                });
              }}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>{tr('载入可视化编排', 'Load in Visual Builder')}</span>
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
