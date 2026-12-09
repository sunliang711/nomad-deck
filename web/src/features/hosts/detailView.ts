import type { Locale } from '../../lib/locale';
import { dockerModeLabelOf, dockerStatusLabelOf } from '../docker/labels';
import { normalizeDiskSummary } from './diskMetrics';
import type { HostRecord, InfraPageState } from './useInfraPage';

/** Values the host detail tabs derive from the host record and its probe profile. */
export function hostDetailView(
  dn: HostRecord,
  detailProbe: InfraPageState['detailProbe'],
  keys: InfraPageState['keys'],
  locale: Locale,
  tr: InfraPageState['tr'],
) {
  const dp = detailProbe && typeof detailProbe === 'object' ? detailProbe : null;
  const sshKeyObj = keys.find((k) => k.id === dn.ssh_key_id);
  const cpuPct = typeof dn.cpu_percent === 'number' && dn.cpu_percent >= 0 ? dn.cpu_percent : null;
  const memPct = typeof dn.mem_percent === 'number' && dn.mem_percent >= 0 ? dn.mem_percent : null;
  const detailDisk = normalizeDiskSummary(dn);
  const missingTools: string[] = Array.isArray(dp?.missing_tools) ? dp.missing_tools : [];
  const aliases: string[] = Array.isArray(dn.address_aliases) ? dn.address_aliases : [];
  const optWritable = typeof dp?.opt_writable === 'boolean' ? dp.opt_writable : null;
  const swapEncrypted = typeof dp?.swap_encrypted === 'boolean' ? dp.swap_encrypted : null;
  const isRootUser = dn.ssh_user === 'root' || dp?.is_root === true;
  const dockerModeLabel = dockerModeLabelOf(dn.docker_mode, locale);
  const dockerRunning = dn.docker_status === 'running' || dn.docker_status === 'active';
  const dockerStatusLabel = dockerRunning ? dockerStatusLabelOf(dn.docker_status, locale) : tr('未运行', 'Not Running');
  return { dp, sshKeyObj, cpuPct, memPct, detailDisk, missingTools, aliases, optWritable, swapEncrypted, isRootUser, dockerModeLabel, dockerRunning, dockerStatusLabel };
}

export type HostDetailView = ReturnType<typeof hostDetailView>;
