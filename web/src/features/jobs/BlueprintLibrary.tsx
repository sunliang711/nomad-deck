import { BookOpen, LayoutGrid, Search, ShieldCheck } from 'lucide-react';
import { Badge, Button, Card, EmptyState } from '../../components/ui';
import { getBlueprintDesc, getBlueprintLabel, getBlueprintRequires, getBlueprintTags, STARTER_SAMPLES } from '../../lib/jobBlueprints';
import type { JobCenterPageState } from './useJobCenterPage';

/** Built-in job blueprints. */
export function BlueprintLibrary({ v }: { v: JobCenterPageState }) {
  const { blueprintQuery, setBlueprintQuery, setPreviewTarget, filteredBlueprints, loadDraftIntoComposer, isAdmin, locale, tr } = v;
  return (
    <Card
      title={tr(`内置场景蓝图 (${STARTER_SAMPLES.length})`, `Starter Blueprints (${STARTER_SAMPLES.length})`)}
      description={tr('点击即可载入可视化编排工作台，快速修改镜像、端口、资源与 Vault 密钥并运行', 'Click to load into Visual Composer to customize image, ports, resources, and Vault secrets')}
    >
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            aria-label={tr('搜索内置蓝图', 'Search starter blueprints')}
            placeholder={tr('搜索名称、用途或标签，如 Vault、网关…', 'Search names, descriptions or tags...')}
            value={blueprintQuery}
            onChange={(e) => setBlueprintQuery(e.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </div>
        <span role="status" className="text-xs text-slate-500 dark:text-slate-400">
          {tr(`${filteredBlueprints.length} / ${STARTER_SAMPLES.length} 个蓝图`, `${filteredBlueprints.length} / ${STARTER_SAMPLES.length} blueprints`)}
        </span>
      </div>
      {filteredBlueprints.length === 0 && (
        <EmptyState
          title={tr('没有匹配的蓝图', 'No matching blueprints')}
          description={tr('尝试其他名称、用途或 Docker、Vault 等标签。', 'Try another name, description or a tag such as Docker or Vault.')}
          action={<Button size="sm" onClick={() => setBlueprintQuery('')}>{tr('清除筛选', 'Clear search')}</Button>}
        />
      )}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 text-xs">
        {filteredBlueprints.map((s) => {
          const reqs = getBlueprintRequires(s, locale);
          return (
            <div
              key={s.id}
              className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200/90 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-950/40"
            >
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-sm text-slate-900 dark:text-slate-100">{getBlueprintLabel(s, locale)}</span>
                  <div className="flex flex-wrap gap-1">
                    {getBlueprintTags(s, locale).map((tag) => (
                      <Badge key={tag} tone={tag === 'Vault' || tag === 'Consul' ? 'green' : tag === 'Docker' ? 'blue' : 'neutral'}>
                        {tag}
                      </Badge>
                    ))}
                  </div>
                </div>
                <p className="leading-5 text-slate-500 dark:text-slate-400">{getBlueprintDesc(s, locale)}</p>
                {reqs.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <span className="text-[11px] text-slate-400 dark:text-slate-500">{tr('前置：', 'Requires:')}</span>
                    {reqs.map((req, idx) => (
                      <span
                        key={idx}
                        className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                          req.kind === 'vault' || req.kind === 'consul'
                            ? 'border-emerald-200 bg-emerald-50/80 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                            : req.kind === 'port'
                              ? 'border-amber-200 bg-amber-50/80 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300'
                              : req.kind === 'driver'
                                ? 'border-indigo-200 bg-indigo-50/70 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300'
                                : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                        }`}
                      >
                        {req.label}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-3 dark:border-slate-800">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => loadDraftIntoComposer(s.hcl, isAdmin ? 'visual' : 'hcl', { blueprintId: s.id })}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                  <span>{tr('可视化编排', 'Visual Builder')}</span>
                </Button>
                <Button size="sm" onClick={() => loadDraftIntoComposer(s.hcl, 'hcl', { blueprintId: s.id })}>
                  {tr('HCL 源码', 'Edit HCL')}
                </Button>
                <Button
                  size="sm"
                  onClick={() =>
                    setPreviewTarget({
                      title: getBlueprintLabel(s, locale),
                      hcl: s.hcl,
                      blueprint: s,
                    })
                  }
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>{tr('前置体检', 'Preflight')}</span>
                </Button>
                <Button
                  size="sm"
                  onClick={() => setPreviewTarget({ title: getBlueprintLabel(s, locale), hcl: s.hcl, blueprint: s, connectionGuide: true })}
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>{tr('连接与使用', 'Connect & Use')}</span>
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
