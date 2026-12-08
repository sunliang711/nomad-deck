import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Download, Lock } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import {
  MIN_VOLUME_PASSPHRASE,
  VolumeTransferError,
  postVolumeJSON,
  submitPostStreamingDownload,
  validateVolumeExportPassphrase,
} from '../lib/volumeTransfer';
import { useToast } from './Toast';
import { Badge, Button, ErrorAlert, Input, Modal } from './UI';

export function VolumeExportModal({
  open,
  title,
  targetLabel,
  volumeName,
  volumePath,
  sizeLabel,
  inUseItems = [],
  ticketEndpoint,
  downloadEndpoint,
  onClose,
}: {
  open: boolean;
  title: string;
  targetLabel: string;
  volumeName: string;
  volumePath?: string;
  sizeLabel?: string;
  inUseItems?: string[];
  ticketEndpoint: string;
  downloadEndpoint: string;
  onClose: () => void;
}) {
  const { tr } = useI18n();
  const toast = useToast();

  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [allowInUse, setAllowInUse] = useState(false);
  const [detectedInUse, setDetectedInUse] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [waitingStream, setWaitingStream] = useState(false);
  const [err, setErr] = useState('');
  const cancelDownloadRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!open) return;
    cancelDownloadRef.current = null;
    setPassphrase('');
    setConfirmPassphrase('');
    setAllowInUse(false);
    setDetectedInUse(inUseItems || []);
    setSubmitting(false);
    setWaitingStream(false);
    setErr('');
  }, [open, volumeName, ticketEndpoint]);

  useEffect(() => {
    return () => {
      cancelDownloadRef.current?.();
      cancelDownloadRef.current = null;
    };
  }, []);

  const activeInUse = detectedInUse.length > 0 ? detectedInUse : inUseItems;
  const needsInUseConfirm = activeInUse.length > 0;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const passErr = validateVolumeExportPassphrase(passphrase, confirmPassphrase);
    if (passErr === 'too_short') {
      setErr(tr(`归档加密口令至少需要 ${MIN_VOLUME_PASSPHRASE} 位字符`, `Archive passphrase must be at least ${MIN_VOLUME_PASSPHRASE} characters`));
      return;
    }
    if (passErr === 'mismatch') {
      setErr(tr('两次输入的归档加密口令不一致', 'Archive passphrases do not match'));
      return;
    }
    if (needsInUseConfirm && !allowInUse) {
      setErr(tr('当前卷正在被运行中的工作负载挂载，请先勾选热导出确认框', 'Volume is mounted by running workloads; please confirm hot export below'));
      return;
    }

    setSubmitting(true);
    setErr('');
    try {
      const res = await postVolumeJSON<{
        ticket: string;
        filename: string;
        encrypted: boolean;
      }>(ticketEndpoint, {
        allow_in_use: allowInUse,
        passphrase: passphrase || undefined,
      });
      setWaitingStream(true);
      const dl = submitPostStreamingDownload(downloadEndpoint, res.ticket);
      cancelDownloadRef.current = dl.cancel;
      await dl.promise;
      toast.success(
        res.encrypted
          ? tr(`已开始流式下载加密归档：${res.filename}`, `Started downloading encrypted archive: ${res.filename}`)
          : tr(`已开始流式下载归档：${res.filename}`, `Started downloading archive: ${res.filename}`),
      );
      onClose();
    } catch (ex: any) {
      if (ex instanceof VolumeTransferError && ex.code === 'volume_in_use') {
        if (ex.inUse.length > 0) {
          setDetectedInUse(ex.inUse);
        }
        setErr(ex.message);
      } else if (!(ex instanceof VolumeTransferError && ex.code === 'aborted')) {
        setErr(ex?.message || tr('发起数据卷导出失败', 'Failed to start volume export'));
      }
    } finally {
      cancelDownloadRef.current = null;
      setWaitingStream(false);
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={
        <span className="inline-flex items-center gap-2">
          <Download className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          <span>{title}</span>
        </span>
      }
      size="md"
      busy={submitting}
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-4 text-xs">
        <ErrorAlert message={err} onClose={() => setErr('')} />

        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-slate-500">{tr('目标节点', 'Target Node')}</span>
            <span className="font-medium text-slate-800 dark:text-slate-100">{targetLabel}</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-slate-500">{tr('数据卷', 'Volume')}</span>
            <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{volumeName}</span>
          </div>
          {volumePath && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-500">{tr('宿主机路径', 'Host Path')}</span>
              <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 break-all">{volumePath}</span>
            </div>
          )}
          {sizeLabel && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-500">{tr('当前大小', 'Current Size')}</span>
              <span className="font-mono text-slate-700 dark:text-slate-200">{sizeLabel}</span>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 p-3 space-y-3 dark:border-slate-800">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-100">
              <Lock className="h-3.5 w-3.5 text-slate-400" />
              <span>{tr('可选：归档加密口令', 'Optional: Archive Encryption Passphrase')}</span>
            </span>
            <Badge tone={passphrase ? 'blue' : 'neutral'}>
              {passphrase ? tr('加密归档 (.ndvol)', 'Encrypted (.ndvol)') : tr('标准归档 (.tar.gz)', 'Standard (.tar.gz)')}
            </Badge>
          </div>
          <p className="text-[11px] leading-5 text-slate-500 dark:text-slate-400">
            {tr(
              '留空将直接流式导出标准 .tar.gz（保留数字 UID/GID 与文件权限，可用系统 tar 解包）；填写至少 6 位口令将使用 Argon2id + AES-256-GCM 分块流式加密导出为 .ndvol。',
              'Leave empty to stream a standard .tar.gz (preserving numeric UID/GID and permissions). Enter at least 6 characters to stream an Argon2id + AES-256-GCM encrypted .ndvol archive.',
            )}
          </p>
          <Input
            label={tr('加密口令（可选，至少 6 位）', 'Passphrase (optional, min 6 chars)')}
            type="password"
            autoComplete="new-password"
            disabled={submitting}
            placeholder={tr('留空表示不加密', 'Leave blank for unencrypted .tar.gz')}
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
          />
          {passphrase !== '' && (
            <Input
              label={tr('确认加密口令', 'Confirm Passphrase')}
              type="password"
              autoComplete="new-password"
              required
              disabled={submitting}
              placeholder={tr('请再次输入加密口令', 'Re-enter passphrase')}
              value={confirmPassphrase}
              onChange={(e) => setConfirmPassphrase(e.target.value)}
            />
          )}
        </div>

        {needsInUseConfirm && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="space-y-1">
                <div className="font-medium">{tr('检测到运行中的工作负载正在挂载此卷', 'Active workloads are currently mounting this volume')}</div>
                <div className="flex flex-wrap gap-1">
                  {activeInUse.map((item) => (
                    <span key={item} className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px] dark:bg-amber-500/20">
                      {item}
                    </span>
                  ))}
                </div>
                <p className="text-[11px] leading-5">
                  {tr(
                    '热导出对于数据库等持续写入的卷可能导致数据文件不一致，建议先停止相关容器或 Job 后再导出。',
                    'Hot-exporting actively written volumes (such as databases) may produce inconsistent backups. Stopping the workload first is recommended.',
                  )}
                </p>
              </div>
            </div>
            <label className="flex items-start gap-2 pt-1 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                disabled={submitting}
                checked={allowInUse}
                onChange={(e) => setAllowInUse(e.target.checked)}
              />
              <span>{tr('我已知晓热导出的数据一致性风险，继续导出', 'I understand the hot-export consistency risk and want to proceed')}</span>
            </label>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          {waitingStream ? (
            <Button type="button" variant="danger" onClick={() => cancelDownloadRef.current?.()}>
              {tr('取消等待', 'Cancel')}
            </Button>
          ) : (
            <Button type="button" disabled={submitting} onClick={onClose}>
              {tr('取消', 'Cancel')}
            </Button>
          )}
          <Button type="submit" variant="primary" loading={submitting}>
            <Download className="h-3.5 w-3.5" />
            <span>
              {waitingStream
                ? tr('正在等待宿主机准备导出流…', 'Waiting for host export stream...')
                : tr('开始导出下载', 'Start Export')}
            </span>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
