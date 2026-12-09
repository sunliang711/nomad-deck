import type { Locale } from '../../lib/locale';

export function timeSyncLabelOf(sync?: string, locale: Locale = 'zh'): string {
  if (sync === 'synced') return locale === 'en' ? 'Synced' : '已同步';
  if (sync === 'unsynced' || sync === 'skewed') return locale === 'en' ? 'Clock Skew' : '待校时';
  return sync || '-';
}

export function formatHostOS(osInfo?: string, arch?: string): { primary: string; secondary: string } {
  const raw = (osInfo || '').trim();
  const cleanArch = (arch || '').trim();
  if (!raw) return { primary: '-', secondary: cleanArch || '-' };
  const [distro, kernel] = raw.split(/\s+\/\s+/);
  const shortDistro = (distro || raw).replace(/^Debian GNU\/Linux\s+/i, 'Debian ');
  const parts: string[] = [];
  if (kernel) {
    const cleanKernel = cleanArch && kernel.endsWith(`-${cleanArch}`) ? kernel.slice(0, -(cleanArch.length + 1)) : kernel;
    parts.push(cleanKernel);
  }
  if (cleanArch) parts.push(cleanArch);
  return {
    primary: shortDistro,
    secondary: parts.join(' · ') || '-',
  };
}

export function formatCompactBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0';
  const gib = bytes / (1024 * 1024 * 1024);
  if (gib >= 1) return `${gib.toFixed(1)}G`;
  const mib = bytes / (1024 * 1024);
  return `${Math.round(mib)}M`;
}

export function setupCommandForKey(k?: { public_key?: string; setup_command?: string } | null): string {
  if (!k) return '';
  if (k.setup_command) return k.setup_command;
  if (!k.public_key) return '';
  const escaped = `'${k.public_key.replace(/'/g, `'\\''`)}'`;
  return `mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && (grep -qxF ${escaped} ~/.ssh/authorized_keys || echo ${escaped} >> ~/.ssh/authorized_keys)`;
}
