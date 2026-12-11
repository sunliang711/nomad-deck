// Product release versions.
import { apiGet } from '../lib/api.ts';
import { API, seg, withQuery } from './path.ts';

/** CNI plugin versions known to the control plane. */
export function listCNIVersions() {
  return apiGet<{ product: 'cni'; versions: string[] }>(`${API}/releases/cni`);
}

/**
 * Nomad, Vault or Consul versions from the release index, newest first; use_proxy
 * overrides the download-proxy setting for this lookup.
 */
export function listProductVersions(product: 'nomad' | 'vault' | 'consul', opts: { use_proxy?: boolean } = {}) {
  return apiGet<{ product: string; versions: string[]; min_version: string; used_proxy: boolean }>(
    withQuery(`${API}/releases/${seg(product)}`, {
      use_proxy: opts.use_proxy === undefined ? undefined : String(opts.use_proxy),
    }),
  );
}
