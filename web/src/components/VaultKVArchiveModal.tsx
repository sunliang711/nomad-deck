import React, { useState } from 'react';
import { apiDownload, apiUpload } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { Button, ErrorAlert, Input, Modal } from './UI';

export interface VaultKVArchiveTarget {
  operation: 'export' | 'import';
  clusterId: string;
  mount: string;
  directory: string;
}

interface ImportResult {
  imported: number;
  skipped: number;
  failed: string[];
}

const MAX_ARCHIVE_SIZE = 16 * 1024 * 1024;

export function VaultKVArchiveModal({ target, onClose, onImported }: {
  target: VaultKVArchiveTarget;
  onClose: () => void;
  onImported: () => void;
}) {
  const { tr } = useI18n();
  const [file, setFile] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const importing = target.operation === 'import';
  const tooLarge = file !== null && file.size > MAX_ARCHIVE_SIZE;
  const endpoint = `/api/v1/vault/${encodeURIComponent(target.clusterId)}/kv/${target.operation}?${new URLSearchParams({ mount: target.mount, path: target.directory })}`;

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || result || tooLarge || (importing && !file)) return;
    setBusy(true);
    setError('');
    try {
      if (importing && file) {
        const next = await apiUpload<ImportResult>(endpoint, [['passphrase', passphrase]], file);
        setResult(next);
        setPassphrase('');
        setFile(null);
        onImported();
      } else {
        await apiDownload(endpoint, { passphrase });
        onClose();
      }
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : tr('KV 文件传输失败', 'KV file transfer failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open size="md" title={importing ? tr('导入 KV', 'Import KV') : tr('导出 KV', 'Export KV')} onClose={onClose} busy={busy}>
      <form className="space-y-4" onSubmit={(event) => void submit(event)}>
        <div className="rounded-lg bg-slate-50 px-3 py-2.5 text-xs dark:bg-slate-800/80">
          <p className="font-medium text-slate-700 dark:text-slate-200">
            {importing ? tr('导入到此目录', 'Destination directory') : tr('导出目录', 'Source directory')}
          </p>
          <p className="mt-1 wrap-anywhere font-mono text-slate-600 dark:text-slate-300">
            {target.mount}/{target.directory ? `${target.directory}/` : ''}
          </p>
        </div>
        <ErrorAlert message={tooLarge ? tr('KV 备份文件最大为 16 MiB', 'The maximum KV backup size is 16 MiB') : error} />
        {result ? (
          <div role="status" className="space-y-2 text-sm text-slate-700 dark:text-slate-200">
            <p>{tr(`已导入 ${result.imported} 条 · 同名跳过 ${result.skipped} 条 · 失败 ${result.failed.length} 条`, `Imported ${result.imported} · Skipped ${result.skipped} existing · Failed ${result.failed.length}`)}</p>
            {result.failed.length > 0 && (
              <ul tabIndex={0} aria-label={tr('导入失败的路径', 'Paths that failed to import')} className="max-h-40 overflow-auto rounded-lg bg-amber-50 p-2 font-mono text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                {result.failed.map((path) => <li key={path} className="wrap-anywhere">{path}</li>)}
              </ul>
            )}
          </div>
        ) : (
          <>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {importing
                ? tr('保留备份中的相对路径，跳过目标目录中已存在的密钥。', 'Relative paths are preserved. Existing secrets in the destination are skipped.')
                : tr('包含此目录及其子目录中每条密钥的当前版本。', 'Includes the current version of each secret in this directory and its subdirectories.')}
            </p>
            {importing && (
              <Input
                type="file"
                label={tr('KV 备份文件', 'KV Backup File')}
                accept=".json,.ndkv"
                required
                disabled={busy}
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  setError('');
                }}
              />
            )}
            <Input
              type="password"
              label={tr('备份密码（可选）', 'Backup Password (Optional)')}
              hint={importing
                ? tr('加密备份需填写导出时设置的密码。', 'For encrypted backups, use the password set when exporting.')
                : tr('填写密码会加密备份。留空则下载包含密钥内容的明文 JSON。', 'Enter a password to encrypt the backup. A blank password downloads plaintext JSON containing the secret values.')}
              autoComplete={importing ? 'off' : 'new-password'}
              maxLength={1024}
              value={passphrase}
              disabled={busy}
              onChange={(event) => setPassphrase(event.target.value)}
            />
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" disabled={busy} onClick={onClose}>{result ? tr('关闭', 'Close') : tr('取消', 'Cancel')}</Button>
          {!result && (
            <Button type="submit" variant="primary" loading={busy} disabled={tooLarge || (importing && !file)}>
              {importing ? tr('开始导入', 'Import') : tr('下载备份', 'Download Backup')}
            </Button>
          )}
        </div>
      </form>
    </Modal>
  );
}
