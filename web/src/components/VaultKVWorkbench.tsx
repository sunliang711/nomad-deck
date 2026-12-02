import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Download, Folder, KeyRound, MoreHorizontal, Plus, RefreshCw, Upload } from 'lucide-react';
import { ApiError, apiDelete, apiGet, apiPut } from '../lib/api';
import { normalizeKVDirectory, parentKVDirectory, parseKVData } from '../lib/vaultKVData';
import { useI18n } from '../lib/i18n';
import { useConfirm } from './ConfirmDialog';
import { useToast } from './Toast';
import { Badge, Button, Card, EmptyState, ErrorAlert, LoadingState, Modal, Select } from './UI';
import { VaultKVArchiveModal, type VaultKVArchiveTarget } from './VaultKVArchiveModal';
import { VaultKVReference, VaultKVSecretEditor, type VaultKVItem } from './VaultKVSecretEditor';

function ownValue<T>(values: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(values, key) ? values[key] : undefined;
}

export function VaultKVWorkbench({ clusterId, mounts, isAdmin, preferredMount, onEnableMount }: {
  clusterId: string;
  mounts: Array<{ path: string; version: number }>;
  isAdmin: boolean;
  preferredMount: string;
  onEnableMount: () => void;
}) {
  const { tr } = useI18n();
  const askConfirm = useConfirm();
  const toast = useToast();
  const [mount, setMount] = useState('');
  const [directory, setDirectory] = useState('');
  const [pathInput, setPathInput] = useState('');
  const [directories, setDirectories] = useState<Record<string, string[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['']));
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [directoryErrors, setDirectoryErrors] = useState<Record<string, string>>({});
  const [selectedPath, setSelectedPath] = useState('');
  const [item, setItem] = useState<VaultKVItem | null>(null);
  const [creating, setCreating] = useState(false);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [archive, setArchive] = useState<VaultKVArchiveTarget | null>(null);
  const dirty = useRef(false);
  const context = `${clusterId}:${mount}`;
  const contextRef = useRef(context);
  contextRef.current = context;
  const listSequences = useRef(new Map<string, number>());
  const listEpoch = useRef(0);
  const readSequence = useRef(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; readSequence.current++; }; }, []);

  const listDirectory = useCallback(async (path: string) => {
    if (!clusterId || !mount) return;
    const normalizedDir = normalizeKVDirectory(path);
    // 每个目录独立跟踪请求，允许多个展开节点并行加载。
    const sequence = (listSequences.current.get(normalizedDir) || 0) + 1;
    listSequences.current.set(normalizedDir, sequence);
    const epoch = listEpoch.current;
    const isCurrent = () => alive.current && contextRef.current === context && listEpoch.current === epoch && listSequences.current.get(normalizedDir) === sequence;
    setPending((prev) => ({ ...prev, [normalizedDir]: true }));
    setDirectoryErrors((prev) => ({ ...prev, [normalizedDir]: '' }));
    try {
      const result = await apiGet(`/api/v1/vault/${clusterId}/kv/list?mount=${encodeURIComponent(mount)}&path=${encodeURIComponent(normalizedDir)}`);
      if (isCurrent()) setDirectories((prev) => ({ ...prev, [normalizedDir]: result.keys || [] }));
    } catch (ex) {
      if (!isCurrent()) return;
      // Empty path in Vault KV v2 may return 404 when no keys exist yet.
      if (ex instanceof ApiError && ex.status === 404) setDirectories((prev) => ({ ...prev, [normalizedDir]: [] }));
      else setDirectoryErrors((prev) => ({ ...prev, [normalizedDir]: (ex as Error).message || tr('读取密钥目录失败', 'Failed to list secret directory') }));
    } finally {
      if (isCurrent()) setPending((prev) => ({ ...prev, [normalizedDir]: false }));
    }
  }, [clusterId, mount, context, tr]);

  useEffect(() => {
    if (!mount || !mounts.some((entry) => entry.path === mount)) setMount(mounts[0]?.path || '');
  }, [mounts, mount]);
  useEffect(() => { if (preferredMount) setMount(preferredMount); }, [preferredMount]);
  useEffect(() => {
    listEpoch.current++;
    readSequence.current++;
    setDirectory('');
    setPathInput('');
    setDirectories({});
    setPending({});
    setDirectoryErrors({});
    setExpanded(new Set(['']));
    setSelectedPath('');
    setItem(null);
    setCreating(false);
    setReading(false);
    setError('');
    setArchive(null);
    dirty.current = false;
    void listDirectory('');
  }, [context]);

  const mayLeave = async () => !dirty.current || await askConfirm(tr('当前修改尚未保存，确定放弃修改并继续吗？', 'Discard unsaved changes and continue?'), { title: tr('未保存的修改', 'Unsaved Changes'), confirmText: tr('放弃修改', 'Discard Changes'), danger: true });
  const setDirty = useCallback((value: boolean) => { dirty.current = value; }, []);
  const openDirectory = async (path: string, toggle = false) => {
    if (saving || !(await mayLeave())) return;
    const target = normalizeKVDirectory(path);
    readSequence.current++;
    setReading(false);
    setItem(null);
    setSelectedPath('');
    setError('');
    dirty.current = false;
    setDirectory(target);
    setPathInput(target ? `${target}/` : '');
    setExpanded((prev) => {
      const next = new Set(prev);
      if (toggle && next.has(target)) next.delete(target);
      else next.add(target);
      return next;
    });
    await listDirectory(target);
  };

  const openSecret = async (path: string, tryDirectory = false) => {
    if (saving || !(await mayLeave())) return;
    const target = normalizeKVDirectory(path);
    if (!target) { await openDirectory(''); return; }
    // Keep the directory listing separate from the secret being edited.
    const parent = parentKVDirectory(target);
    const sequence = ++readSequence.current;
    const isCurrent = () => alive.current && contextRef.current === context && readSequence.current === sequence;
    dirty.current = false;
    setSelectedPath(target);
    setPathInput(target);
    setDirectory(parent);
    setItem(null);
    setError('');
    const parts = parent.split('/').filter(Boolean);
    const ancestors = ['', ...parts.map((_, index) => parts.slice(0, index + 1).join('/'))];
    setExpanded((prev) => new Set([...prev, ...ancestors]));
    for (const ancestor of ancestors) if (!ownValue(directories, ancestor)) void listDirectory(ancestor);
    if (!isAdmin) return;
    setReading(true);
    try {
      const result = await apiGet(`/api/v1/vault/${clusterId}/kv/item?mount=${encodeURIComponent(mount)}&path=${encodeURIComponent(target)}`);
      if (!isCurrent()) return;
      const rawData = result.secret && 'data' in result.secret ? result.secret.data : result.secret;
      const source = JSON.stringify(rawData ?? {}, null, 2);
      parseKVData(source);
      setItem({ path: target, data: source, cas: Number(result.secret?.metadata?.version ?? 0) });
    } catch (ex) {
      if (!isCurrent()) return;
      if (tryDirectory && ex instanceof ApiError && ex.status === 404) await openDirectory(target);
      else setError((ex as Error).message || tr('读取 Secret 失败', 'Failed to read secret'));
    } finally {
      if (isCurrent()) setReading(false);
    }
  };

  const refresh = async () => {
    if (saving) return;
    await Promise.all([...new Set(['', directory, ...expanded])].map(listDirectory));
  };
  const saveSecret = async (path: string, data: Record<string, unknown>, cas: number) => {
    if (saving) return;
    const target = normalizeKVDirectory(path);
    const requestContext = context;
    setSaving(true);
    try {
      const result = await apiPut(`/api/v1/vault/${clusterId}/kv/item?mount=${encodeURIComponent(mount)}&path=${encodeURIComponent(target)}`, { data, cas });
      if (!alive.current || contextRef.current !== requestContext) return;
      toast.success(cas === 0 ? tr('Secret 已创建', 'Secret created') : tr('KV 已更新', 'KV updated'));
      dirty.current = false;
      readSequence.current++;
      setCreating(false);
      setSelectedPath(target);
      setPathInput(target);
      setDirectory(parentKVDirectory(target));
      setItem({ path: target, data: JSON.stringify(data, null, 2), cas: Number(result.result?.version ?? cas + 1) });
      const parts = parentKVDirectory(target).split('/').filter(Boolean);
      const ancestors = ['', ...parts.map((_, index) => parts.slice(0, index + 1).join('/'))];
      setExpanded((prev) => new Set([...prev, ...ancestors]));
      await Promise.all(ancestors.map(listDirectory));
    } finally {
      if (alive.current && contextRef.current === requestContext) setSaving(false);
    }
  };

  const deleteSecret = async () => {
    if (!item || saving || !(await askConfirm(tr(
      `确认彻底删除 Secret「${mount.replace(/\/+$/, '')}/${item.path}」及其所有历史版本吗？删除后不可恢复。`,
      `Permanently delete secret "${mount.replace(/\/+$/, '')}/${item.path}" and all its history? This cannot be undone.`,
    ), { title: tr('删除 KV Secret', 'Delete KV Secret'), confirmText: tr('确认删除', 'Delete'), danger: true }))) return;
    const requestContext = context;
    setSaving(true);
    setError('');
    try {
      await apiDelete(`/api/v1/vault/${clusterId}/kv/item?mount=${encodeURIComponent(mount)}&path=${encodeURIComponent(item.path)}&mode=delete-metadata`);
      if (!alive.current || contextRef.current !== requestContext) return;
      toast.success(tr(`Secret「${item.path}」已删除`, `Secret "${item.path}" deleted`));
      readSequence.current++;
      setItem(null);
      setSelectedPath('');
      setPathInput(directory ? `${directory}/` : '');
      await Promise.all([...new Set(['', directory, ...expanded])].map(listDirectory));
    } catch (ex) {
      if (alive.current && contextRef.current === requestContext) setError((ex as Error).message);
    } finally {
      if (alive.current && contextRef.current === requestContext) setSaving(false);
    }
  };

  const renderDirectory = (path: string, depth = 0): React.ReactNode => {
    const keys = [...(ownValue(directories, path) || [])].sort((a, b) => Number(b.endsWith('/')) - Number(a.endsWith('/')) || a.localeCompare(b));
    return <div className="space-y-0.5">
      {ownValue(pending, path) && <p className="px-3 py-2 text-[11px] text-slate-400">{tr('正在读取目录…', 'Listing directory...')}</p>}
      {ownValue(directoryErrors, path) && <div className="px-2 py-1"><p role="alert" className="break-all text-[11px] text-rose-500">{ownValue(directoryErrors, path)}</p><Button size="sm" variant="ghost" onClick={() => void listDirectory(path)}>{tr('重试', 'Retry')}</Button></div>}
      {!ownValue(pending, path) && !ownValue(directoryErrors, path) && keys.length === 0 && <p className="px-3 py-3 text-[11px] text-slate-400">{tr('空目录', 'Empty directory')}</p>}
      {keys.map((key) => {
        const isDir = key.endsWith('/');
        const full = path ? `${path}/${key.replace(/\/+$/, '')}` : key.replace(/\/+$/, '');
        const active = isDir ? !selectedPath && full === directory : full === selectedPath;
        return <div key={key}>
          <button type="button" disabled={saving} aria-expanded={isDir ? expanded.has(full) : undefined} aria-current={active ? 'page' : undefined} title={full} onClick={() => void (isDir ? openDirectory(full, true) : openSecret(full))} style={{ paddingLeft: `${12 + depth * 14}px` }} className={`flex w-full min-w-0 items-center gap-2 rounded-lg py-2 pr-2 text-left text-xs ${active ? 'bg-indigo-100 font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'} disabled:opacity-50`}>
            {isDir ? expanded.has(full) ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" /> : <span className="w-3 shrink-0" />}
            {isDir ? <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" /> : <KeyRound className="h-3.5 w-3.5 shrink-0 text-indigo-500" />}<span className="truncate font-mono">{key.replace(/\/+$/, '')}</span>
          </button>
          {isDir && expanded.has(full) && renderDirectory(full, depth + 1)}
        </div>;
      })}
    </div>;
  };
  const canTransfer = !saving && !ownValue(pending, directory) && !ownValue(directoryErrors, directory) && ownValue(directories, directory) !== undefined && mounts.some((entry) => entry.path === mount && entry.version === 2);
  const breadcrumbPath = selectedPath || directory;

  return <>
    <Card title={<span className="inline-flex items-center gap-2"><KeyRound className="h-4 w-4 text-indigo-500" />{tr('应用密钥', 'Application Secrets')}<Badge tone="neutral">KV v2</Badge></span>} description={tr('按目录管理应用密钥，在工作台中查看数据和 Nomad 引用。', 'Browse application secrets by directory, inspect data and reference them in Nomad.')} bodyClassName="p-0" actions={isAdmin && <>
      <Button size="sm" variant="primary" disabled={!mount || saving} onClick={async () => { if (await mayLeave()) { dirty.current = false; setCreating(true); } }}><Plus className="h-3.5 w-3.5" />{tr('新建 Secret', 'New Secret')}</Button>
      <details className="group relative"><summary aria-label={tr('更多操作', 'More Actions')} className="flex cursor-pointer list-none items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300"><MoreHorizontal className="h-4 w-4" />{tr('更多', 'More')}</summary><div className="absolute right-0 z-20 mt-2 grid w-52 gap-1 rounded-xl border border-slate-200 bg-white p-2 shadow-lg dark:border-slate-700 dark:bg-slate-900" onClick={(event) => { const details = event.currentTarget.closest('details'); if (details) details.open = false; }}>
        <Button size="sm" variant="ghost" disabled={saving} onClick={onEnableMount}><Plus className="h-3.5 w-3.5" />{tr('启用 KV v2 挂载', 'Enable KV v2 Mount')}</Button>
        <Button size="sm" variant="ghost" disabled={!canTransfer} onClick={() => setArchive({ operation: 'export', clusterId, mount, directory })}><Download className="h-3.5 w-3.5" />{tr('导出当前目录', 'Export Directory')}</Button>
        <Button size="sm" variant="ghost" disabled={!canTransfer} onClick={async () => { if (await mayLeave()) setArchive({ operation: 'import', clusterId, mount, directory }); }}><Upload className="h-3.5 w-3.5" />{tr('导入当前目录', 'Import Directory')}</Button>
      </div></details>
    </>}>
      {mounts.length === 0 ? <EmptyState icon={<KeyRound className="h-6 w-6" />} title={tr('尚未启用 KV v2 密钥引擎', 'No KV v2 Engine Enabled')} description={tr('启用一个存储空间后，即可按目录管理应用密钥。', 'Enable a mount to organize application secrets by directory.')} action={isAdmin && <Button variant="primary" onClick={onEnableMount}>{tr('启用第一个 KV v2 挂载', 'Enable First KV v2 Mount')}</Button>} /> : <>
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          {/* 目录面包屑导航 */}
          <nav aria-label={tr('密钥路径导航', 'Secret Breadcrumbs')} className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-xs"><button type="button" disabled={saving} onClick={() => void openDirectory('')} className="break-all font-mono font-medium text-indigo-600 dark:text-indigo-400">{mount.replace(/\/+$/, '')}/</button>{breadcrumbPath.split('/').filter(Boolean).map((segment, index, all) => <span key={index} className="inline-flex min-w-0 items-center gap-1"><ChevronRight className="h-3 w-3 shrink-0 text-slate-400" /><button type="button" disabled={saving} onClick={() => void (selectedPath && index === all.length - 1 ? openSecret(selectedPath) : openDirectory(all.slice(0, index + 1).join('/')))} className="break-all font-mono text-slate-600 hover:text-indigo-600 dark:text-slate-300">{segment}</button></span>)}</nav>
          <form className="flex w-full min-w-0 items-center gap-1 sm:w-auto" onSubmit={(event) => { event.preventDefault(); const target = normalizeKVDirectory(pathInput); const knownDirectory = ownValue(directories, target) !== undefined || (ownValue(directories, parentKVDirectory(target)) || []).includes(`${target.split('/').pop()}/`); void (pathInput.endsWith('/') || !target || knownDirectory ? openDirectory(target) : openSecret(target, true)); }}><input aria-label={tr('跳转路径', 'Jump to Path')} placeholder={tr('输入路径，回车跳转', 'Enter path to jump')} value={pathInput} disabled={saving} onChange={(event) => setPathInput(event.target.value)} className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950 sm:w-48" /><Button type="submit" size="sm" disabled={saving}>{tr('跳转', 'Go')}</Button><Button size="sm" variant="ghost" disabled={saving || Object.values(pending).some(Boolean)} aria-label={tr('刷新目录树', 'Refresh Directory Tree')} onClick={() => void refresh()}><RefreshCw className="h-3.5 w-3.5" /></Button></form>
        </div>
        <div className="grid min-h-[460px] min-w-0 sm:grid-cols-[220px_minmax(0,1fr)]">
          <aside className="min-w-0 border-b border-slate-100 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/40 sm:rounded-bl-2xl sm:border-b-0 sm:border-r">
            <Select label={tr('密钥存储空间（Mount）', 'Secrets Mount')} value={mount} disabled={saving} onChange={async (event) => { const next = event.target.value; if (await mayLeave()) setMount(next); }}>{mounts.map((entry) => <option key={entry.path} value={entry.path}>{entry.path}</option>)}</Select>
            <div className="mb-2 mt-5 flex items-center justify-between px-2 text-[11px] text-slate-400"><span>{tr('目录与密钥', 'Directories & Secrets')}</span><span>{tr('按需加载', 'On demand')}</span></div>
            <button type="button" disabled={saving} aria-expanded={expanded.has('')} onClick={() => void openDirectory('', true)} className="mb-1 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-200">{expanded.has('') ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}<Folder className="h-3.5 w-3.5 text-amber-500" /><span className="truncate font-mono">{mount}</span></button>
            <div className="max-h-64 overflow-auto sm:max-h-[620px]">{expanded.has('') && renderDirectory('')}</div>
          </aside>
          <div className="min-w-0 p-4 sm:p-5">
            <ErrorAlert message={error} onClose={() => setError('')} />
            {reading ? <LoadingState label={tr('正在读取 Secret…', 'Reading secret...')} /> : item && isAdmin && !creating ? <VaultKVSecretEditor key={`${mount}:${item.path}`} item={item} mount={mount} saving={saving} onDirtyChange={setDirty} onSave={(path, data) => saveSecret(path, data, item.cas)} onDelete={() => void deleteSecret()} /> : selectedPath && !isAdmin ? <VaultKVReference mount={mount} path={selectedPath} /> : <EmptyState icon={<KeyRound className="h-7 w-7" />} title={error ? tr('无法读取此 Secret', 'Unable to Read Secret') : tr('选择一个 Secret', 'Select a Secret')} description={tr('从左侧选择密钥查看详情，或在当前目录新建 Secret。', 'Choose a secret from the tree, or create one in this directory.')} />}
          </div>
        </div>
        <div className="flex flex-wrap justify-between gap-2 border-t border-slate-100 px-4 py-3 text-[11px] text-slate-400 dark:border-slate-800"><span className="min-w-0 break-all">{tr('当前目录：', 'Directory: ')}<code>{mount.replace(/\/+$/, '')}/{directory ? `${directory}/` : ''}</code></span><span>{tr('新建、导入和导出均使用当前目录', 'Create, import and export use this directory')}</span></div>
      </>}
    </Card>
    <Modal open={creating && isAdmin} title={tr('新建 KV Secret', 'New KV Secret')} wide busy={saving} onClose={() => void (async () => { if (await mayLeave()) { setCreating(false); dirty.current = false; } })()}>
      {creating && <VaultKVSecretEditor item={{ path: directory ? `${directory}/` : '', data: '{}', cas: 0 }} mount={mount} saving={saving} onSave={(path, data) => saveSecret(path, data, 0)} onDirtyChange={setDirty} onCancel={() => { setCreating(false); dirty.current = false; }} />}
    </Modal>
    {archive && <VaultKVArchiveModal target={archive} onClose={() => setArchive(null)} onImported={() => void refresh()} />}
  </>;
}
