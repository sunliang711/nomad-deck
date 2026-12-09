import { getLocale, trText, type Locale } from '../../lib/locale';

export function dockerModeLabelOf(mode?: string, locale: Locale = getLocale()): string {
  if (mode === 'managed') return trText('托管', 'Managed', locale);
  if (mode === 'external') return trText('外部', 'External', locale);
  if (mode === 'absent') return trText('未安装', 'Not Installed', locale);
  return mode || '-';
}

export function dockerStatusLabelOf(status?: string, locale: Locale = getLocale()): string {
  if (status === 'running' || status === 'active') return trText('运行中', 'Running', locale);
  if (status === 'absent') return '';
  return status || '';
}
