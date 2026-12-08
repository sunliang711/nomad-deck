import { ApiError, getCSRFToken } from './api.ts';

export const MIN_VOLUME_PASSPHRASE = 6;
export const MAX_VOLUME_UPLOAD_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB
export const DOCKER_VOLUME_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export class VolumeTransferError extends ApiError {
  inUse: string[];

  constructor(status: number, code: string, message: string, inUse: string[] = []) {
    super(status, code, message);
    this.inUse = inUse;
  }
}

export function isEncryptedVolumeArchiveName(name: string): boolean {
  return name.trim().toLowerCase().endsWith('.ndvol');
}

export function isSupportedVolumeArchiveName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return (
    lower.endsWith('.tar.gz') ||
    lower.endsWith('.tgz') ||
    lower.endsWith('.tar') ||
    lower.endsWith('.ndvol')
  );
}

export function validateVolumeExportPassphrase(passphrase: string, confirmPassphrase: string): 'too_short' | 'mismatch' | '' {
  if (!passphrase) return '';
  if (passphrase.length < MIN_VOLUME_PASSPHRASE) return 'too_short';
  if (passphrase !== confirmPassphrase) return 'mismatch';
  return '';
}

export function buildDockerVolumeExportTicketPath(nodeId: string, volumeName: string): string {
  return `/api/v1/nodes/${encodeURIComponent(nodeId)}/docker/volumes/${encodeURIComponent(volumeName)}/export-ticket`;
}

export function buildDockerVolumeExportDownloadPath(nodeId: string, volumeName: string): string {
  return `/api/v1/nodes/${encodeURIComponent(nodeId)}/docker/volumes/${encodeURIComponent(volumeName)}/export`;
}

export function buildHostVolumeExportTicketPath(clusterId: string, nodeId: string, volumeName: string): string {
  return `/api/v1/clusters/${encodeURIComponent(clusterId)}/nodes/${encodeURIComponent(nodeId)}/host-volumes/${encodeURIComponent(volumeName)}/export-ticket`;
}

export function buildHostVolumeExportDownloadPath(clusterId: string, nodeId: string, volumeName: string): string {
  return `/api/v1/clusters/${encodeURIComponent(clusterId)}/nodes/${encodeURIComponent(nodeId)}/host-volumes/${encodeURIComponent(volumeName)}/export`;
}

export function parseVolumeErrorPayload(status: number, rawText: string): VolumeTransferError {
  try {
    const j = JSON.parse(rawText);
    const code = j?.error?.code || 'error';
    const msg = j?.error?.message || rawText || `HTTP ${status}`;
    const inUse = Array.isArray(j?.in_use) ? j.in_use.map((x: unknown) => String(x)) : [];
    const inferredStatus =
      status ||
      (code === 'volume_in_use'
        ? 409
        : code === 'transfer_limit'
          ? 429
          : code === 'invalid_ticket' || code === 'csrf_failed' || code === 'wrong_current_password'
            ? 403
            : 400);
    return new VolumeTransferError(inferredStatus, code, msg, inUse);
  } catch {
    return new VolumeTransferError(status || 500, 'http_error', rawText || `HTTP ${status || 500}`);
  }
}

export async function postVolumeJSON<T = any>(path: string, body: unknown): Promise<T> {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  const csrf = getCSRFToken();
  if (csrf) {
    headers.set('X-CSRF-Token', csrf);
  }
  const resp = await fetch(path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    credentials: 'same-origin',
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw parseVolumeErrorPayload(resp.status, text);
  }
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

export interface UploadProgressInfo {
  loaded: number;
  total: number;
  percent: number;
}

export function uploadVolumeWithProgress<T = any>(
  path: string,
  orderedFields: Array<[string, string]>,
  file: File,
  onProgress?: (info: UploadProgressInfo) => void,
): { promise: Promise<T>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<T>((resolve, reject) => {
    const fd = new FormData();
    for (const [k, v] of orderedFields) {
      fd.append(k, v);
    }
    fd.append('file', file);

    xhr.open('POST', path, true);
    xhr.withCredentials = true;
    const csrf = getCSRFToken();
    if (csrf) {
      xhr.setRequestHeader('X-CSRF-Token', csrf);
    }

    xhr.upload.onprogress = (ev) => {
      if (!onProgress) return;
      const total = ev.lengthComputable && ev.total > 0 ? ev.total : file.size || 0;
      const loaded = Math.min(ev.loaded, total || ev.loaded);
      const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
      onProgress({ loaded, total, percent });
    };

    xhr.onload = () => {
      const text = xhr.responseText || '';
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve((text ? JSON.parse(text) : undefined) as T);
        } catch {
          resolve(undefined as T);
        }
        return;
      }
      reject(parseVolumeErrorPayload(xhr.status, text));
    };

    xhr.onerror = () => {
      reject(new VolumeTransferError(0, 'network_error', '上传失败，网络连接中断'));
    };

    xhr.onabort = () => {
      reject(new VolumeTransferError(0, 'aborted', '已取消上传'));
    };

    xhr.send(fd);
  });

  return {
    promise,
    abort: () => xhr.abort(),
  };
}

