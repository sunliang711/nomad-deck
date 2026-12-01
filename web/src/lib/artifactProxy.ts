import type { PullProxyMode } from './dockerConfig';

export interface ArtifactProxyDraft {
  mode: PullProxyMode;
  url: string;
  username: string;
  password: string;
  password_set: boolean;
  clear_password: boolean;
  no_proxy: string;
}

export function emptyArtifactProxyDraft(): ArtifactProxyDraft {
  return {
    mode: '',
    url: '',
    username: '',
    password: '',
    password_set: false,
    clear_password: false,
    no_proxy: '',
  };
}

export function artifactProxyDraftFrom(ap: any): ArtifactProxyDraft {
  if (!ap || typeof ap !== 'object') {
    return emptyArtifactProxyDraft();
  }
  return {
    mode: (ap.mode as PullProxyMode) || '',
    url: ap.url || '',
    username: ap.username || '',
    password: '',
    password_set: Boolean(ap.password_set),
    clear_password: false,
    no_proxy: Array.isArray(ap.no_proxy) ? ap.no_proxy.join(', ') : '',
  };
}

export function buildArtifactProxyPayload(
  draft: ArtifactProxyDraft,
  opts?: { clearPassword?: boolean },
): { artifact_proxy: Record<string, any>; artifact_proxy_password?: string } {
  const noProxy = draft.no_proxy
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (!draft.mode) {
    return { artifact_proxy: { mode: '' } };
  }

  let artifact_proxy: Record<string, any>;
  if (draft.mode === 'custom') {
    artifact_proxy = {
      mode: 'custom',
      url: draft.url.trim(),
      ...(draft.username.trim() ? { username: draft.username.trim() } : {}),
      ...(noProxy.length > 0 ? { no_proxy: noProxy } : {}),
    };
  } else {
    artifact_proxy = {
      mode: draft.mode,
      ...(draft.mode === 'system' && noProxy.length > 0 ? { no_proxy: noProxy } : {}),
    };
  }

  const out: { artifact_proxy: Record<string, any>; artifact_proxy_password?: string } = {
    artifact_proxy,
  };
  if (draft.mode === 'custom') {
    if (draft.password) {
      out.artifact_proxy_password = draft.password;
    } else if (draft.clear_password || opts?.clearPassword) {
      out.artifact_proxy_password = '';
    }
  }
  return out;
}

export function isArtifactProxyDraftEqual(a: ArtifactProxyDraft, b: ArtifactProxyDraft): boolean {
  return (
    a.mode === b.mode &&
    a.url.trim() === b.url.trim() &&
    a.username.trim() === b.username.trim() &&
    a.password === b.password &&
    Boolean(a.clear_password) === Boolean(b.clear_password) &&
    a.no_proxy.trim() === b.no_proxy.trim()
  );
}
