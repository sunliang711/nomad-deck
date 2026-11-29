import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { FileCode2, FolderOpen, Plus, Trash2 } from 'lucide-react';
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
    <div className="min-w-0 space-y-3">
      <div className="rounded-lg border border-slate-200 p-3 space-y-3 dark:border-slate-700">
        {docker && !env && (
          <div className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
            <Badge tone={!mounting.editable ? 'amber' : mounting.target || mounting.automaticTarget ? 'blue' : 'neutral'}>{!mounting.editable
              ? tr('挂载关系需在存储中确认', 'Review mounts in Storage')
              : mounting.inherited ? tr('目录挂载', 'Directory mount') : mounting.target ? tr('文件挂载', 'File mount') : mounting.automaticTarget ? tr('Nomad 自动提供', 'Provided by Nomad') : tr('路径待确认', 'Review path')}</Badge>
            {mounting.editable && mounting.mount && <p className="break-all font-mono">{mounting.mount.source} → {mounting.mount.target}</p>}
            {mounting.automaticTarget && <p className="break-all font-mono">{destination} → {mounting.automaticTarget} ({tr('Nomad 自动目录', 'Nomad automatic directory')})</p>}
          </div>
        )}
        <Input
          label={tr('渲染目标路径 (destination)', 'Destination (destination)')}
          value={draftDestination}
          disabled={readOnly || (destinationExpression !== undefined && destination === undefined) || (docker && !mounting.editable)}
          placeholder="local/conf.d/app.conf"
          onChange={(event) => setDraftDestination(event.target.value)}
        />
        {destinationExpression !== undefined && destination === undefined && (
          <Button size="sm" variant="ghost" onClick={() => onEditTree(path)}>{tr('在结构树编辑路径表达式', 'Edit destination expression in AST Tree')}</Button>
        )}
        {docker && !env && (
          <>
            <Input
              label={tr('容器内路径（可选）', 'Container path (optional)')}
              value={canMount ? draftTarget : mounting.target}
              disabled={readOnly || !canMount}
              placeholder="/etc/nginx/conf.d/app.conf"
              onChange={(event) => setDraftTarget(event.target.value)}
            />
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
        <ErrorAlert message={error} onClose={() => setError('')} />
        {dirty && <p role="status" className="text-xs text-amber-700 dark:text-amber-400">{tr('路径与挂载尚未应用；切换文件时会自动应用，校验失败则保留当前文件。', 'Pending paths and mounts are applied when switching files; validation errors keep this file open.')}</p>}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 items-end">
        <Select label={tr('用途模式', 'Mode')} size="sm" disabled={readOnly} value={env ? 'env' : 'file'} onChange={(event) => onChange(updateTaskTemplateBlock(document, path, { mode: event.target.value as 'env' | 'file' }))}>
          <option value="file">{tr('渲染为文件', 'Render as file')}</option>
          <option value="env">{tr('注入环境变量', 'Environment variables')}</option>
        </Select>
        <Input label={tr('文件权限', 'Permissions')} disabled={readOnly || env} value={parseLiteralString(getAttrExpr(document, path, 'perms')) || ''} placeholder={env ? tr('自动', 'Auto') : '0644'} onChange={(event) => onChange(updateTaskTemplateBlock(document, path, { perms: event.target.value }))} />
        <Select label={tr('变更动作', 'Change Mode')} size="sm" disabled={readOnly} value={mode} onChange={(event) => onChange(updateTaskTemplateBlock(document, path, { changeMode: event.target.value }))}>
          {['restart', 'noop', 'signal', 'script'].map((value) => <option key={value} value={value}>{value}</option>)}
        </Select>
        {mode === 'signal' && <Input label={tr('变更信号 (change_signal)', 'Change signal (change_signal)')} disabled={readOnly} value={parseLiteralString(getAttrExpr(document, path, 'change_signal')) || ''} placeholder="SIGHUP" onChange={(event) => onChange(updateTaskTemplateBlock(document, path, { changeSignal: event.target.value }))} />}
      </div>
      {mode === 'script' && <Button size="sm" variant="ghost" onClick={() => onEditTree(path)}>{tr('在结构树配置变更脚本', 'Configure change script in AST Tree')}</Button>}
      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
        <span>{tr('模板正文', 'Template body')}</span>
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
  const beforeSwitch = useRef<(() => HCLDocument | null) | null>(null);
  const index = Math.min(selected, Math.max(0, templates.length - 1));
  const active = templates[index];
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
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">{tr(`配置文件与环境变量模板（${templates.length}）`, `File & environment templates (${templates.length})`)}</span>
        {!props.readOnly && <Button size="sm" onClick={() => beginCreate(groups.find((group) => group.files.some((file) => file.index === index))?.directory || 'local')}><Plus className="h-3.5 w-3.5" />{tr('新增模板', 'Add Template')}</Button>}
      </div>
      <p className="text-[11px] text-slate-500">{tr('文件按渲染目录分组。同一目录挂载可提供多个文件；应用是否加载文件，取决于 include、import 等配置。', 'Files are grouped by destination directory. A directory mount can provide multiple files; loading depends on include, import, or other application configuration.')}</p>
      {!props.readOnly && newFile && (
        <div role="group" aria-label={tr('新建模板文件', 'Create template file')} className="rounded-lg border border-indigo-200 p-3 space-y-3 dark:border-indigo-500/40">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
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
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-[220px_minmax(0,1fr)]">
          <div role="group" aria-label={tr('模板文件列表', 'Template file list')} className="flex flex-col gap-3 max-h-80 xl:max-h-[720px] overflow-auto">
            {groups.map((group) => (
              <div key={group.directory ?? '__expression__'} role="group" aria-label={group.directory ? tr(`目录 ${group.directory}`, `Directory ${group.directory}`) : tr('路径表达式', 'Destination expressions')} className="space-y-1">
                <div className="flex items-start gap-1 px-1 text-xs text-slate-600 dark:text-slate-300">
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span className="min-w-0 flex-1 break-all font-mono">{group.directory || tr('路径表达式', 'Destination expressions')}</span>
                  <span className="text-[10px] text-slate-500">{group.files.length}</span>
                  {!props.readOnly && group.directory && <button type="button" aria-label={tr(`在 ${group.directory} 中新建文件`, `Create file in ${group.directory}`)} title={tr('在此目录新建文件', 'Create file in this directory')} onClick={() => beginCreate(group.directory!)} className="shrink-0 rounded p-0.5 text-indigo-600 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-500/10"><Plus className="h-3.5 w-3.5" /></button>}
                </div>
                {group.files.map((file) => {
                  const env = parseLiteralBool(getAttrExpr(props.document, file.path, 'env')) ?? false;
                  const mounting = templateFileMount(props.document, props.taskPath, file.path);
                  const label = file.destination || tr(`模板 #${file.index + 1}`, `Template #${file.index + 1}`);
                  return (
                    <button key={file.path.join('.')} type="button" aria-label={`${label} ${env ? tr('环境变量', 'Env') : tr('文件', 'File')}`} title={mounting.editable && (mounting.target || mounting.automaticTarget) && !env && docker ? `${label} → ${mounting.target || mounting.automaticTarget}` : label} aria-pressed={file.index === index} onClick={() => {
                      const next = beforeSwitch.current?.();
                      if (!next) return;
                      if (next !== props.document) props.onChange(next);
                      setSelected(file.index);
                    }} className={`flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-xs ${file.index === index ? 'border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-500/50 dark:bg-indigo-500/10 dark:text-indigo-200' : 'border-transparent text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
                      <FileCode2 className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span className="min-w-0 space-y-1">
                        <span className="block font-mono break-all">{label.split('/').at(-1)}</span>
                        <Badge tone={env || (docker && mounting.automaticTarget && !mounting.target && mounting.editable) ? 'blue' : docker && !mounting.editable ? 'amber' : 'neutral'}>{env ? tr('环境变量', 'Env') : !docker ? tr('文件', 'File') : !mounting.editable ? tr('挂载待确认', 'Review mounts') : mounting.inherited ? tr('目录挂载', 'Directory mount') : mounting.target ? tr('文件挂载', 'File mount') : mounting.automaticTarget ? tr('Nomad 自动提供', 'Provided by Nomad') : tr('路径待确认', 'Review path')}</Badge>
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="min-w-0 space-y-3">
            {!props.readOnly && <div className="flex justify-end"><Button size="sm" variant="ghost" onClick={() => {
              props.onChange(removeTemplateFile(props.document, props.taskPath, active.path));
              setSelected(Math.max(0, index - 1));
            }}><Trash2 className="h-3.5 w-3.5" />{tr('删除当前模板', 'Delete current template')}</Button></div>}
            <TemplateEditor key={active.path.join('.')} {...props} path={active.path} beforeSwitch={beforeSwitch} />
          </div>
        </div>
      ) : <p className="text-xs text-slate-500">{tr('添加模板即可生成配置文件；普通配置无需绑定 Vault。', 'Add a template to generate a config file. Plain configuration does not require Vault.')}</p>}
    </div>
  );
}
