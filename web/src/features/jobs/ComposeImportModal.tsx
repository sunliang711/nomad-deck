import { convertCompose } from '../../api/jobs.ts';
import { Button, Modal } from '../../components/ui';
import { CodeEditor } from '../../components/CodeEditor';
import type { JobComposerState } from './useJobComposer';

/** Import a Docker Compose file as HCL. */
export function ComposeImportModal({ c }: { c: JobComposerState }) {
  const { setErr, hcl, composeText, setComposeText, showCompose, setShowCompose, toast, clusterId, loadDraftIntoComposer, isAdmin, tr } = c;
  return (
    <Modal open={showCompose} title={tr('导入 Docker Compose 转 HCL', 'Import Docker Compose to HCL')} onClose={() => setShowCompose(false)} wide>
      <div className="space-y-3 text-xs">
        <CodeEditor value={composeText} onChange={setComposeText} height="260px" />
        <div className="flex justify-end gap-2">
          <Button onClick={() => setShowCompose(false)}>{tr('取消', 'Cancel')}</Button>
          <Button
            variant="primary"
            onClick={() =>
              void convertCompose(clusterId, composeText)
                .then((r) => {
                  if (r.hcl) loadDraftIntoComposer(r.hcl, isAdmin ? 'visual' : 'hcl');
                  setShowCompose(false);
                  toast.success(tr('已转换为 Nomad HCL 并载入编排工作台', 'Converted to Nomad HCL and loaded into composer'));
                })
                .catch((ex) => setErr(ex.message))
            }
          >
            {tr('转换并载入工作台', 'Convert & Load')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
