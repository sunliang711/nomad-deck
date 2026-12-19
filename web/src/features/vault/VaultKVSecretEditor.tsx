import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Copy, Eye, EyeOff, KeyRound, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import { buildTemplateData, parseKVPath } from '../../lib/vaultHelpers';
import { KVDataError, kvDataToRows, kvRowsToData, maskKVData, parseKVData, type KVDataRow, type KVValueType } from './kvData';
import { copyText } from '../../lib/clipboard';
import { useI18n } from '../../lib/i18n';
import { useToast } from '../../components/Toast';
import { Badge, Button, ErrorAlert, Input, SectionTabs, Select } from '../../components/ui';
import { CodeEditor } from '../../components/CodeEditor';

export interface VaultKVItem {
  path: string;
  data: string;
  cas: number;
}

export function VaultKVReference({ mount, path, keys = [] }: { mount: string; path: string; keys?: string[] }) {
  const { locale, tr } = useI18n();
  const toast = useToast();
  const parsed = parseKVPath(`${mount.replace(/\/+$/, '')}/${path}`, mount, locale);
  const copy = (value: string) => void copyText(value).then(() => toast.success(tr('已复制', 'Copied'))).catch((ex) => toast.error(ex.message));
  return (
    <div className="space-y-4 text-xs">
      <p className="leading-5 text-slate-500 dark:text-slate-400">{tr(
        <>在联动 Role 里授权填<strong>不带 data/</strong> 的路径；在 Nomad Job 的 <code className="font-mono">template</code> 里读 KV v2 必须多加一层 <code className="font-mono">/data/</code>。</>,
        <>Use the path <strong>without data/</strong> when granting access in a Role; include <code className="font-mono">/data/</code> inside Nomad Job <code className="font-mono">template</code> blocks for KV v2.</>,
      )}</p>
      {[[tr('Role 授权路径', 'Role Policy Path'), parsed.rolePath], [tr('Job 模板读取路径', 'Job Template Path'), parsed.templatePath]].map(([label, value]) => (
        <div key={label} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
          <div className="mb-2 text-slate-500">{label}</div>
          <div className="flex items-center justify-between gap-2"><code className="min-w-0 break-all">{value}</code><Button size="sm" aria-label={tr(`复制${label}`, `Copy ${label}`)} onClick={() => copy(value)}><Copy className="h-3.5 w-3.5" /></Button></div>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => copy(buildTemplateData(parsed.templatePath, keys, 'env'))}><Copy className="h-3.5 w-3.5" />{tr('复制环境变量模板', 'Copy Env Template')}</Button>
        <Button size="sm" onClick={() => copy(buildTemplateData(parsed.templatePath, keys, 'file'))}><Copy className="h-3.5 w-3.5" />{tr('复制密码文件模板', 'Copy File Template')}</Button>
      </div>
      <Link to="/integrations" className="inline-flex items-center gap-1 text-indigo-600 hover:underline dark:text-indigo-400">{tr('去集群联动配置 Role', 'Configure Role in Integrations')}<ArrowRight className="h-3.5 w-3.5" /></Link>
    </div>
  );
}

export function VaultKVSecretEditor({ item, mount, saving, onSave, onDelete, onCancel, onDirtyChange }: {
  item: VaultKVItem;
  mount: string;
  saving: boolean;
  onSave: (path: string, data: Record<string, unknown>) => Promise<void>;
  onDelete?: () => void;
  onCancel?: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { tr } = useI18n();
  const toast = useToast();
  const isNew = item.cas === 0;
  const [path, setPath] = useState(item.path);
  const [source, setSource] = useState(item.data);
  const [rows, setRows] = useState<KVDataRow[]>(() => kvDataToRows(parseKVData(item.data)));
  const [mode, setMode] = useState<'form' | 'json'>(isNew ? 'json' : 'form');
  const [tab, setTab] = useState('data');
  const [editing, setEditing] = useState(isNew);
  const [revealed, setRevealed] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setSource(item.data);
    setRows(kvDataToRows(parseKVData(item.data)));
    setEditing(item.cas === 0);
    setRevealed(false);
    setError('');
  }, [item.data, item.cas]);
  const original = parseKVData(item.data);
  let data: Record<string, unknown> | null = null;
  let validationError: unknown;
  try {
    data = mode === 'json' ? parseKVData(source) : kvRowsToData(rows);
  } catch (ex) {
    validationError = ex;
    // Ignore incomplete JSON while user is typing.
  }
  const dirty = editing && (path !== item.path || !data || JSON.stringify(data) !== JSON.stringify(original));
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const errorMessage = (ex: unknown): string => {
    if (!(ex instanceof KVDataError)) return (ex as Error)?.message || tr('保存 Secret 失败', 'Failed to save secret');
    switch (ex.code) {
      case 'invalid_json': return tr('JSON 语法不合法，请修正后再继续', 'Invalid JSON syntax; fix it to continue');
      case 'not_object': return tr('JSON 顶层必须是对象，不能是数组、null 或其他值', 'Top-level JSON must be an object, not an array, null or another value');
      case 'empty_key': return tr('请为字段填写键名', 'Please enter a key name');
      case 'duplicate_key': return tr(`键名「${ex.key}」重复，请修改后再继续`, `Duplicate key "${ex.key}"; use a unique name`);
      case 'invalid_value': return tr(`字段「${ex.key}」的值与所选类型不符`, `Value of "${ex.key}" does not match its type`);
    }
  };
  const changeMode = (next: 'form' | 'json') => {
    if (next === mode) return;
    if (!data) { setError(errorMessage(validationError)); return; }
    if (next === 'form') setRows(kvDataToRows(data));
    else setSource(JSON.stringify(data, null, 2));
    setMode(next);
    setError('');
  };
  const reset = () => {
    setSource(item.data);
    setRows(kvDataToRows(original));
    setEditing(false);
    setRevealed(false);
    setError('');
    onDirtyChange(false);
    onCancel?.();
  };
  const save = async () => {
    if (saving) return;
    if (!path.trim().replace(/^\/+|\/+$/g, '') || path.trim().endsWith('/')) { setError(tr('请填写完整的 Secret 路径，例如 apps/postgres', 'Please enter a complete secret path, e.g. apps/postgres')); return; }
    if (!data) { setError(errorMessage(validationError)); return; }
    if (Object.keys(data).length === 0) { setError(tr('请至少填写一个字段名', 'Please add at least one field name')); return; }
    setError('');
    try {
      await onSave(path, data);
    } catch (ex) {
      setError(errorMessage(ex));
    }
  };
  const copyFullJSON = async () => {
    const payload = !editing ? JSON.stringify(original, null, 2) : data ? JSON.stringify(data, null, 2) : source;
    try {
      await copyText(payload);
      toast.success(tr('已复制完整 JSON', 'Full JSON copied'));
    } catch (ex) {
      toast.error((ex as Error)?.message || tr('复制失败', 'Copy failed'));
    }
  };
  const updateRow = (index: number, patch: Partial<KVDataRow>) => setRows((prev) => prev.map((row, i) => i === index ? { ...row, ...patch } : row));
  const inputClass = 'w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs text-slate-900 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';
  const valuesVisible = editing || revealed;

  return (
    <div className="min-w-0 space-y-4 text-xs">
      {!isNew && <>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0"><div className="mb-1 flex items-center gap-2"><KeyRound className="h-4 w-4 text-indigo-500" /><span className="break-all text-base font-semibold">{item.path.split('/').pop()}</span><Badge tone="neutral">v{item.cas}</Badge></div><code className="break-all text-slate-500">{mount.replace(/\/+$/, '')}/{item.path}</code></div>
          <div className="flex flex-wrap gap-2">
            {!editing && <Button size="sm" onClick={() => { setEditing(true); setTab('data'); }}><Pencil className="h-3.5 w-3.5" />{tr('编辑', 'Edit')}</Button>}
            {onDelete && !editing && <Button size="sm" variant="ghost" disabled={saving} aria-label={tr('删除 Secret', 'Delete Secret')} onClick={onDelete}><Trash2 className="h-3.5 w-3.5" /></Button>}
          </div>
        </div>
        <SectionTabs variant="underline" tabs={[{ id: 'data', label: tr('密钥数据', 'Secret Data') }, { id: 'reference', label: tr('Nomad 引用', 'Nomad Reference') }]} active={tab} onChange={setTab} />
      </>}
      <ErrorAlert message={error} onClose={() => setError('')} />
      {isNew && <Input label={tr('Secret 路径（不含挂载名与 data/）', 'Secret Path (without mount or data/)')} placeholder={tr('例：apps/postgres', 'e.g. apps/postgres')} value={path} disabled={saving} required onChange={(e) => setPath(e.target.value)} />}
      {tab === 'reference' ? <VaultKVReference mount={mount} path={item.path} keys={Object.keys(data || original)} /> : <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label={tr('数据展示方式', 'Data Display Mode')} className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-950">
            {(['form', 'json'] as const).map((value) => <button key={value} type="button" disabled={saving} aria-pressed={mode === value} onClick={() => changeMode(value)} className={`rounded-md px-3 py-1.5 ${mode === value ? 'bg-white font-medium text-indigo-600 shadow-sm dark:bg-slate-800 dark:text-indigo-300' : 'text-slate-500'}`}>{value === 'form' ? tr('键值对', 'Key-Value') : tr('JSON 源码', 'Raw JSON')}</button>)}
          </div>
          <div className="flex flex-wrap gap-1">
            {!editing && <>
              <Button size="sm" variant="ghost" onClick={() => setRevealed(!revealed)}>{revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}{revealed ? tr('隐藏值', 'Hide Values') : tr('显示值', 'Show Values')}</Button>
              <Button size="sm" variant="ghost" onClick={() => void copyFullJSON()}><Copy className="h-3.5 w-3.5" />{tr('复制完整 JSON', 'Copy Full JSON')}</Button>
            </>}
            {editing && mode === 'form' && <Button size="sm" disabled={saving} onClick={() => setRows((prev) => [...prev, { key: '', value: '', type: 'string' }])}><Plus className="h-3.5 w-3.5" />{tr('添加字段', 'Add Field')}</Button>}
            {editing && mode === 'json' && <>
              <Button size="sm" disabled={saving} onClick={() => { if (!data) { setError(errorMessage(validationError)); return; } setSource(JSON.stringify(data, null, 2)); setError(''); }}>{tr('格式化', 'Format')}</Button>
              <Button size="sm" disabled={saving} onClick={() => { if (!data) { setError(errorMessage(validationError)); return; } setError(''); toast.success(tr('JSON 校验通过', 'JSON is valid')); }}>{tr('校验 JSON', 'Validate JSON')}</Button>
              <Button size="sm" disabled={saving} onClick={() => void copyFullJSON()}><Copy className="h-3.5 w-3.5" />{tr('复制完整 JSON', 'Copy Full JSON')}</Button>
            </>}
          </div>
        </div>
        {mode === 'json' ? <div className="min-w-0 space-y-2 overflow-hidden">
          <CodeEditor label={tr('Secret 数据（JSON）', 'Secret Data (JSON)')} value={valuesVisible ? source : maskKVData(original)} readOnly={!editing || saving} onChange={setSource} height="300px" onVimSave={() => void save()} />
          {editing && <p role="status" className={data ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>{data ? tr(`JSON 对象 · ${Object.keys(data).length} 个字段`, `JSON object · ${Object.keys(data).length} fields`) : errorMessage(validationError)}</p>}
        </div> : <div className="space-y-3">
          {rows.length === 0 && <p className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-slate-500 dark:border-slate-800">{tr('暂无字段', 'No fields')}</p>}
          {rows.map((row, index) => <div key={index} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
            {editing ? <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2"><input aria-label={tr(`字段名 ${index + 1}`, `Key ${index + 1}`)} placeholder={tr('例：password', 'e.g. password')} value={row.key} disabled={saving} onChange={(e) => updateRow(index, { key: e.target.value })} className={`${inputClass} flex-1 basis-28`} /><div className="w-28 shrink-0"><Select size="sm" aria-label={tr(`字段类型 ${index + 1}`, `Type ${index + 1}`)} disabled={saving} value={row.type} onChange={(e) => updateRow(index, { type: e.target.value as KVValueType })}>{['string', 'number', 'boolean', 'null', 'object', 'array'].map((type) => <option key={type} value={type}>{type}</option>)}</Select></div><Button size="sm" variant="ghost" disabled={saving} aria-label={tr(`删除字段 ${index + 1}`, `Remove field ${index + 1}`)} onClick={() => setRows((prev) => prev.filter((_, i) => i !== index))}><Trash2 className="h-3.5 w-3.5" /></Button></div>
              <div className="flex items-start gap-2"><textarea rows={row.type === 'object' || row.type === 'array' ? 4 : 2} aria-label={tr(`字段值 ${index + 1}`, `Value ${index + 1}`)} value={row.value} disabled={saving} onChange={(e) => updateRow(index, { value: e.target.value })} className={inputClass} />{row.type === 'string' && <Button size="sm" disabled={saving} aria-label={tr('生成随机强密码', 'Generate random password')} onClick={() => {
                const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_';
                const bytes = crypto.getRandomValues(new Uint8Array(24));
                updateRow(index, { value: Array.from(bytes, (value) => alphabet[value % alphabet.length]).join('') });
              }}><Sparkles className="h-3.5 w-3.5" /></Button>}</div>
            </div> : <><div className="mb-2 flex min-w-0 items-center justify-between gap-2"><code className="break-all font-medium">{row.key}</code><span className="text-[10px] text-slate-400">{row.type}</span></div><pre className="whitespace-pre-wrap break-all font-mono text-slate-600 dark:text-slate-300">{valuesVisible ? row.value : '••••••••'}</pre></>}
          </div>)}
        </div>}
        {!editing && <p className="flex items-center gap-1.5 text-[11px] text-slate-400"><EyeOff className="h-3 w-3" />{tr('密钥值默认隐藏，仅在需要时显示', 'Secret values are hidden by default')}</p>}
      </>}
      {editing && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4 dark:border-slate-800"><span className="text-slate-500">{isNew ? tr('新 Secret · v1', 'New Secret · v1') : tr(`保存后将生成 v${item.cas + 1}`, `Saving creates v${item.cas + 1}`)}</span><div className="flex gap-2"><Button disabled={saving} onClick={reset}>{tr('取消', 'Cancel')}</Button><Button variant="primary" loading={saving} onClick={() => void save()}>{isNew ? tr('创建 Secret', 'Create Secret') : tr('保存 Secret', 'Save Secret')}</Button></div></div>}
    </div>
  );
}
