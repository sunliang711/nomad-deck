import { useMemo } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { HCLDocument, NodePath } from '../../../lib/hclBuilder';
import { templateDiagnostics } from '../../../lib/templateDiagnostics';
import { useI18n } from '../../../lib/i18n';
import { Badge } from '../../../components/ui';

export function TemplateDiagnostics({ document, taskPath }: { document: HCLDocument; taskPath: NodePath }) {
  const { tr, locale } = useI18n();
  const checks = useMemo(() => templateDiagnostics(document, taskPath), [document, taskPath.join('.'), locale]);
  if (!checks.length) return null;
  return (
    <div role="region" aria-label={tr('配置文件挂载与引用检查', 'Template mount and reference checks')} className="rounded-lg border border-amber-200 bg-amber-50/50 p-3 text-xs space-y-2 dark:border-amber-500/30 dark:bg-amber-950/20">
      <div className="flex items-center gap-2 font-medium text-amber-900 dark:text-amber-200"><AlertTriangle className="h-4 w-4 shrink-0" />{tr('配置文件挂载与引用检查', 'Template mount and reference checks')}<Badge tone="amber">{checks.length}</Badge></div>
      <p className="text-[11px] text-slate-500">{tr('识别额外挂载及 Nomad 自动目录路径。仅以 nginx.conf / Caddyfile 为入口检查静态 include、import、Lua 和证书文件引用。以下为提醒，备用文件可以保留；镜像内置文件及外部文件不判定为缺失。', 'Recognizes explicit mounts and Nomad automatic directory paths. Checks static include, import, Lua and certificate file references only from nginx.conf / Caddyfile. These are warnings; standby files are allowed. Image and external files are not treated as missing.')}</p>
      <ul className="space-y-2 text-amber-900 dark:text-amber-200">
        {checks.map((check, index) => <li key={`${check.code}:${check.destination}:${index}`} className="break-words">
          {check.destination && <span className="font-mono break-all">{check.destination} — </span>}{check.detail}
        </li>)}
      </ul>
    </div>
  );
}
