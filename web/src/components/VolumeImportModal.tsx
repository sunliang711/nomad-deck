import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, FileArchive, FolderSearch, KeyRound, Lock, ShieldAlert, Upload } from 'lucide-react';
import { fmtBytes } from '../lib/api';
import { useI18n } from '../lib/i18n';
import {
  DOCKER_VOLUME_NAME_RE,
  MAX_VOLUME_UPLOAD_BYTES,
  VolumeTransferError,
  isEncryptedVolumeArchiveName,
  isSupportedVolumeArchiveName,
  postVolumeJSON,
  uploadVolumeWithProgress,
  type UploadProgressInfo,
} from '../lib/volumeTransfer';
import { NodeFileBrowser } from './NodeFileBrowser';
import { Badge, Button, ErrorAlert, Input, Modal } from './UI';

export function VolumeImportModal({
  open,
  kind,
  title,
  nodeId,
  targetLabel,
  initialVolumeName,
  allowEditVolumeName = false,
  existingVolumes = [],
  volumePath,
  readOnlyForJobs = false,
  dirExists = true,
  nonEmpty = true,
  inUseItems = [],
  nomadUnreachableWarning = '',
  buildImportEndpoint,
  onClose,
  onSubmitted,
}: {
  open: boolean;
  kind: 'docker_local' | 'nomad_host';
  title: string;
  nodeId: string;
  targetLabel: string;
  initialVolumeName: string;
  allowEditVolumeName?: boolean;
  existingVolumes?: Array<{ name: string; nonEmpty: boolean }>;
  volumePath?: string;
  readOnlyForJobs?: boolean;
  dirExists?: boolean;
  nonEmpty?: boolean;
  inUseItems?: string[];
  nomadUnreachableWarning?: string;
  buildImportEndpoint: (volumeName: string) => string;
  onClose: () => void;
  onSubmitted: (taskId: string, volumeName: string) => void;
}) {
  const { tr } = useI18n();
  const abortRef = useRef<(() => void) | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceMode, setSourceMode] = useState<'upload' | 'node_local'>('upload');
  const [volumeName, setVolumeName] = useState(initialVolumeName);
  const [importMode, setImportMode] = useState<'replace' | 'merge'>('replace');
  const [createDir, setCreateDir] = useState(true);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [localPath, setLocalPath] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [serverRequestedPassword, setServerRequestedPassword] = useState(false);
  const [allowUnverifiedAllocs, setAllowUnverifiedAllocs] = useState(false);
  const [needsUnverifiedConfirm, setNeedsUnverifiedConfirm] = useState(false);
  const [detectedInUse, setDetectedInUse] = useState<string[]>([]);
  const [progress, setProgress] = useState<UploadProgressInfo | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open) return;
    abortRef.current = null;
    setSourceMode('upload');
    setVolumeName(initialVolumeName);
    setImportMode('replace');
    setCreateDir(true);
    setSelectedFile(null);
    setLocalPath('');
    setPassphrase('');
    setCurrentPassword('');
    setServerRequestedPassword(false);
    setAllowUnverifiedAllocs(false);
    setNeedsUnverifiedConfirm(Boolean(nomadUnreachableWarning));
    setDetectedInUse(inUseItems || []);
    setProgress(null);
    setSubmitting(false);
    setErr('');
  }, [open, initialVolumeName, nodeId, nomadUnreachableWarning]);

  useEffect(() => {
    return () => {
      abortRef.current?.();
      abortRef.current = null;
    };
  }, []);

  const trimmedVolName = volumeName.trim();
  const matchedExistingVolume = useMemo(
    () => existingVolumes.find((v) => v.name === trimmedVolName) || null,
    [existingVolumes, trimmedVolName],
  );
  const targetExists = useMemo(() => {
    if (kind === 'nomad_host') return dirExists;
    if (!allowEditVolumeName) return true;
    return matchedExistingVolume !== null;
  }, [kind, dirExists, allowEditVolumeName, matchedExistingVolume]);

  const effectiveNonEmpty = useMemo(() => {
    if (kind === 'docker_local' && allowEditVolumeName) {
      return matchedExistingVolume ? matchedExistingVolume.nonEmpty : false;
    }
    return nonEmpty;
  }, [kind, allowEditVolumeName, matchedExistingVolume, nonEmpty]);

  const requiresCurrentPassword = useMemo(() => {
    if (serverRequestedPassword) return true;
    if (!targetExists) return false;
    return importMode === 'replace' || effectiveNonEmpty;
  }, [serverRequestedPassword, targetExists, importMode, effectiveNonEmpty]);

  const activeArchiveName = sourceMode === 'upload' ? (selectedFile?.name || '') : localPath;
  const archiveLooksEncrypted = isEncryptedVolumeArchiveName(activeArchiveName);
  const activeInUse = detectedInUse.length > 0 ? detectedInUse : inUseItems;
  const blockedByInUse = activeInUse.length > 0;

  const handleFilePick = (file: File | null) => {
    setErr('');
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_VOLUME_UPLOAD_BYTES) {
      setErr(tr('上传文件超过 10 GiB 上限；超大归档建议先放到目标节点，再切换为「选择节点路径」导入', 'File exceeds the 10 GiB upload limit; for larger archives, place it on the node and use "Node Local Path"'));
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (blockedByInUse) {
      setErr(tr('目标卷正被运行中的工作负载占用，请先停止相关容器或 Job 后再导入', 'Volume is in use by running workloads; stop them before importing'));
      return;
    }
    if (!trimmedVolName) {
      setErr(tr('请输入目标数据卷名称', 'Please enter target volume name'));
      return;
    }
    if (kind === 'docker_local' && !DOCKER_VOLUME_NAME_RE.test(trimmedVolName)) {
      setErr(tr('数据卷名称仅支持字母、数字、点、下划线和连字符，且需以字母或数字开头', 'Volume name must start with alphanumeric and contain only letters, digits, ., _, -'));
      return;
    }
    if (sourceMode === 'upload') {
      if (!selectedFile) {
        setErr(tr('请选择要上传的归档文件（.tar.gz / .tgz / .tar / .ndvol）', 'Please choose an archive file (.tar.gz / .tgz / .tar / .ndvol)'));
        return;
      }
      if (!isSupportedVolumeArchiveName(selectedFile.name)) {
        setErr(tr('仅支持 .tar.gz、.tgz、.tar 或 .ndvol 归档文件', 'Only .tar.gz, .tgz, .tar, or .ndvol archive files are supported'));
        return;
      }
    } else {
      if (!localPath.trim().startsWith('/')) {
        setErr(tr('请选择或输入节点上的绝对归档文件路径', 'Please select or enter an absolute archive path on the node'));
        return;
      }
    }
    if (archiveLooksEncrypted && !passphrase) {
      setErr(tr('所选归档为加密格式（.ndvol），请输入归档解密口令', 'Encrypted archive (.ndvol) requires a decryption passphrase'));
      return;
    }
    if (requiresCurrentPassword && !currentPassword) {
      setErr(tr('覆盖或替换已有卷数据需要验证当前登录账号密码', 'Current account password is required when modifying an existing volume'));
      return;
    }
    if (kind === 'nomad_host' && needsUnverifiedConfirm && !allowUnverifiedAllocs) {
      setErr(tr('无法连接 Nomad API 检查占用，请先勾选下方风险确认框', 'Nomad API is unreachable; check the confirmation box below to proceed'));
      return;
    }

    const endpoint = buildImportEndpoint(trimmedVolName);
    setSubmitting(true);
    setErr('');
    setProgress(null);

    try {
      let res: { task?: { id: string } };
      if (sourceMode === 'upload' && selectedFile) {
        const fields: Array<[string, string]> = [];
        if (kind === 'docker_local') {
          fields.push(['volume_name', trimmedVolName]);
          fields.push(['mode', importMode]);
          fields.push(['create_if_missing', allowEditVolumeName ? 'true' : 'false']);
        } else {
          fields.push(['mode', importMode]);
          fields.push(['create_dir', createDir ? 'true' : 'false']);
          fields.push(['allow_unverified_allocs', allowUnverifiedAllocs ? 'true' : 'false']);
        }
        if (passphrase) fields.push(['passphrase', passphrase]);
        if (currentPassword) fields.push(['current_password', currentPassword]);

        const req = uploadVolumeWithProgress<{ task?: { id: string } }>(
          endpoint,
          fields,
          selectedFile,
          (info) => setProgress(info),
        );
        abortRef.current = req.abort;
        res = await req.promise;
      } else {
        const payload: Record<string, any> =
          kind === 'docker_local'
            ? {
                volume_name: trimmedVolName,
                mode: importMode,
                create_if_missing: allowEditVolumeName,
                local_path: localPath.trim(),
                passphrase: passphrase || undefined,
                current_password: currentPassword || undefined,
              }
            : {
                mode: importMode,
                create_dir: createDir,
                allow_unverified_allocs: allowUnverifiedAllocs,
                local_path: localPath.trim(),
                passphrase: passphrase || undefined,
                current_password: currentPassword || undefined,
              };
        res = await postVolumeJSON<{ task?: { id: string } }>(endpoint, payload);
      }
      if (res?.task?.id) {
        onSubmitted(res.task.id, trimmedVolName);
      }
      onClose();
    } catch (ex: any) {
      if (ex instanceof VolumeTransferError) {
        if (ex.code === 'volume_in_use' && ex.inUse.length > 0) {
          setDetectedInUse(ex.inUse);
        } else if (ex.code === 'nomad_unreachable') {
          setNeedsUnverifiedConfirm(true);
        } else if (ex.status === 403 && (ex.code === 'wrong_current_password' || ex.code === 'password_required')) {
          setServerRequestedPassword(true);
        }
        setErr(ex.message);
      } else {
        setErr(ex?.message || tr('导入数据卷失败', 'Failed to import volume'));
      }
    } finally {
      abortRef.current = null;
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={
        <span className="inline-flex items-center gap-2">
          <Upload className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          <span>{title}</span>
        </span>
      }
      size="lg"
      busy={submitting}
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-xs">
        <ErrorAlert message={err} onClose={() => setErr('')} />

        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-slate-500">{tr('目标节点', 'Target Node')}</span>
            <span className="font-medium text-slate-800 dark:text-slate-100">{targetLabel}</span>
          </div>
          {!allowEditVolumeName && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-500">{tr('目标数据卷', 'Target Volume')}</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{trimmedVolName}</span>
            </div>
          )}
          {volumePath && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-500">{tr('宿主机路径', 'Host Path')}</span>
              <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 break-all">{volumePath}</span>
            </div>
          )}
          {readOnlyForJobs && (
            <div className="pt-1 text-[11px] text-blue-700 dark:text-blue-300">
              {tr('说明：此 Host Volume 对 Nomad Job 为只读（read_only），管理员导入可用于预置或更新只读数据。', 'Note: This Host Volume is read_only for Nomad Jobs; admin import seeds or updates its read-only contents.')}
            </div>
          )}
        </div>

        {blockedByInUse && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-rose-800 space-y-1.5 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            <div className="flex items-center gap-1.5 font-semibold">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>{tr('目标卷正被运行中的工作负载挂载，已阻止导入', 'Volume is mounted by running workloads; import is blocked')}</span>
            </div>
            <div className="flex flex-wrap gap-1">
              {activeInUse.map((item) => (
                <span key={item} className="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-[11px] dark:bg-rose-500/20">
                  {item}
                </span>
              ))}
            </div>
            <p className="text-[11px]">
              {tr('请先停止上述容器或 Nomad Job，再重新打开导入弹窗。', 'Please stop the containers or Nomad Jobs above before importing.')}
            </p>
          </div>
        )}

        {allowEditVolumeName && (
          <Input
            label={tr('目标 Docker Local Volume 名称', 'Target Docker Local Volume Name')}
            required
            disabled={submitting}
            placeholder={tr('例如 pgdata-restored（不存在时将自动新建）', 'e.g. pgdata-restored (auto-created if missing)')}
            value={volumeName}
            onChange={(e) => setVolumeName(e.target.value)}
            hint={
              trimmedVolName
                ? targetExists
                  ? tr('同名卷已存在，将导入到该已有卷中', 'Volume already exists; archive will be imported into it')
                  : tr('同名卷不存在，将自动创建 local 驱动数据卷并导入', 'Volume does not exist; a new local volume will be created')
                : tr('仅支持字母、数字、点、下划线与连字符', 'Letters, digits, dot, underscore, and hyphen only')
            }
          />
        )}

        {/* Source selector */}
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setSourceMode('upload')}
              className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 font-medium transition ${
                sourceMode === 'upload'
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/15 dark:text-indigo-200'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
              }`}
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{tr('上传本地文件', 'Upload Archive')}</span>
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => setSourceMode('node_local')}
              className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 font-medium transition ${
                sourceMode === 'node_local'
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/15 dark:text-indigo-200'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
              }`}
            >
              <FolderSearch className="h-3.5 w-3.5" />
              <span>{tr('选择节点路径', 'Browse Node Path')}</span>
            </button>
          </div>

          {sourceMode === 'upload' ? (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (submitting) return;
                const f = e.dataTransfer.files?.[0] || null;
                handleFilePick(f);
              }}
              className="rounded-xl border border-dashed border-slate-300 bg-slate-50/50 p-4 text-center space-y-2 dark:border-slate-700 dark:bg-slate-950/30"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".tar.gz,.tgz,.tar,.ndvol,application/gzip,application/x-tar,application/octet-stream"
                className="hidden"
                disabled={submitting}
                onChange={(e) => handleFilePick(e.target.files?.[0] || null)}
              />
              {selectedFile ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-left rounded-lg border border-indigo-200 bg-white px-3 py-2 dark:border-indigo-500/30 dark:bg-slate-900">
                  <div className="flex min-w-0 items-center gap-2">
                    <FileArchive className="h-4 w-4 shrink-0 text-indigo-500" />
                    <div className="min-w-0">
                      <div className="truncate font-mono font-medium text-slate-800 dark:text-slate-100">{selectedFile.name}</div>
                      <div className="text-[11px] text-slate-500">{fmtBytes(selectedFile.size)}</div>
                    </div>
                    {archiveLooksEncrypted && (
                      <Badge tone="blue">
                        <Lock className="mr-0.5 inline h-2.5 w-2.5" />
                        {tr('加密', 'Encrypted')}
                      </Badge>
                    )}
                  </div>
                  <Button size="sm" type="button" disabled={submitting} onClick={() => fileInputRef.current?.click()}>
                    {tr('更换文件', 'Change')}
                  </Button>
                </div>
              ) : (
                <>
                  <FileArchive className="mx-auto h-6 w-6 text-slate-400" />
                  <div className="text-slate-600 dark:text-slate-300">
                    {tr('拖拽归档文件到此处，或', 'Drop an archive file here, or')}{' '}
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => fileInputRef.current?.click()}
                      className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      {tr('点击选择文件', 'browse files')}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    {tr('支持 .tar.gz / .tgz / .tar / .ndvol；浏览器上传上限 10 GiB，解压上限 50 GiB', 'Supports .tar.gz / .tgz / .tar / .ndvol; max 10 GiB upload, 50 GiB extracted')}
                  </p>
                </>
              )}
            </div>
          ) : (
            <NodeFileBrowser
              nodeId={nodeId}
              selectedPath={localPath}
              disabled={submitting}
              onSelectPath={(p) => setLocalPath(p)}
            />
          )}
        </div>

        {/* Import mode */}
        <div className="space-y-1.5">
          <div className="font-medium text-slate-800 dark:text-slate-200">{tr('导入模式', 'Import Mode')}</div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label
              className={`flex items-start gap-2 rounded-xl border p-2.5 cursor-pointer transition ${
                importMode === 'replace'
                  ? 'border-indigo-400 bg-indigo-50/50 dark:border-indigo-500/60 dark:bg-indigo-500/10'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <input
                type="radio"
                name="volume-import-mode"
                className="mt-0.5"
                disabled={submitting}
                checked={importMode === 'replace'}
                onChange={() => setImportMode('replace')}
              />
              <div>
                <div className="font-medium text-slate-800 dark:text-slate-100">{tr('清空替换（推荐）', 'Replace (Recommended)')}</div>
                <div className="text-[11px] text-slate-500">
                  {tr('先备份原内容再解压，失败时自动回滚；不删除挂载点目录本身', 'Backs up existing files before extracting with automatic rollback on failure; preserves mountpoint directory')}
                </div>
              </div>
            </label>
            <label
              className={`flex items-start gap-2 rounded-xl border p-2.5 cursor-pointer transition ${
                importMode === 'merge'
                  ? 'border-indigo-400 bg-indigo-50/50 dark:border-indigo-500/60 dark:bg-indigo-500/10'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <input
                type="radio"
                name="volume-import-mode"
                className="mt-0.5"
                disabled={submitting}
                checked={importMode === 'merge'}
                onChange={() => setImportMode('merge')}
              />
              <div>
                <div className="font-medium text-slate-800 dark:text-slate-100">{tr('合并覆盖', 'Merge')}</div>
                <div className="text-[11px] text-slate-500">
                  {tr('保留卷中未出现在归档内的文件，仅覆盖同名文件', 'Keeps existing files not in the archive and overwrites matching paths')}
                </div>
              </div>
            </label>
          </div>
          {kind === 'nomad_host' && !dirExists && (
            <label className="inline-flex items-center gap-2 pt-1 text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                disabled={submitting}
                checked={createDir}
                onChange={(e) => setCreateDir(e.target.checked)}
              />
              <span>{tr('目标宿主机目录尚不存在，导入前自动创建目录', 'Target host directory does not exist yet; create it automatically before import')}</span>
            </label>
          )}
        </div>

        {/* Optional decryption passphrase */}
        <Input
          label={
            archiveLooksEncrypted
              ? tr('归档解密口令（加密归档 .ndvol 必填）', 'Archive Decryption Passphrase (required for .ndvol)')
              : tr('归档解密口令（可选，仅加密归档需要）', 'Archive Decryption Passphrase (optional, for encrypted archives)')
          }
          type="password"
          autoComplete="off"
          required={archiveLooksEncrypted}
          disabled={submitting}
          placeholder={archiveLooksEncrypted ? tr('请输入导出时设置的口令', 'Enter passphrase used during export') : tr('明文 .tar.gz / .tar 留空即可', 'Leave blank for plain .tar.gz / .tar')}
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
        />

        {kind === 'nomad_host' && needsUnverifiedConfirm && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{nomadUnreachableWarning || tr('当前无法连接 Nomad API 核验运行中实例占用。', 'Unable to reach Nomad API to verify running allocation usage.')}</span>
            </div>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                disabled={submitting}
                checked={allowUnverifiedAllocs}
                onChange={(e) => setAllowUnverifiedAllocs(e.target.checked)}
              />
              <span>{tr('我已确认该 Host Volume 当前未被运行中的任务挂载，继续导入', 'I have verified no running task mounts this Host Volume and want to continue')}</span>
            </label>
          </div>
        )}

        {requiresCurrentPassword && (
          <div className="rounded-xl border border-amber-200/80 bg-amber-50/60 p-3 space-y-2 dark:border-amber-500/30 dark:bg-amber-500/10">
            <div className="flex items-center gap-1.5 font-medium text-amber-900 dark:text-amber-200">
              <KeyRound className="h-3.5 w-3.5" />
              <span>{tr('高危写入确认：请输入当前登录账号密码', 'Destructive write confirmation: enter current account password')}</span>
            </div>
            <Input
              type="password"
              autoComplete="current-password"
              required
              disabled={submitting}
              placeholder={tr('当前管理员登录密码', 'Current admin password')}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </div>
        )}

        {submitting && sourceMode === 'upload' && progress && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 space-y-1.5 dark:border-indigo-500/30 dark:bg-indigo-500/10">
            <div className="flex items-center justify-between text-[11px] text-indigo-900 dark:text-indigo-200">
              <span>
                {progress.percent >= 100
                  ? tr('上传完成，正在校验归档并创建远端解压任务…', 'Upload complete, validating archive and starting remote extraction task...')
                  : tr(`正在流式上传并校验归档… ${progress.percent}%`, `Streaming & validating archive... ${progress.percent}%`)}
              </span>
              <span className="font-mono tabular-nums">
                {fmtBytes(progress.loaded)} / {fmtBytes(progress.total)}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-indigo-200/70 dark:bg-indigo-950">
              <div
                className="h-full rounded-full bg-indigo-600 transition-all dark:bg-indigo-400"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          {submitting && sourceMode === 'upload' ? (
            <Button
              type="button"
              variant="danger"
              onClick={() => abortRef.current?.()}
            >
              {tr('取消上传', 'Cancel Upload')}
            </Button>
          ) : (
            <Button type="button" disabled={submitting} onClick={onClose}>
              {tr('取消', 'Cancel')}
            </Button>
          )}
          <Button type="submit" variant="primary" loading={submitting} disabled={blockedByInUse}>
            <Upload className="h-3.5 w-3.5" />
            <span>{submitting ? tr('正在校验并提交…', 'Validating & Submitting...') : tr('开始导入', 'Start Import')}</span>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
