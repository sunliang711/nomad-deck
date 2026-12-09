// Cached Nomad, Vault, CNI and Docker install packages.
import { apiGet, apiPost } from '../lib/api.ts';
import type { CacheEntry, CacheReport } from '../lib/releaseCache.ts';
import { API } from './path.ts';

export function getReleaseCache() {
  return apiGet<CacheReport>(`${API}/release-cache`);
}

export function cleanReleaseCache() {
  return apiPost<{ removed: CacheEntry[]; freed_bytes: number; kept: number; failed?: string[] }>(`${API}/release-cache/cleanup`, {});
}

export function deleteReleaseCacheEntry(id: string) {
  return apiPost<{ removed: CacheEntry }>(`${API}/release-cache/delete`, { id });
}