function randomDownloadNonce(): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function readCookieValue(name: string): string {
  const prefix = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length);
    }
  }
  return '';
}

function clearCookie(name: string): void {
  document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Strict`;
}

// submitPostStreamingDownload submits a one-time export ticket in a POST body (never in URL query
// strings) targeted at a hidden same-origin iframe so large archives stream directly to disk
// without buffering in JS memory, while JSON error responses (409/429/403/500) are captured and
// surfaced cleanly to the caller instead of replacing the current page.
export function submitPostStreamingDownload(
  downloadPath: string,
  ticket: string,
  timeoutMs = 300000,
): { promise: Promise<void>; cancel: () => void } {
  let cancelFn = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    const nonce = randomDownloadNonce();
    const frameName = `nd-vol-dl-${nonce}`;
    clearCookie('nd_vol_dl');

    const iframe = document.createElement('iframe');
    iframe.name = frameName;
    iframe.style.display = 'none';
    iframe.setAttribute('aria-hidden', 'true');

    const form = document.createElement('form');
    form.method = 'POST';
    form.action = downloadPath;
    form.target = frameName;
    form.style.display = 'none';

    const addField = (name: string, value: string) => {
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = name;
      input.value = value;
      form.appendChild(input);
    };
    addField('ticket', ticket);
    addField('csrf_token', getCSRFToken());
    addField('dl_nonce', nonce);

    let settled = false;
    let pollTimer = 0;
    let timeoutTimer = 0;

    const cleanup = (delayFrameRemovalMs = 0) => {
      if (pollTimer) window.clearInterval(pollTimer);
      if (timeoutTimer) window.clearTimeout(timeoutTimer);
      form.remove();
      if (delayFrameRemovalMs > 0) {
        window.setTimeout(() => iframe.remove(), delayFrameRemovalMs);
      } else {
        iframe.remove();
      }
    };

    const fail = (err: VolumeTransferError) => {
      if (settled) return;
      settled = true;
      cleanup(0);
      reject(err);
    };

    const succeed = () => {
      if (settled) return;
      settled = true;
      clearCookie('nd_vol_dl');
      // Keep iframe briefly so browser download manager finishes handoff cleanly.
      cleanup(5000);
      resolve();
    };

    cancelFn = () => {
      fail(new VolumeTransferError(0, 'aborted', '已取消等待导出流'));
    };

    iframe.onload = () => {
      if (settled) return;
      try {
        const text = (iframe.contentDocument?.body?.textContent || '').trim();
        if (text) {
          fail(parseVolumeErrorPayload(0, text));
          return;
        }
      } catch {
        // Cross-origin or non-document download handoff; wait for cookie check.
      }
    };

    document.body.appendChild(iframe);
    document.body.appendChild(form);

    pollTimer = window.setInterval(() => {
      if (readCookieValue('nd_vol_dl') === nonce) {
        succeed();
      }
    }, 150);

    if (timeoutMs > 0) {
      timeoutTimer = window.setTimeout(() => {
        if (readCookieValue('nd_vol_dl') === nonce) {
          succeed();
          return;
        }
        fail(new VolumeTransferError(504, 'download_timeout', '等待宿主机准备导出流超时，请检查卷任务队列后重试'));
      }, timeoutMs);
    }

    form.submit();
  });
  return { promise, cancel: cancelFn };
}
