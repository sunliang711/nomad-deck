import { forwardRef } from 'react';
import { Boxes, Code2, Container, Eye, EyeOff, Layers, LayoutGrid, Plus, SlidersHorizontal, SquareTerminal, TreePine, Undo2, Redo2 } from 'lucide-react';
import { nodeAt, type NodePath } from '../../../lib/hclBuilder';
import { addReadyGroup, addTopLevelVariable, findChildBlock, getAttrExpr, listChildBlocks, listGroupPorts, parseLiteralNumber, parseLiteralString } from '../../../lib/hclVisualModel';
import { Button, ErrorAlert, Modal, Switch } from '../../../components/ui';
import { CodeEditor } from '../../../components/CodeEditor';
import { HostVolumeCreateModal } from '../../../components/HostVolumeCreateModal';
import { BuilderQuickAddDialog } from './BuilderQuickAddDialog';
import { type VisualJobBuilderHandle, type VisualJobBuilderProps, samePath } from './builderConstants';
import { type BuilderContext, type ReadyBuilderState } from './builderContext';
import { createBuilderWorkspace } from './builderWorkspace';
import { useVisualJobBuilder } from './useVisualJobBuilder';
import { renderVariableForm as renderVariableFormFn } from './renderVariableForm';
import { renderJobForm as renderJobFormFn } from './renderJobForm';
import { renderGroupForm as renderGroupFormFn } from './renderGroupForm';
import { renderServiceCards as renderServiceCardsFn } from './renderServiceCards';
import { renderTaskForm as renderTaskFormFn } from './renderTaskForm';
import { renderTreeWorkspace as renderTreeWorkspaceFn } from './renderTreeWorkspace';

