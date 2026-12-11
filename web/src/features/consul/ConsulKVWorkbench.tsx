import { useCallback, useEffect, useState } from 'react';
import { Folder, Key, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { deleteConsulKV, getConsulKV, listConsulKVKeys, putConsulKV } from '../../api/consul.ts';
import { CodeEditor } from '../../components/CodeEditor';
import { Button, Card, EmptyState, ErrorAlert, Input } from '../../components/ui';
import type { ConsulPageState } from './useConsulPage';

export function ConsulKVWorkbench({ c }: { c: ConsulPageState }) {
  const { selectedId, cluster, isAdmin, askConfirm, toast, tr } = c;
  const [prefix, setPrefix] = useState('');
  const [keys, setKeys] = useState<string[]>([]);
  const [editKey, setEditKey] = useState('');
  const [editValue, setEditValue] = useState('');
  const [editFlags, setEditFlags] = useState('0');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const loadKeys = useCallback(async (pfx = prefix) => {
    if (!selectedId || cluster?.init_state !== 'initialized') return;
    setLoading(true);
    setErr('');
    try {
      const r = await listConsulKVKeys(selectedId, pfx);
      setKeys(r.keys || []);
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : tr('读取 Consul KV 目录失败', 'Failed to list Consul KV keys'));
    } finally {
      setLoading(false);
    }
  }, [selectedId, cluster?.init_state, prefix, tr]);

  useEffect(() => {
    void loadKeys('');
    setPrefix('');
    setEditKey('');
    setEditValue('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, cluster?.init_state]);

  const openEntry = async (key: string) => {
    if (key.endsWith('/')) {
      setPrefix(key);
      await loadKeys(key);
      return;
    }
    setErr('');
    if (!isAdmin) {
      // Values may hold secrets; only administrators read them.
      setEditKey(key);
      setEditValue(tr('# 仅管理员可查看 KV 值', '# Only administrators can view KV values'));
      setEditFlags('0');
      return;
    }
    try {
      const r = await getConsulKV(selectedId, key);
      setEditKey(r.entry.Key);
      setEditValue(r.entry.Value || '');
      setEditFlags(String(r.entry.Flags || 0));
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : tr('读取 KV 值失败', 'Failed to load KV value'));
    }
  };

  const saveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editKey.trim()) return;
    setSaving(true);
    setErr('');
    try {
      await putConsulKV(selectedId, editKey.trim(), editValue, Number(editFlags) || 0);
      toast.success(tr('Consul KV 已保存', 'Consul KV saved'));
      await loadKeys(prefix);
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : tr('写入 KV 失败', 'Failed to write KV'));
    } finally {
      setSaving(false);
    }
  };

  const removeEntry = async (key: string, recurse = false) => {
    const ok = await askConfirm(
      tr(`确认删除 Consul KV「${key}」${recurse ? '（含子路径）' : ''}？`, `Delete Consul KV "${key}"${recurse ? ' (recursive)' : ''}?`),
      { title: tr('删除 KV', 'Delete KV'), danger: true },
    );
    if (!ok) return;
    try {
      await deleteConsulKV(selectedId, key, recurse);
      if (editKey === key) {
        setEditKey('');
        setEditValue('');
      }
      toast.success(tr('已删除', 'Deleted'));
      await loadKeys(prefix);
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : tr('删除失败', 'Failed to delete KV'));
    }
  };

  if (cluster?.init_state !== 'initialized') {
    return (
      <Card>
        <EmptyState title={tr('集群尚未部署完成', 'Cluster Not Initialized')} description={tr('部署并初始化 Consul 集群后即可读写 KV。', 'Deploy and initialize Consul before accessing KV.')} />
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <ErrorAlert message={err} onClose={() => setErr('')} />
      <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
        <Card
          title={tr('Consul KV 目录', 'Consul KV Store')}
          actions={
            <div className="flex gap-1.5">
              {prefix && (
                <Button
                  size="sm"
                  onClick={() => {
                    const stripped = prefix.replace(/\/$/, '');
                    const parent = stripped.includes('/') ? stripped.slice(0, stripped.lastIndexOf('/') + 1) : '';
                    setPrefix(parent);
                    void loadKeys(parent);
                  }}
                >
                  ..
                </Button>
              )}
              <Button size="sm" loading={loading} onClick={() => void loadKeys(prefix)}>
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
              {isAdmin && (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    setEditKey(prefix ? `${prefix}new-key` : 'apps/demo/config');
                    setEditValue('');
                    setEditFlags('0');
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          }
        >
          <div className="mb-2 text-[11px] font-mono text-slate-500">/{prefix}</div>
          <div className="space-y-1 text-xs">
            {keys.length === 0 && <p className="py-4 text-center text-slate-500">{tr('当前前缀下暂无 Key', 'No keys under current prefix')}</p>}
            {keys.map((k) => {
              const isDir = k.endsWith('/');
              return (
                <div key={k} className="flex items-center justify-between gap-1 rounded border border-slate-200 px-2.5 py-2 dark:border-slate-700">
                  <button type="button" onClick={() => void openEntry(k)} className="flex min-w-0 flex-1 items-center gap-2 text-left font-mono hover:text-indigo-600">
                    {isDir ? <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" /> : <Key className="h-3.5 w-3.5 shrink-0 text-indigo-500" />}
                    <span className="truncate">{k}</span>
                  </button>
                  {isAdmin && (
                    <button type="button" onClick={() => void removeEntry(k, isDir)} className="text-slate-400 hover:text-rose-500" title={tr('删除', 'Delete')}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </Card>

        <Card title={editKey ? `${tr('编辑 Key', 'Edit Key')}: ${editKey}` : tr('新建 / 编辑 KV', 'Create / Edit KV')}>
          <form className="space-y-3 text-xs" onSubmit={(e) => void saveEntry(e)}>
            <div className="grid gap-3 sm:grid-cols-[1fr_140px]">
              <Input
                label={tr('Key 路径', 'Key Path')}
                placeholder={tr('例：apps/demo/message', 'e.g. apps/demo/message')}
                value={editKey}
                disabled={!isAdmin}
                onChange={(e) => setEditKey(e.target.value)}
              />
              <Input
                label="Flags (uint64)"
                type="number"
                min={0}
                value={editFlags}
                disabled={!isAdmin}
                onChange={(e) => setEditFlags(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <div className="font-medium text-slate-700 dark:text-slate-300">{tr('Value 内容', 'Value')}</div>
              <CodeEditor value={editValue} onChange={setEditValue} height="220px" readOnly={!isAdmin} />
            </div>
            {isAdmin && (
              <div className="flex justify-end">
                <Button type="submit" variant="primary" loading={saving} disabled={!editKey.trim()}>
                  {tr('保存 KV', 'Save KV')}
                </Button>
              </div>
            )}
          </form>
        </Card>
      </div>
    </div>
  );
}
