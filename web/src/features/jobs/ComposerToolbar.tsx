import { getBlueprintLabel, STARTER_SAMPLES } from '../../lib/jobBlueprints';
import { SectionTabs, Select } from '../../components/ui';
import type { JobComposerState } from './useJobComposer';

/** Editor mode switch, samples and import actions. */
export function ComposerToolbar({ c }: { c: JobComposerState }) {
  const { editMode, hcl, changeMode, activeSample, loadDraftIntoComposer, active, isAdmin, locale, tr } = c;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5">
      <SectionTabs
        variant="underline"
        tabs={[
          ...(isAdmin ? [{ id: 'visual', label: tr('可视化编排', 'Visual Builder'), title: tr('所见即所得的卡片式表单 + 高级结构树 + 实时 HCL 分栏预览', 'WYSIWYG card forms + advanced AST tree + live HCL preview') }] : []),
          { id: 'hcl', label: tr('原生 HCL', 'Native HCL'), title: tr('Nomad 原生 HashiCorp Configuration Language 声明式任务定义', 'Native Nomad HashiCorp Configuration Language job spec') },
          { id: 'json', label: tr('JSON 定义', 'JSON Spec') },
        ]}
        active={editMode}
        onChange={(m) => {
          void changeMode(m as 'hcl' | 'visual' | 'json');
        }}
      />
      {isAdmin && (
        <div className="flex items-center gap-2">
          <span className="text-slate-400 dark:text-slate-500 shrink-0">{tr('快速载入蓝图', 'Load Blueprint')}</span>
          <div className="w-48">
            <Select
              aria-label={tr('选择入门示例', 'Select starter blueprint')}
              size="sm"
              value={activeSample?.id || ''}
              onChange={(e) => {
                const found = STARTER_SAMPLES.find((s) => s.id === e.target.value);
                if (!found) return;
                loadDraftIntoComposer(found.hcl, undefined, { blueprintId: found.id });
              }}
            >
              <option value="">{tr('选择场景示例…', 'Select a blueprint...')}</option>
              {STARTER_SAMPLES.map((s) => (
                <option key={s.id} value={s.id}>
                  {getBlueprintLabel(s, locale)}
                </option>
              ))}
            </Select>
          </div>
        </div>
      )}
    </div>
  );
}
