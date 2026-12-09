import { CodeEditor } from '../../components/CodeEditor';
import { VisualJobBuilder } from './builder/VisualJobBuilder';
import type { JobComposerState } from './useJobComposer';

/** Visual builder, HCL or JSON editor for the draft. */
export function ComposerEditor({ c }: { c: JobComposerState }) {
  const { editMode, hcl, setHcl, setVisualReady, modeBusy, clusterId, visualRef, needsDeployment, clearPlan, validateJob, draft, updateDraft, isAdmin, tr } = c;
  return (
    <>
                {editMode === 'visual' ? (
                  <VisualJobBuilder
                    ref={visualRef}
                    clusterId={clusterId}
                    source={hcl}
                    initialDocument={draft.visualDocument}
                    onDocumentChange={(document) => updateDraft(draft.id, { visualDocument: document })}
                    readOnly={!isAdmin}
                    onSourceChange={(value) => {
                      setHcl(value);
                      clearPlan();
                    }}
                    onValidityChange={(valid) => {
                      setVisualReady(valid);
                      if (!valid) clearPlan();
                    }}
                  />
                ) : (
                  <CodeEditor
                    label={editMode === 'hcl' ? tr('原生 HCL 编辑器', 'Native HCL editor') : tr('JSON 编辑器', 'JSON editor')}
                    value={hcl}
                    onChange={(value) => {
                      updateDraft(draft.id, { source: value, visualDocument: undefined });
                      clearPlan();
                    }}
                    readOnly={!isAdmin}
                    height="480px"
                    allowVim
                    onVimSave={() => {
                      if (isAdmin && !needsDeployment && !modeBusy) {
                        void validateJob();
                      }
                    }}
                  />
                )}
    </>
  );
}
