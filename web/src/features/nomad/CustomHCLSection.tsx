import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Code2, Plus } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { formManagedKeysInHCL } from '../../lib/clientInheritance';
import { CodeEditor } from '../../components/CodeEditor';
import { Badge, Button } from '../../components/ui';
import { CUSTOM_HCL_PRESETS } from './ClientPluginFields';

export function CustomHCLSection({
  scope,
  value,
  onChange,
  includeClientPresets = true,
}: {
  scope: 'cluster' | 'node';
  value: string;
  onChange: (next: string) => void;
  includeClientPresets?: boolean;
}) {
  const { tr } = useI18n();
  const hasValue = value.trim().length > 0;
  const [expanded, setExpanded] = useState(hasValue);

  useEffect(() => {
    if (value.trim().length > 0) setExpanded(true);
  }, [value]);

  const fileName = scope === 'cluster' ? '90-cluster-custom.hcl' : '95-node-custom.hcl';
  const presets = CUSTOM_HCL_PRESETS.filter((p) => !p.clientOnly || includeClientPresets);
  const managedKeys = formManagedKeysInHCL(value, tr);

  const insertPreset = (hcl: string) => {
    const trimmed = value.trim();
    onChange(trimmed ? `${trimmed}\n\n${hcl}\n` : `${hcl}\n`);
    setExpanded(true);
  };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100 hover:text-indigo-600 dark:hover:text-indigo-400"
        >
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <Code2 className="h-3.5 w-3.5 text-indigo-500" />
          <span>
            {scope === 'cluster'
              ? tr(`集群自定义 HCL 配置（${fileName}，高级）`, `Cluster Custom HCL (${fileName}, Advanced)`)
              : tr(`节点自定义 HCL 配置（${fileName}，高级）`, `Node Custom HCL (${fileName}, Advanced)`)}
          </span>
          {hasValue && <Badge tone="blue">{tr('已配置', 'Configured')}</Badge>}
        </button>
        {expanded && hasValue && (
          <Button type="button" size="sm" variant="ghost" onClick={() => onChange('')}>
            {tr('清空', 'Clear')}
          </Button>
        )}
      </div>

      {expanded && (
        <div className="space-y-2.5 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">{tr('快捷插入：', 'Quick Insert:')}</span>
            {presets.map((p) => (
              <Button key={p.id} type="button" size="sm" onClick={() => insertPreset(p.hcl)}>
                <Plus className="h-3 w-3" />
                <span>{tr(p.label, p.labelEn)}</span>
              </Button>
            ))}
          </div>
          <CodeEditor
            value={value}
            onChange={onChange}
            height="180px"
            label={tr(`自定义 HCL (${fileName})`, `Custom HCL (${fileName})`)}
          />
          {managedKeys.length > 0 && scope === 'cluster' && (
            <p role="alert" className="rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] text-rose-800 dark:bg-rose-500/10 dark:text-rose-200">
              {tr(
                `包含由表单托管的配置（${managedKeys.join('、')}），保存会被拒绝：集群自定义 HCL 在节点配置之后加载，会悄悄覆盖每个节点自己的设置。请改在上方「Client 默认配置」中设置，节点仍可按需覆盖。`,
                `Contains form-managed settings (${managedKeys.join(', ')}); saving will be refused because cluster custom HCL loads after node settings and would silently override them. Use Client Defaults above instead.`,
              )}
            </p>
          )}
          {managedKeys.length > 0 && scope === 'node' && (
            <p className="rounded-lg bg-amber-50 px-2.5 py-2 text-[11px] text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
              {tr(
                `本节点自定义 HCL 设置了 ${managedKeys.join('、')}：它最后加载，生效时会覆盖表单中的同名配置。建议改用表单管理。`,
                `This node's custom HCL sets ${managedKeys.join(', ')}; it loads last and overrides the same form settings.`,
              )}
            </p>
          )}
          <p className="text-[11px] leading-5 text-slate-500 dark:text-slate-400">
            {tr(
              `将作为 ${fileName} 随配置代际下发并经 nomad config validate 校验，支持一键回滚。禁止覆盖核心托管项（tls、acl、ports、advertise、bind_addr、data_dir、vault、server.encrypt 等）；请勿在此硬编码明文密码或 Token。`,
              `Deployed as ${fileName} in the config generation, verified with nomad config validate, and rollback-safe. Overriding core managed fields (tls, acl, ports, advertise, bind_addr, data_dir, vault, server.encrypt, etc.) is blocked. Do not hardcode plaintext secrets or tokens here.`,
            )}
          </p>
        </div>
      )}
    </div>
  );
}