const VisualJobBuilderView = forwardRef<VisualJobBuilderHandle, VisualJobBuilderProps>(function VisualJobBuilder(props, ref) {
  const s = useVisualJobBuilder(props, ref);
  const { document, schema, error, source, tr } = s;

  if (!document || !schema) {
    return (
      <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/40">
        <ErrorAlert message={error} />
        <p className="text-xs text-slate-500">
          {error ? tr('原始内容保持不变，可切换回「原生 HCL」修正语法后再切回可视化编排。', 'Original source preserved; fix syntax in "Native HCL" and switch back.') : tr('正在解析 HCL 结构…', 'Parsing HCL AST...')}
        </p>
      </div>
    );
  }

  const ready: ReadyBuilderState = { ...s, document, schema };
  const b: BuilderContext = {
    ...ready,
    ...createBuilderWorkspace(ready),
    renderVariableForm: (vPath: NodePath) => renderVariableFormFn(b, vPath),
    renderJobForm: (jPath: NodePath) => renderJobFormFn(b, jPath),
    renderGroupForm: (gPath: NodePath) => renderGroupFormFn(b, gPath),
    renderServiceCards: (services: ReturnType<typeof listChildBlocks>, ports: ReturnType<typeof listGroupPorts>, emptyText: string) => renderServiceCardsFn(b, services, ports, emptyText),
    renderTaskForm: (tPath: NodePath, gPath: NodePath) => renderTaskFormFn(b, tPath, gPath),
    renderTreeWorkspace: () => renderTreeWorkspaceFn(b),
  };
  const { viewMode, setViewMode, showPreview, setShowPreview, widePreview, quickAdd, setQuickAdd, diagnostics, setError, rendering, liveHcl, undo, redo, createHostVol, setCreateHostVol, updateHostVolumes, formPanelRef, refreshBuilderOptions, commit, navigateHistory, jobPath, variables, groups, clusterId, readOnly, jumpToTreePath, selectInForm, formTarget, copyPreviewButton, saveQuickAdd, revealDiagnostic, topLevelExtras, renderVariableForm, renderJobForm, renderGroupForm, renderTaskForm, renderTreeWorkspace } = b;

  const hasErrors = diagnostics.some((issue) => issue.severity === 'error');

  return (
    <div className="space-y-3">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/90 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/50">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => setViewMode('form')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                viewMode === 'form'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>{tr('积木表单', 'Visual Forms')}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('tree')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                viewMode === 'tree'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              <TreePine className="h-3.5 w-3.5" />
              <span>{tr('高级结构树', 'AST Tree')}</span>
            </button>
          </div>
          <span
            aria-live="polite"
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
              rendering
                ? 'bg-slate-200/70 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                : hasErrors
                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200'
                  : 'bg-emerald-100/80 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full bg-current ${rendering ? 'animate-pulse' : ''}`} />
            {rendering ? tr('同步 HCL 中…', 'Syncing HCL...') : hasErrors ? tr(`待完善 (${diagnostics.length})`, `Incomplete (${diagnostics.length})`) : tr('HCL 结构通过', 'HCL Structure Valid')}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" disabled={readOnly || !undo.length} onClick={() => navigateHistory(true)} title={tr('撤销上一步修改', 'Undo last edit')}>
            <Undo2 className="h-3.5 w-3.5" />
            <span>{tr('撤销', 'Undo')}</span>
          </Button>
          <Button size="sm" disabled={readOnly || !redo.length} onClick={() => navigateHistory(false)} title={tr('重做修改', 'Redo edit')}>
            <Redo2 className="h-3.5 w-3.5" />
            <span>{tr('重做', 'Redo')}</span>
          </Button>
          <Button
            size="sm"
            variant={showPreview ? 'primary' : 'secondary'}
            onClick={() => setShowPreview((v) => !v)}
          >
            {showPreview ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            <span>{showPreview ? tr('隐藏 HCL 预览', 'Hide HCL Preview') : tr('实时 HCL 预览', 'Live HCL Preview')}</span>
          </Button>
        </div>
      </div>

      <ErrorAlert message={error} onClose={() => setError('')} />

      {diagnostics.length > 0 && (
        <div
          role="status"
          className="max-h-32 space-y-1 overflow-auto rounded-xl border border-amber-200 bg-amber-50/90 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200"
        >
          {diagnostics.map((issue, i) => (
            <button
              key={i}
              type="button"
              className="block w-full text-left hover:underline"
              onClick={() => revealDiagnostic(issue)}
            >
              • {issue.message}
            </button>
          ))}
        </div>
      )}

      {/* Main Canvas + Optional Sticky Live HCL Split Pane */}
      <div className={`grid gap-4 items-start ${showPreview && widePreview ? 'grid-cols-[minmax(0,1fr)_minmax(300px,30%)]' : 'grid-cols-1'}`}>
        <div className="@container min-w-0">
          {viewMode === 'tree' ? (
            renderTreeWorkspace()
          ) : !jobPath ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center space-y-2 dark:border-slate-700 dark:bg-slate-900">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{tr('当前文档中未检测到 job 块', 'No job block found in current document')}</p>
              <p className="text-xs text-slate-500">{tr('可切换至「高级结构树」或「原生 HCL」查看完整文档内容。', 'Switch to "AST Tree" or "Native HCL" to view the full document.')}</p>
              <Button size="sm" onClick={() => setViewMode('tree')}>
                {tr('打开高级结构树', 'Open AST Tree')}
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[clamp(172px,24cqw,220px)_minmax(0,1fr)] items-start">
              {/* Left: Visual Blueprint Navigator */}
              <div className="rounded-xl border border-slate-200/90 bg-slate-50/60 p-3 space-y-2.5 dark:border-slate-800 dark:bg-slate-950/50 lg:sticky lg:top-20">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {tr('任务结构蓝图', 'Job Structure')}
                  </span>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => {
                        const res = addReadyGroup(document, jobPath);
                        commit(res.document, res.path);
                      }}
                      className="inline-flex items-center gap-0.5 text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      <Plus className="h-3 w-3" />
                      <span>{tr('任务组', 'Group')}</span>
                    </button>
                  )}
                </div>

                {/* Job Node */}
                {(() => {
                  const jNode = nodeAt(document, jobPath)!;
                  const jName = jNode.labels?.[0] || 'unnamed';
                  const jType = parseLiteralString(getAttrExpr(document, jobPath, 'type')) || 'service';
                  const active = formTarget.kind === 'job';
                  return (
                    <button
                      type="button"
                      onClick={() => selectInForm(jobPath)}
                      className={`group/blueprint w-full rounded-xl border p-2.5 text-left transition ${
                        active
                          ? 'border-indigo-500 bg-indigo-600 text-white shadow-sm'
                          : 'border-slate-200 bg-white text-slate-800 hover:border-indigo-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100'
                      }`}
                    >
                      <span className="flex items-start gap-1.5 font-mono text-xs font-semibold" title={jName}>
                        <Layers className="mt-px h-3.5 w-3.5 shrink-0" />
                        <span className="line-clamp-2 min-w-0 wrap-anywhere group-focus-visible/blueprint:line-clamp-none">{jName}</span>
                      </span>
                      <span
                        className={`mt-1 ml-5 inline-block max-w-[calc(100%-1.25rem)] wrap-anywhere rounded px-1.5 py-0.5 text-[10px] font-mono ${
                          active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                        }`}
                      >
                        {jType}
                      </span>
                    </button>
                  );
                })()}

                {/* Groups & Nested Tasks */}
                <div className="space-y-2 pl-2 border-l-2 border-slate-200 dark:border-slate-800">
                  {groups.map((grp) => {
                    const grpSelected = formTarget.kind === 'group' && samePath(formTarget.path, grp.path);
                    const grpName = grp.label || 'group';
                    const grpPorts = listGroupPorts(document, grp.path);
                    const grpTasks = listChildBlocks(document, grp.path, 'task');
                    return (
                      <div key={grp.path.join('.')} className="space-y-1.5">
                        <button
                          type="button"
                          aria-pressed={grpSelected}
                          onClick={() => selectInForm(grp.path)}
                          className={`group/blueprint w-full cursor-pointer select-none rounded-xl border p-2.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 ${
                            grpSelected
                              ? 'border-indigo-500 bg-indigo-50 text-indigo-950 shadow-sm dark:border-indigo-400 dark:bg-indigo-500/20 dark:text-indigo-100'
                              : 'border-slate-200/90 bg-white text-slate-700 hover:border-indigo-300 hover:bg-slate-50/70 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800/60'
                          }`}
                        >
                          <span className="flex items-start gap-1.5" title={grpName}>
                            <Boxes className="h-4 w-4 shrink-0 text-sky-500" />
                            <span className="line-clamp-2 min-w-0 wrap-anywhere font-mono text-xs font-semibold group-focus-visible/blueprint:line-clamp-none">{grpName}</span>
                          </span>
                          {grpPorts.length > 0 && (
                            <span className="mt-1.5 flex flex-wrap gap-1">
                              {grpPorts.slice(0, 3).map((p) => (
                                <span
                                  key={p.path.join('.')}
                                  className="min-w-0 wrap-anywhere rounded bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] text-sky-700 dark:bg-sky-500/15 dark:text-sky-300"
                                >
                                  {p.label}
                                  {p.staticPort ? `:${p.staticPort}` : ''}
                                </span>
                              ))}
                            </span>
                          )}
                        </button>

                        {/* Nested tasks */}
                        <div className="space-y-1 pl-2.5 border-l border-slate-200 dark:border-slate-800">
                          {grpTasks.map((tk) => {
                            const tkSelected = formTarget.kind === 'task' && samePath(formTarget.path, tk.path);
                            const taskName = tk.label || 'task';
                            const drv = parseLiteralString(getAttrExpr(document, tk.path, 'driver')) || 'docker';
                            const resBlk = findChildBlock(document, tk.path, 'resources');
                            const cpu = resBlk ? parseLiteralNumber(getAttrExpr(document, resBlk.path, 'cpu')) : undefined;
                            const mem = resBlk ? parseLiteralNumber(getAttrExpr(document, resBlk.path, 'memory')) : undefined;
                            const hasVault = Boolean(findChildBlock(document, tk.path, 'vault'));
                            const isShellDriver = drv === 'exec' || drv === 'raw_exec';
                            return (
                              <button
                                key={tk.path.join('.')}
                                type="button"
                                onClick={() => selectInForm(tk.path)}
                                className={`group/blueprint w-full rounded-lg border px-2.5 py-2 text-left transition ${
                                  tkSelected
                                    ? 'border-indigo-500 bg-indigo-50 text-indigo-950 shadow-sm dark:border-indigo-400 dark:bg-indigo-500/20 dark:text-indigo-100'
                                    : 'border-slate-200/80 bg-white/90 text-slate-700 hover:border-indigo-300 hover:bg-slate-50/70 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-200 dark:hover:bg-slate-800/60'
                                }`}
                              >
                                <span className="flex items-start gap-1.5" title={taskName}>
                                  {isShellDriver ? (
                                    <SquareTerminal className="mt-px h-3.5 w-3.5 shrink-0 text-amber-500" />
                                  ) : (
                                    <Container className="mt-px h-3.5 w-3.5 shrink-0 text-emerald-500" />
                                  )}
                                  <span className="line-clamp-2 min-w-0 wrap-anywhere font-mono text-xs font-medium group-focus-visible/blueprint:line-clamp-none">{taskName}</span>
                                </span>
                                <span className="mt-1 ml-5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                                  <span className="min-w-0 wrap-anywhere font-mono text-slate-400">{drv}</span>
                                  {(cpu || mem) && (
                                    <span className="font-mono">
                                      {cpu ?? '-'}MHz/{mem ?? '-'}M
                                    </span>
                                  )}
                                  {hasVault && (
                                    <span className="rounded bg-emerald-50 px-1 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                                      Vault
                                    </span>
                                  )}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Top-level Variables */}
                <div className="space-y-1.5 pt-1 border-t border-slate-200/80 dark:border-slate-800">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      {tr('输入变量', 'Variables')}
                      {variables.length > 0 ? ` (${variables.length})` : ''}
                    </span>
                    {!readOnly && (
                      <button
                        type="button"
                        onClick={() => {
                          const res = addTopLevelVariable(document);
                          commit(res.document, res.path);
                        }}
                        className="inline-flex items-center gap-0.5 text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        <Plus className="h-3 w-3" />
                        <span>{tr('变量', 'Var')}</span>
                      </button>
                    )}
                  </div>
                  {variables.length === 0 ? (
                    <div className="px-1 text-[11px] text-slate-400">
                      {tr('暂无变量，点击右上角添加', 'No variables yet')}
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {variables.map((v) => {
                        const vSelected = formTarget.kind === 'variable' && samePath(formTarget.path, v.path);
                        const vName = v.label || 'unnamed';
                        const vType = (getAttrExpr(document, v.path, 'type') || '').trim() || 'any';
                        const hasDef = getAttrExpr(document, v.path, 'default') !== undefined;
                        return (
                          <button
                            key={v.path.join('.')}
                            type="button"
                            aria-pressed={vSelected}
                            onClick={() => selectInForm(v.path)}
                            className={`group/blueprint w-full rounded-lg border px-2.5 py-2 text-left transition ${
                              vSelected
                                ? 'border-indigo-500 bg-indigo-50 text-indigo-950 shadow-sm dark:border-indigo-400 dark:bg-indigo-500/20 dark:text-indigo-100'
                                : 'border-slate-200/80 bg-white/90 text-slate-700 hover:border-indigo-300 hover:bg-slate-50/70 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-200 dark:hover:bg-slate-800/60'
                            }`}
                          >
                            <span className="flex items-start gap-1.5" title={vName}>
                              <SlidersHorizontal className="mt-px h-3.5 w-3.5 shrink-0 text-violet-500" />
                              <span className="line-clamp-2 min-w-0 wrap-anywhere font-mono text-xs font-medium group-focus-visible/blueprint:line-clamp-none">
                                {vName}
                              </span>
                            </span>
                            <span className="mt-1 ml-5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400">
                              <span className="font-mono">{vType}</span>
                              {!hasDef && (
                                <span className="rounded bg-amber-50 px-1 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                                  {tr('必填', 'required')}
                                </span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {topLevelExtras.length > 0 && (
                  <button
                    type="button"
                    onClick={() => jumpToTreePath(topLevelExtras[0].path)}
                    className="w-full rounded-lg border border-dashed border-slate-300 px-2.5 py-1.5 text-left text-[11px] text-slate-500 hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:text-slate-400"
                  >
                    {tr(`另含 ${topLevelExtras.length} 个文档级元素（如 locals）→ 结构树查看`, `${topLevelExtras.length} top-level item(s) (e.g. locals) -> AST Tree`)}
                  </button>
                )}
              </div>

              {/* Right: Focused Property Workspace */}
              <div
                ref={formPanelRef}
                className="min-w-0 scroll-mt-20 rounded-xl border border-slate-200/90 bg-slate-50/40 p-4 dark:border-slate-800 dark:bg-slate-950/30"
              >
                {formTarget.kind === 'variable' && renderVariableForm(formTarget.path)}
                {formTarget.kind === 'job' && renderJobForm(formTarget.path)}
                {formTarget.kind === 'group' && renderGroupForm(formTarget.path)}
                {formTarget.kind === 'task' && formTarget.groupPath && renderTaskForm(formTarget.path, formTarget.groupPath)}
              </div>
            </div>
          )}
        </div>

        {/* Sticky Live HCL Preview Pane */}
        {showPreview && widePreview && (
          <div className="sticky top-20 min-w-0 overflow-hidden rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2.5 dark:border-slate-800">
              <div className="flex items-center gap-1.5 min-w-0">
                <Code2 className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                <span className="font-semibold text-xs text-slate-800 dark:text-slate-100 truncate">{tr('实时 HCL 源码', 'Live HCL Source')}</span>
                <span className="font-mono text-[10px] text-slate-400">
                  {tr(`${liveHcl.split('\n').length} 行`, `${liveHcl.split('\n').length} lines`)}
                </span>
              </div>
              {copyPreviewButton}
            </div>
            <div className="p-2.5">
              <CodeEditor value={liveHcl} onChange={() => {}} readOnly height="580px" />
            </div>
            <div className="border-t border-slate-100 px-3.5 py-2 text-[11px] text-slate-400 dark:border-slate-800">
              {tr('修改左侧表单将自动无损同步至此源码，原注释与未展开 HCL 块均保持原样。', 'Form edits sync losslessly here; existing comments and unedited HCL blocks stay intact.')}
            </div>
          </div>
        )}
      </div>

      <Modal
        open={showPreview && !widePreview}
        title={tr('实时 HCL 源码', 'Live HCL Source')}
        onClose={() => setShowPreview(false)}
        size="lg"
        placement="right"
        footer={copyPreviewButton}
      >
        <CodeEditor value={liveHcl} onChange={() => {}} readOnly height="calc(100dvh - 184px)" />
      </Modal>

      {quickAdd && <BuilderQuickAddDialog clusterId={clusterId} form={quickAdd.form} onHostVolumesLoaded={updateHostVolumes} onClose={() => setQuickAdd(null)} onSave={saveQuickAdd} />}

      <HostVolumeCreateModal
        open={Boolean(createHostVol)}
        clusterId={clusterId}
        volumeName={createHostVol?.name || ''}
        defaultReadOnly={Boolean(createHostVol?.readOnly)}
        onClose={() => setCreateHostVol(null)}
        onCreated={refreshBuilderOptions}
      />
    </div>
  );
});

/** Visual editor for a Nomad job: forms for job, groups and tasks, and an HCL tree mode. */
export const VisualJobBuilder = VisualJobBuilderView;
export type { VisualJobBuilderHandle } from './builderConstants';
