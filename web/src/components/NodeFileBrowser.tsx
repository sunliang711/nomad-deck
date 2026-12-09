import React, { useEffect, useState } from 'react';
import { ArrowUp, Check, FileArchive, Folder, Loader2, Lock, RefreshCw } from 'lucide-react';
import { apiGet, fmtBytes, fmtTime } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { isEncryptedVolumeArchiveName } from '../lib/volumeTransfer';
import { Badge, Button, ErrorAlert } from './UI';

export interface NodeFSEntry {
  name: string;
  path: string;
  is_dir: boolean;
  is_symlink: boolean;
  size: number;
  mod_time?: string;
  is_archive: boolean;
}

interface NodeFSBrowseResult {
  node_id: string;
  node_name: string;
  path: string;
  parent: string;
  shortcuts: string[];
  truncated: boolean;
  entries: NodeFSEntry[];
}

export function NodeFileBrowser({
  nodeId,
  selectedPath,
  onSelectPath,
  disabled = false,
}: {
  nodeId: string;
  selectedPath: string;
  onSelectPath: (filePath: string, isEncrypted: boolean) => void;
  disabled?: boolean;
}) {
  const { locale, tr } = useI18n();
  const [currentPath, setCurrentPath] = useState('/opt/nomad-deck');
  const [pathInput, setPathInput] = useState('/opt/nomad-deck');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<NodeFSBrowseResult | null>(null);
  const [err, setErr] = useState('');

  const loadDir = async (targetPath: string) => {
    if (!nodeId) return;
    setLoading(true);
    setErr('');
    try {
      const q = targetPath ? `?path=${encodeURIComponent(targetPath)}` : '';
      const res = await apiGet<NodeFSBrowseResult>(`/api/v1/nodes/${encodeURIComponent(nodeId)}/fs/browse${q}`);
      setData(res);
      setCurrentPath(res.path);
      setPathInput(res.path);
    } catch (ex: any) {
      setErr(ex?.message || tr('浏览节点目录失败', 'Failed to browse node directory'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDir('/opt/nomad-deck');
  }, [nodeId]);

  const handleGo = (e: React.FormEvent) => {
    e.preventDefault();
    const next = pathInput.trim();
    if (!next) return;
    void loadDir(next);
  };

  return (
    <div className="space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] text-slate-500">{tr('快捷目录：', 'Shortcuts:')}</span>
        {(data?.shortcuts || ['/opt/nomad-deck', '/var/backups', '/tmp', '/mnt']).map((sc) => (
          <button
            key={sc}
            type="button"
            disabled={disabled || loading}
            onClick={() => void loadDir(sc)}
            className={`rounded-md border px-2 py-0.5 font-mono text-[11px] transition ${
              currentPath === sc
                ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            {sc}
          </button>
        ))}
      </div>

      <div className="flex items-center gap-1.5">
        <Button
          size="sm"
          type="button"
          disabled={disabled || loading || !data?.parent}
          title={tr('返回上级目录', 'Up to parent directory')}
          onClick={() => data?.parent && void loadDir(data.parent)}
        >
          <ArrowUp className="h-3.5 w-3.5" />
        </Button>
        <input
          type="text"
          value={pathInput}
          disabled={disabled || loading}
          onChange={(e) => setPathInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void loadDir(pathInput.trim());
            }
          }}
          placeholder={tr('例：/var/backups', 'e.g. /var/backups')}
          className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
        />
        <Button size="sm" type="button" disabled={disabled || loading} onClick={handleGo}>
          {tr('跳转', 'Go')}
        </Button>
        <Button
          size="sm"
          type="button"
          disabled={disabled || loading}
          title={tr('刷新目录', 'Refresh directory')}
          onClick={() => void loadDir(currentPath)}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      <ErrorAlert message={err} onClose={() => setErr('')} />

      <div className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950/60 overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/80 px-3 py-1.5 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-900/70">
          <span className="truncate font-mono">{data?.path || currentPath}</span>
          <span className="shrink-0">{tr('仅可选择 .tar.gz / .tgz / .tar / .ndvol 归档文件', 'Select .tar.gz / .tgz / .tar / .ndvol archive files')}</span>
        </div>
        <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{tr('正在读取节点目录…', 'Loading directory...')}</span>
            </div>
          ) : !data || data.entries.length === 0 ? (
            <div className="py-6 text-center text-slate-500">
              {tr('当前目录为空', 'Directory is empty')}
            </div>
          ) : (
            data.entries.map((entry) => {
              const selected = !entry.is_dir && selectedPath === entry.path;
              const selectable = !entry.is_dir && entry.is_archive;
              const encrypted = selectable && isEncryptedVolumeArchiveName(entry.name);
              return (
                <button
                  key={entry.path}
                  type="button"
                  disabled={disabled || (!entry.is_dir && !selectable)}
                  onClick={() => {
                    if (entry.is_dir) {
                      void loadDir(entry.path);
                    } else if (selectable) {
                      onSelectPath(entry.path, encrypted);
                    }
                  }}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition ${
                    selected
                      ? 'bg-indigo-50 text-indigo-900 dark:bg-indigo-500/20 dark:text-indigo-100'
                      : entry.is_dir || selectable
                        ? 'hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-800 dark:text-slate-200'
                        : 'text-slate-400 dark:text-slate-600 cursor-not-allowed'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {entry.is_dir ? (
                      <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                    ) : (
                      <FileArchive className={`h-3.5 w-3.5 shrink-0 ${selectable ? 'text-indigo-500' : 'text-slate-400'}`} />
                    )}
                    <span className="truncate font-mono">{entry.name}</span>
                    {encrypted && (
                      <Badge tone="blue">
                        <Lock className="mr-0.5 inline h-2.5 w-2.5" />
                        {tr('加密', 'Encrypted')}
                      </Badge>
                    )}
                    {selected && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />}
                  </div>
                  <div className="flex shrink-0 items-center gap-3 text-[11px] text-slate-500">
                    {!entry.is_dir && <span className="font-mono tabular-nums">{fmtBytes(entry.size)}</span>}
                    {entry.mod_time && <span className="hidden sm:inline">{fmtTime(entry.mod_time, locale)}</span>}
                  </div>
                </button>
              );
            })
          )}
        </div>
        {data?.truncated && (
          <div className="border-t border-amber-200 bg-amber-50/70 px-3 py-1.5 text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            {tr('目录条目超过 500 项已截断，可通过上方路径输入框直接跳转到子目录或输入完整路径。', 'Directory truncated at 500 entries; jump to a subdirectory or enter the path directly.')}
          </div>
        )}
      </div>

      <div className="space-y-1">
        <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
          {tr('已选节点归档路径（也可直接手动输入完整文件路径）', 'Selected node archive path (or type full file path manually)')}
        </label>
        <input
          type="text"
          value={selectedPath}
          disabled={disabled}
          onChange={(e) => onSelectPath(e.target.value, isEncryptedVolumeArchiveName(e.target.value))}
          placeholder={tr('例：/var/backups/pgdata-20261208.tar.gz', 'e.g. /var/backups/pgdata-20261208.tar.gz')}
          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
        />
      </div>
    </div>
  );
}
