import { useEffect, useState } from 'react';
import { getKVMetadata } from '../../api/vault.ts';
import { Badge } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { useI18n } from '../../lib/i18n';
import { parseKVPath } from '../../lib/vaultHelpers';

/** The parts of KV v2 metadata used to tell whether the current version exists. */
interface KVMetadata {
  current_version?: number;
  versions?: Record<string, { deletion_time?: string; destroyed?: boolean }>;
}

/** Whether a role's secret path exists in Vault (checked after typing pauses). */
export function RoleSecretPathStatus({ value, vaultId }: { value: string; vaultId?: string }) {
  const { tr } = useI18n();
  const { mount, path, isWildcard } = parseKVPath(value);
  const canCheck = Boolean(vaultId && path && !isWildcard && !value.includes(','));
  const [result, setResult] = useState<'checking' | 'exists' | 'missing' | 'unknown'>('checking');

  useEffect(() => {
    if (!canCheck || !vaultId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await getKVMetadata(vaultId, mount, path, { signal: controller.signal, skipAuthPrompt: true });
        const metadata = res.metadata as KVMetadata | null;
        if (controller.signal.aborted) return;
        const current = metadata?.current_version;
        if (current === 0) {
          setResult('missing');
          return;
        }
        const version = current ? metadata?.versions?.[current] : undefined;
        if (!version) {
          setResult('unknown');
          return;
        }
        const deleted = version.deletion_time && Date.parse(version.deletion_time) <= Date.now();
        setResult(version.destroyed || deleted ? 'missing' : 'exists');
      } catch (error) {
        if (!controller.signal.aborted) {
          setResult(error instanceof ApiError && error.status === 404 && error.code === 'not_found' ? 'missing' : 'unknown');
        }
      }
    }, 400);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [canCheck, mount, path, vaultId]);

  if (!value.trim()) return null;
  const status = isWildcard ? 'wildcard' : canCheck ? result : 'unknown';
  const statuses = {
    checking: { tone: 'neutral', label: tr('检查中', 'Checking') },
    exists: { tone: 'green', label: tr('已存在', 'Exists') },
    missing: { tone: 'amber', label: tr('不存在', 'Missing') },
    unknown: { tone: 'neutral', label: tr('无法确认', 'Could Not Verify') },
    wildcard: { tone: 'blue', label: tr('通配路径', 'Wildcard Path') },
  } as const;
  return <span role="status" className="shrink-0"><Badge tone={statuses[status].tone}>{statuses[status].label}</Badge></span>;
}
