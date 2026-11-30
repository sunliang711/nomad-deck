import { useEffect, useId, useRef, useState, type MutableRefObject } from 'react';
import { ChevronRight, FileCode2, Folder, FolderOpen, Info, Plus, Search, Settings2, Trash2, X } from 'lucide-react';
import type { HCLDocument, NodePath } from '../lib/hclBuilder';
import {
  getAttrExpr,
  listChildBlocks,
  parseLiteralBool,
  parseLiteralString,
  unwrapHeredocOrString,
  updateTaskTemplateBlock,
} from '../lib/hclVisualModel';
import { addTemplateFileInDirectory, removeTemplateFile, saveTemplateFile, templateFileGroups, templateFileMount } from '../lib/templateFiles';
import { useI18n } from '../lib/i18n';
import { useToast } from './Toast';
import { Badge, Button, ErrorAlert, Input, Select } from './UI';
import { CodeEditor } from './CodeEditor';

interface Props {
  document: HCLDocument;
  taskPath: NodePath;
  readOnly: boolean;
  onChange: (document: HCLDocument) => void;
  onEditTree: (path: NodePath) => void;
}

function TemplateEditor({ document, taskPath, path, readOnly, onChange, onEditTree, beforeSwitch }: Props & { path: NodePath; beforeSwitch: MutableRefObject<(() => HCLDocument | null) | null> }) {
  const { tr } = useI18n();
  const toast = useToast();
  const destinationExpression = getAttrExpr(document, path, 'destination');
  const destination = parseLiteralString(destinationExpression);
  const mounting = templateFileMount(document, taskPath, path);
  const docker = parseLiteralString(getAttrExpr(document, taskPath, 'driver')) === 'docker';
  const env = parseLiteralBool(getAttrExpr(document, path, 'env')) ?? false;
  const mode = parseLiteralString(getAttrExpr(document, path, 'change_mode')) || 'restart';
  const content = unwrapHeredocOrString(getAttrExpr(document, path, 'data'));
  const [draftDestination, setDraftDestination] = useState(destination || '');
  const [draftTarget, setDraftTarget] = useState(mounting.target);
  const [draftReadOnly, setDraftReadOnly] = useState(mounting.readOnly);
  const [error, setError] = useState('');
  useEffect(() => {
    setDraftDestination(destination || '');
    setDraftTarget(mounting.target);
    setDraftReadOnly(mounting.readOnly);
    setError('');
  }, [destination, mounting.target, mounting.readOnly]);
  const canMount = docker && mounting.editable && !mounting.inherited && !env;
  const dirty = draftDestination !== (destination || '') || (canMount && (draftTarget !== mounting.target || draftReadOnly !== mounting.readOnly));
  const applyPaths = () => {
    if (readOnly || !dirty) return document;
    try {
      const next = saveTemplateFile(document, taskPath, path, {
        destination: draftDestination,
        ...(canMount ? { containerPath: draftTarget, readOnly: draftReadOnly } : {}),
      });
      setError('');
      return next;
    } catch (ex: any) {
      setError(ex.message);
      return null;
    }
  };
  beforeSwitch.current = applyPaths;
  return (
    <div className="min-w-0 space-y-4 p-3 sm:p-4">
      {/* 收起路径设置，让模板正文在常用视图中保持可见。 */}
      <details className="group rounded-xl border border-slate-200 bg-slate-50/60 dark:border-slate-700/70 dark:bg-slate-950/30">
        <summary className="flex cursor-pointer list-none items-center gap-3 rounded-xl p-3 [&::-webkit-details-marker]:hidden">
          <Settings2 className="h-4 w-4 shrink-0 text-slate-400 dark:text-slate-500" />
          <span className="min-w-0 flex-1 space-y-1">
            <span className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200">
              {tr('路径与挂载', 'Paths & mounts')}
              {dirty && <Badge tone="amber">{tr('待应用', 'Pending')}</Badge>}
            </span>
            <span className="block truncate font-mono text-[11px] text-slate-500 dark:text-slate-400" title={destination || destinationExpression}>
              {destination || destinationExpression || tr('尚未设置渲染路径', 'No destination set')}
              {docker && !env && (mounting.target || mounting.automaticTarget) && ` → ${mounting.target || mounting.automaticTarget}`}
            </span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-90" />
        </summary>
        <div className="space-y-3 border-t border-slate-200 p-3 dark:border-slate-700/70">
          {docker && !env && (
            <div className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
              <Badge tone={!mounting.editable ? 'amber' : mounting.target || mounting.automaticTarget ? 'blue' : 'neutral'}>{!mounting.editable
                ? tr('挂载关系需在存储中确认', 'Review mounts in Storage')
                : mounting.inherited ? tr('目录挂载', 'Directory mount') : mounting.target ? tr('文件挂载', 'File mount') : mounting.automaticTarget ? tr('Nomad 自动提供', 'Provided by Nomad') : tr('路径待确认', 'Review path')}</Badge>
              {mounting.editable && mounting.mount && <p className="break-all font-mono">{mounting.mount.source} → {mounting.mount.target}</p>}
              {mounting.automaticTarget && <p className="break-all font-mono">{destination} → {mounting.automaticTarget} ({tr('Nomad 自动目录', 'Nomad automatic directory')})</p>}
            </div>
          )}
          <div className={`grid grid-cols-1 gap-3 ${docker && !env ? '@min-[480px]:grid-cols-2' : ''}`}>
            <Input
              label={tr('渲染目标路径 (destination)', 'Destination (destination)')}
              value={draftDestination}
              disabled={readOnly || (destinationExpression !== undefined && destination === undefined) || (docker && !mounting.editable)}
              placeholder="local/conf.d/app.conf"
              className="font-mono text-xs"
              onChange={(event) => setDraftDestination(event.target.value)}
            />
            {docker && !env && (
              <Input
                label={tr('容器内路径（可选）', 'Container path (optional)')}
                value={canMount ? draftTarget : mounting.target}
                disabled={readOnly || !canMount}
                placeholder="/etc/nginx/conf.d/app.conf"
                className="font-mono text-xs"
                onChange={(event) => setDraftTarget(event.target.value)}
              />
            )}
          </div>
          {destinationExpression !== undefined && destination === undefined && (
            <Button size="sm" variant="ghost" onClick={() => onEditTree(path)}>{tr('在结构树编辑路径表达式', 'Edit destination expression in AST Tree')}</Button>
          )}
          {docker && !env && (
            <>
              {canMount ? (
                <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                  <input type="checkbox" checked={draftReadOnly} disabled={readOnly} onChange={(event) => setDraftReadOnly(event.target.checked)} />
                  {tr('只读挂载', 'Read-only mount')}
                </label>
              ) : (
                <p className="text-[11px] text-slate-500">{mounting.inherited
                  ? tr('文件已通过目录挂载提供给容器，修改目录映射请前往「存储」。', 'This file is available through a directory mount. Edit the mapping in Storage.')
                  : tr('挂载包含原生表达式或多个映射，请在「存储」中编辑。', 'Mounts contain expressions or multiple mappings. Edit them in Storage.')}</p>
              )}
              {canMount && <p className="text-[11px] text-slate-500">{mounting.automaticTarget
                ? tr('Nomad 已提供上述自动目录路径，无需重复挂载。此处仅配置额外挂载；留空可移除本文件的直接挂载。', 'Nomad already provides the automatic directory path above. Only configure an additional mount here; leave blank to remove this file’s direct mount.')
                : tr('填写后同时更新「存储」中的容器挂载；留空可移除本文件的直接挂载。', 'Apply to update the container mount in Storage; leave blank to remove this file’s direct mount.')}</p>}
            </>
          )}
          {!readOnly && (
            <Button size="sm" disabled={!dirty} onClick={() => {
              const next = applyPaths();
              if (next) {
                onChange(next);
                toast.success(tr('已应用路径与挂载到草稿', 'Paths and mounts applied to draft'));
              }
            }}>{tr('应用路径与挂载', 'Apply paths & mount')}</Button>
          )}
        </div>
      </details>
      <ErrorAlert message={error} onClose={() => setError('')} />
      {dirty && <p role="status" className="text-xs text-amber-700 dark:text-amber-400">{tr('路径与挂载尚未应用；切换文件时会自动应用，校验失败则保留当前文件。', 'Pending paths and mounts are applied when switching files; validation errors keep this file open.')}</p>}
      <div className={`grid grid-cols-1 gap-3 @min-[480px]:grid-cols-2 items-end ${mode === 'signal' ? '@min-[640px]:grid-cols-4' : '@min-[640px]:grid-cols-3'}`}>
        <Select label={tr('用途模式', 'Mode')} disabled={readOnly} value={env ? 'env' : 'file'} onChange={(event) => onChange(updateTaskTemplateBlock(document, path, { mode: event.target.value as 'env' | 'file' }))}>
          <option value="file">{tr('渲染为文件', 'Render as file')}</option>
          <option value="env">{tr('注入环境变量', 'Environment variables')}</option>
        </Select>
        <Input label={tr('文件权限', 'Permissions')} disabled={readOnly || env} value={parseLiteralString(getAttrExpr(document, path, 'perms')) || ''} placeholder={env ? tr('自动', 'Auto') : '0644'} onChange={(event) => onChange(updateTaskTemplateBlock(document, path, { perms: event.target.value }))} />
        <Select label={tr('变更动作', 'Change Mode')} disabled={readOnly} value={mode} onChange={(event) => onChange(updateTaskTemplateBlock(document, path, { changeMode: event.target.value }))}>
          {['restart', 'noop', 'signal', 'script'].map((value) => <option key={value} value={value}>{value}</option>)}
        </Select>
        {mode === 'signal' && <Input label={tr('变更信号 (change_signal)', 'Change signal (change_signal)')} disabled={readOnly} value={parseLiteralString(getAttrExpr(document, path, 'change_signal')) || ''} placeholder="SIGHUP" onChange={(event) => onChange(updateTaskTemplateBlock(document, path, { changeSignal: event.target.value }))} />}
      </div>
      {mode === 'script' && <Button size="sm" variant="ghost" onClick={() => onEditTree(path)}>{tr('在结构树配置变更脚本', 'Configure change script in AST Tree')}</Button>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-500 dark:border-slate-800">
        <span className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-300"><FileCode2 className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-400" />{tr('模板正文', 'Template body')}</span>
        <span className="text-[11px] text-slate-400">{tr('编辑内容自动同步到草稿', 'Edits sync to the draft automatically')}</span>
        {!content.editable && <Button size="sm" variant="ghost" onClick={() => onEditTree(path)}>{tr('在结构树编辑原生表达式', 'Edit raw expression in AST Tree')}</Button>}
      </div>
      <CodeEditor
        value={content.text}
        height="420px"
        readOnly={readOnly || !content.editable}
        allowVim
        label={tr('模板正文编辑器', 'Template body editor')}
        onVimSave={() => {
          toast.success(tr('模板正文已同步到草稿', 'Template body synced to draft'));
        }}
        onChange={(dataText) => {
          if (dataText !== content.text) onChange(updateTaskTemplateBlock(document, path, { dataText }));
        }}
      />
    </div>
  );
}

export function TaskTemplatesEditor(props: Props) {
  const { tr } = useI18n();
  const templates = listChildBlocks(props.document, props.taskPath, 'template');
  const groups = templateFileGroups(props.document, props.taskPath);
  const docker = parseLiteralString(getAttrExpr(props.document, props.taskPath, 'driver')) === 'docker';
  const [selected, setSelected] = useState(0);
  const [newFile, setNewFile] = useState<{ directory: string; filename: string } | null>(null);
  const [newFileError, setNewFileError] = useState('');
  const [search, setSearch] = useState('');
  const [directoryOverride, setDirectoryOverride] = useState<{ directory: string | null } | null>();
  const beforeSwitch = useRef<(() => HCLDocument | null) | null>(null);
  const fileList = useRef<HTMLDivElement>(null);
  const selectedFile = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const explorerId = useId();
  const index = Math.min(selected, Math.max(0, templates.length - 1));
  const active = templates[index];
  const activeDestinationExpression = active && getAttrExpr(props.document, active.path, 'destination');
  const activeDestination = parseLiteralString(activeDestinationExpression);
  const activeGroup = groups.find((group) => group.files.some((file) => file.index === index));
  const activeDirectory = activeGroup && (activeGroup.directory ?? null);
  const directoryCount = groups.filter((group) => group.directory !== undefined).length;
  const fileLabel = (file: (typeof groups)[number]['files'][number]) => file.destination || tr(`模板 #${file.index + 1}`, `Template #${file.index + 1}`);
  const expressionLabel = tr('路径表达式', 'Destination expressions');
  const query = search.trim().toLowerCase();
  const visibleGroups = query ? groups.flatMap((group) => {
    const directory = group.directory === '' ? '/' : group.directory ?? expressionLabel;
    if (directory.toLowerCase().includes(query)) return [group];
    const files = group.files.filter((file) => fileLabel(file).toLowerCase().includes(query)
      || (group.directory === undefined && getAttrExpr(props.document, file.path, 'destination')?.toLowerCase().includes(query)));
    return files.length ? [{ ...group, files }] : [];
  }) : groups;
  const visibleFileCount = visibleGroups.reduce((count, group) => count + group.files.length, 0);
  const defaultGroup = visibleGroups.find((group) => group.directory === activeGroup?.directory) ?? visibleGroups[0];
  const expandedDirectory = directoryOverride === undefined ? defaultGroup && (defaultGroup.directory ?? null) : directoryOverride?.directory;
  const updateSearch = (value: string) => {
    setSearch(value);
    setDirectoryOverride(undefined);
    if (fileList.current) fileList.current.scrollTop = 0;
  };
  useEffect(() => setDirectoryOverride(undefined), [activeDirectory]);
  useEffect(() => {
    const list = fileList.current;
    const file = selectedFile.current;
    if (!list?.clientHeight || !file) return;
    // Reveal the active file without scrolling the surrounding form.
    const bounds = list.getBoundingClientRect();
    const row = file.getBoundingClientRect();
    if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
    else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
  }, [activeDirectory, expandedDirectory, index, query]);
  const beginCreate = (directory: string) => {
    const next = active ? beforeSwitch.current?.() : props.document;
    if (!next) return;
    if (next !== props.document) props.onChange(next);
    const files = templateFileGroups(next, props.taskPath).find((group) => group.directory === directory)?.files || [];
    const extension = files.find((file) => !parseLiteralBool(getAttrExpr(next, file.path, 'env')))?.destination?.match(/(\.[^./]+)$/)?.[1] || '.conf';
    const names = new Set(files.map((file) => file.destination?.split('/').at(-1)));
    let filename = `app${extension}`;
    for (let suffix = 2; names.has(filename); suffix++) filename = `app-${suffix}${extension}`;
    setNewFile({ directory, filename });
    setNewFileError('');
  };
  return (
    <div className="@container space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300"><FolderOpen className="h-4 w-4" /></span>
          <div className="min-w-0 space-y-1">
            <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">{tr(`配置文件与环境变量模板（${templates.length}）`, `File & environment templates (${templates.length})`)}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">{tr(`${directoryCount} 个目录`, `${directoryCount} directories`)}</p>
          </div>
        </div>
        {!props.readOnly && <Button size="sm" variant="primary" onClick={() => beginCreate(activeGroup?.directory || 'local')}><Plus className="h-3.5 w-3.5" />{tr('新增模板', 'Add Template')}</Button>}
      </div>
      {!props.readOnly && newFile && (
        <div role="group" aria-label={tr('新建模板文件', 'Create template file')} className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3 dark:border-indigo-500/40 dark:bg-indigo-500/5">
          <div className="flex items-center gap-2 text-xs font-semibold text-indigo-800 dark:text-indigo-200"><Plus className="h-3.5 w-3.5" />{tr('新建模板文件', 'Create template file')}</div>
          <div className="grid grid-cols-1 gap-2 @min-[480px]:grid-cols-2">
            <Input label={tr('渲染目录', 'Destination directory')} value={newFile.directory} onChange={(event) => { setNewFile({ ...newFile, directory: event.target.value }); setNewFileError(''); }} />
            <Input label={tr('新文件名', 'New filename')} autoFocus value={newFile.filename} onChange={(event) => { setNewFile({ ...newFile, filename: event.target.value }); setNewFileError(''); }} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => {
              const next = active ? beforeSwitch.current?.() : props.document;
              if (!next) return;
              try {
                props.onChange(addTemplateFileInDirectory(next, props.taskPath, newFile.directory, newFile.filename));
                setSelected(templates.length);
                updateSearch('');
                setNewFile(null);
                setNewFileError('');
              } catch (ex: any) {
                setNewFileError(ex.message);
              }
            }}>{tr('创建文件', 'Create file')}</Button>
            <Button size="sm" variant="ghost" onClick={() => { setNewFile(null); setNewFileError(''); }}>{tr('取消', 'Cancel')}</Button>
          </div>
          <ErrorAlert message={newFileError} onClose={() => setNewFileError('')} />
        </div>
      )}
      {active ? (
        <div className="grid min-w-0 grid-cols-1 items-start gap-4 @min-[760px]:grid-cols-[clamp(240px,32cqw,320px)_minmax(0,1fr)]">
          <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/30">
            <div className="space-y-2 border-b border-slate-200 px-3 py-2.5 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
                <span>{tr('文件目录', 'File explorer')}</span>
                <span aria-live="polite" className="text-[11px] font-normal tabular-nums text-slate-500 dark:text-slate-400">{query
                  ? tr(`${visibleFileCount} / ${templates.length} 个文件`, `${visibleFileCount} / ${templates.length} files`)
                  : tr(`${templates.length} 个文件`, `${templates.length} files`)}</span>
              </div>
              <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 text-slate-500 focus-within:border-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400 dark:focus-within:border-indigo-400">
                <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                <input ref={searchInput} type="text" value={search} onChange={(event) => updateSearch(event.target.value)} placeholder={tr('筛选目录或文件名', 'Filter paths or filenames')} aria-label={tr('筛选目录或文件名', 'Filter paths or filenames')} className="h-8 min-w-0 flex-1 bg-transparent text-xs text-slate-800 outline-none placeholder:text-slate-500 dark:text-slate-100 dark:placeholder:text-slate-400" />
                {search && <button type="button" onClick={() => { updateSearch(''); searchInput.current?.focus(); }} aria-label={tr('清除筛选', 'Clear filter')} className="shrink-0 rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"><X className="h-3.5 w-3.5" /></button>}
              </div>
            </div>
            <div ref={fileList} role="group" aria-label={tr('模板文件列表', 'Template file list')} className="max-h-56 space-y-0.5 overflow-y-auto p-2 @min-[760px]:max-h-[min(30rem,52vh)]">
              {!visibleGroups.length && <p className="px-3 py-4 text-center text-xs text-slate-500 dark:text-slate-400">{tr('没有匹配的目录或文件', 'No matching directories or files')}</p>}
              {visibleGroups.map((group, groupIndex) => {
                const directory = group.directory ?? null;
                const directoryLabel = directory === '' ? '/' : directory ?? expressionLabel;
                const separator = directoryLabel.lastIndexOf('/');
                const folderName = directoryLabel.slice(separator + 1) || directoryLabel;
                const folderParent = separator >= 0 && directoryLabel !== '/' ? directoryLabel.slice(0, separator + 1) : '';
                const expanded = directory === expandedDirectory;
                const current = directory === activeDirectory;
                const FolderIcon = expanded ? FolderOpen : Folder;
                const filesId = `${explorerId}-${groupIndex}`;
                return (
                  <div key={directory === null ? 'expression' : `directory:${directory}`}>
                    <div className={`flex items-center rounded-lg ${current ? 'bg-indigo-50/80 dark:bg-indigo-500/10' : expanded ? 'bg-slate-100 dark:bg-slate-800/75' : 'hover:bg-slate-100 dark:hover:bg-slate-800/70'}`}>
                      <button type="button" aria-label={directory === null ? directoryLabel : tr(`目录 ${directoryLabel}`, `Directory ${directoryLabel}`)} aria-expanded={expanded} aria-controls={filesId} title={directoryLabel} onClick={() => setDirectoryOverride(expanded ? null : { directory })} className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-lg py-1.5 pr-2 pl-1.5 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500 ${current ? 'text-indigo-700 dark:text-indigo-300' : 'text-slate-700 dark:text-slate-200'}`}>
                        <ChevronRight aria-hidden="true" className={`h-3 w-3 shrink-0 text-slate-400 transition-transform ${expanded ? 'rotate-90' : ''}`} />
                        <FolderIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{folderName}</span>
                          {folderParent && <span className="block truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">{folderParent}</span>}
                        </span>
                        <span className="shrink-0 rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px] tabular-nums text-slate-600 dark:bg-slate-800 dark:text-slate-300">{group.files.length}</span>
                      </button>
                      {!props.readOnly && directory && <button type="button" aria-label={tr(`在 ${directory} 中新建文件`, `Create file in ${directory}`)} title={tr('在此目录新建文件', 'Create file in this directory')} onClick={() => beginCreate(directory)} className="mr-1 shrink-0 rounded-md p-1 text-slate-500 hover:bg-indigo-100 hover:text-indigo-600 dark:text-slate-400 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-300"><Plus className="h-3.5 w-3.5" /></button>}
                    </div>
                    <div id={filesId} hidden={!expanded} className="my-1 ml-3 space-y-0.5 border-l border-slate-200 pl-1.5 dark:border-slate-700">
                      {expanded && group.files.map((file) => {
                        const env = parseLiteralBool(getAttrExpr(props.document, file.path, 'env')) ?? false;
                        const mounting = templateFileMount(props.document, props.taskPath, file.path);
                        const label = fileLabel(file);
                        return (
                          <button key={file.path.join('.')} ref={file.index === index ? selectedFile : undefined} type="button" aria-label={`${label} ${env ? tr('环境变量', 'Env') : tr('文件', 'File')}`} title={mounting.editable && (mounting.target || mounting.automaticTarget) && !env && docker ? `${label} → ${mounting.target || mounting.automaticTarget}` : label} aria-pressed={file.index === index} onClick={() => {
                            const next = beforeSwitch.current?.();
                            if (!next) return;
                            if (next !== props.document) props.onChange(next);
                            setSelected(file.index);
                          }} className={`relative flex w-full items-start gap-1.5 rounded-lg border px-2 py-1.5 text-left text-xs ${file.index === index ? 'border-indigo-200 bg-white text-indigo-800 shadow-sm dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-200' : 'border-transparent text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-800/70'}`}>
                            {file.index === index && <span className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-indigo-500 dark:bg-indigo-400" />}
                            <FileCode2 className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${file.index === index ? 'text-indigo-500 dark:text-indigo-300' : 'text-slate-400 dark:text-slate-500'}`} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-mono font-medium">{label.split('/').at(-1)}</span>
                              <span className={`flex items-center gap-1.5 text-[10px] ${docker && !mounting.editable && !env ? 'text-amber-600 dark:text-amber-400' : 'text-slate-500 dark:text-slate-400'}`}>
                                <span className={`h-1 w-1 shrink-0 rounded-full ${docker && !mounting.editable && !env ? 'bg-amber-400' : 'bg-indigo-400/70'}`} />
                                {env ? tr('环境变量', 'Env') : !docker ? tr('文件', 'File') : !mounting.editable ? tr('挂载待确认', 'Review mounts') : mounting.inherited ? tr('目录挂载', 'Directory mount') : mounting.target ? tr('文件挂载', 'File mount') : mounting.automaticTarget ? tr('Nomad 自动提供', 'Provided by Nomad') : tr('路径待确认', 'Review path')}
                              </span>
                            </span>
                            {file.index === index && <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="@container min-w-0 rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-700/80 dark:bg-slate-900/50 dark:shadow-none">
            <div className="flex items-center justify-between gap-3 rounded-t-xl border-b border-slate-200 bg-slate-50/70 px-3 py-3 sm:px-4 dark:border-slate-700/80 dark:bg-slate-800/40">
              <div className="flex min-w-0 items-center gap-2.5">
                <FileCode2 className="h-4 w-4 shrink-0 text-indigo-500 dark:text-indigo-400" />
                <div className="min-w-0 space-y-0.5">
                  <div className="truncate font-mono text-xs font-semibold text-slate-800 dark:text-slate-100">{(activeDestination || tr(`模板 #${index + 1}`, `Template #${index + 1}`)).split('/').at(-1)}</div>
                  <div className="truncate font-mono text-[10px] text-slate-500 dark:text-slate-400" title={activeDestination || activeDestinationExpression}>{activeDestination || tr('路径表达式', 'Destination expression')}</div>
                </div>
              </div>
              {!props.readOnly && <Button size="sm" variant="ghost" className="!p-2 !text-slate-400 hover:!bg-rose-50 hover:!text-rose-600 dark:hover:!bg-rose-500/10 dark:hover:!text-rose-400" aria-label={tr('删除当前模板', 'Delete current template')} title={tr('删除当前模板', 'Delete current template')} onClick={() => {
                props.onChange(removeTemplateFile(props.document, props.taskPath, active.path));
                setSelected(Math.max(0, index - 1));
              }}><Trash2 className="h-3.5 w-3.5" /></Button>}
            </div>
            <TemplateEditor key={active.path.join('.')} {...props} path={active.path} beforeSwitch={beforeSwitch} />
          </div>
        </div>
      ) : <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-slate-200 bg-slate-50/50 px-4 py-10 text-center dark:border-slate-700 dark:bg-slate-950/20"><FileCode2 className="h-7 w-7 text-slate-300 dark:text-slate-600" /><p className="text-xs text-slate-500">{tr('添加模板即可生成配置文件；普通配置无需绑定 Vault。', 'Add a template to generate a config file. Plain configuration does not require Vault.')}</p></div>}
      <p className="flex items-start gap-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" /><span>{tr('文件按渲染目录分组。同一目录挂载可提供多个文件；应用是否加载文件，取决于 include、import 等配置。', 'Files are grouped by destination directory. A directory mount can provide multiple files; loading depends on include, import, or other application configuration.')}</span></p>
    </div>
  );
}
