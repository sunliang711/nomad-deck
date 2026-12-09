import { Search, ShieldCheck, Trash2 } from 'lucide-react';
import { deleteJobTemplate } from '../../api/jobs.ts';
import { Button, Card, EmptyState } from '../../components/UI';
import type { JobCenterPageState } from './useJobCenterPage';

/** Saved custom job templates. */
export function CustomTemplatesCard({ v }: { v: JobCenterPageState }) {
  const { templates, searchQuery, setSearchQuery, setPreviewTarget, setErr, toast, askConfirm, loadClusters, filteredTemplates, loadDraftIntoComposer, isAdmin, tr } = v;
  return (
    <Card
      title={tr(`自定义模板库 (${templates.length})`, `Custom Templates (${templates.length})`)}
      actions={
        templates.length > 0 && (
          <div className="relative w-52">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={tr('筛选模板名称…', 'Filter templates...')}
              className="w-full rounded-lg border border-slate-200 bg-white py-1 pl-8 pr-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
        )
      }
    >
      {templates.length === 0 ? (
        <EmptyState
          title={tr('暂无自定义模板', 'No custom templates')}
          description={tr('在「编排工作台」底部输入模板名称并点击「存为模板」，方便团队一键复用。', 'Enter a template name at the bottom of the Composer and click "Save Template" for reuse.')}
        />
      ) : filteredTemplates.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-400">{tr('没有匹配的模板', 'No matching templates')}</div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs">
          {filteredTemplates.map((t) => (
            <div
              key={t.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/90 bg-slate-50/50 p-3.5 dark:border-slate-800 dark:bg-slate-900/50"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold text-slate-800 dark:text-slate-100">{t.name}</div>
                <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400" title={t.description || ''}>
                  {t.description || tr('自定义 HCL 模板', 'Custom HCL Template')}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  size="sm"
                  onClick={() =>
                    setPreviewTarget({
                      title: t.name,
                      hcl: t.hcl || '',
                      customDescription: t.description || '',
                    })
                  }
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>{tr('体检', 'Check')}</span>
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() =>
                    loadDraftIntoComposer(t.hcl || '', isAdmin ? 'visual' : 'hcl', {
                      customDescription: t.description || '',
                    })
                  }
                >
                  {tr('载入编排', 'Load')}
                </Button>
                {isAdmin && (
                  <button
                    type="button"
                    title={tr('删除模板', 'Delete template')}
                    aria-label={tr(`删除模板 ${t.name}`, `Delete template ${t.name}`)}
                    onClick={async () => {
                      if (
                        !(await askConfirm(tr(`确认删除 Job 模板「${t.name}」吗？`, `Delete job template "${t.name}"?`), {
                          title: tr('删除模板', 'Delete Template'),
                          confirmText: tr('确认删除', 'Delete'),
                          danger: true,
                        }))
                      ) {
                        return;
                      }
                      void deleteJobTemplate(t.id)
                        .then(() => {
                          toast.success(tr(`已删除模板 ${t.name}`, `Deleted template ${t.name}`));
                          return loadClusters();
                        })
                        .catch((ex) => setErr(ex.message));
                    }}
                    className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
