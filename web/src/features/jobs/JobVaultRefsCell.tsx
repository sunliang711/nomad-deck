import { Copy, ExternalLink, KeyRound, Lock } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { JobStub } from '../../api/jobs';
import { useToast } from '../../components/Toast';
import { Badge, Button, Modal } from '../../components/ui';
import { copyText } from '../../lib/clipboard';
import { formatJobVaultTooltip } from '../../lib/jobVaultRefs';

export function JobVaultRefsCell({
  job,
  isEn,
  tr,
  onInspect,
}: {
  job: JobStub;
  isEn: boolean;
  tr: (zh: string, en: string) => string;
  onInspect: () => void;
}) {
  const vault = job.vault;
  if (!vault) {
    return <span className="text-slate-400 dark:text-slate-500">-</span>;
  }

  const roles = Array.isArray(vault.roles) ? vault.roles : [];
  const policies = Array.isArray(vault.policies) ? vault.policies : [];
  const secrets = Array.isArray(vault.secrets) ? vault.secrets : [];
  const tooltip = formatJobVaultTooltip(vault, isEn);
  const pathCount = secrets.length;

  return (
    <button
      type="button"
      onClick={onInspect}
      title={tooltip}
      className="flex max-w-[240px] flex-wrap items-center gap-1 text-left"
    >
      {roles.length > 0 ? (
        <>
          {roles.slice(0, 2).map((role) => (
            <span
              key={role}
              className="inline-flex items-center gap-1 rounded-full border border-violet-200 bg-violet-50/80 px-2 py-0.5 font-mono text-[11px] font-medium text-violet-700 transition hover:border-violet-300 dark:border-violet-500/35 dark:bg-violet-500/15 dark:text-violet-200"
            >
              <KeyRound className="h-3 w-3 shrink-0" />
              <span className="truncate max-w-[140px]">{role}</span>
            </span>
          ))}
          {roles.length > 2 && (
            <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              +{roles.length - 2}
            </span>
          )}
        </>
      ) : policies.length > 0 ? (
        <>
          {policies.slice(0, 2).map((pol) => (
            <span
              key={pol}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700 transition hover:border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Lock className="h-3 w-3 shrink-0" />
              <span className="truncate max-w-[140px]">{pol}</span>
            </span>
          ))}
          {policies.length > 2 && (
            <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              +{policies.length - 2}
            </span>
          )}
        </>
      ) : pathCount > 0 ? (
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200">
          <KeyRound className="h-3 w-3 shrink-0" />
          <span>{tr('缺少 Role', 'No Role')}</span>
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
          <KeyRound className="h-3 w-3 shrink-0" />
          <span>vault</span>
        </span>
      )}

      {pathCount > 0 && (
        <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          {tr(`${pathCount} 路径`, pathCount === 1 ? '1 path' : `${pathCount} paths`)}
        </span>
      )}
    </button>
  );
}

export function JobVaultRefsModal({
  job,
  defaultNamespace,
  onClose,
  tr,
}: {
  job: JobStub | null;
  defaultNamespace: string;
  onClose: () => void;
  tr: (zh: string, en: string) => string;
}) {
  const toast = useToast();
  if (!job || !job.vault) return null;
  const vault = job.vault;
  const roles = vault.roles || [];
  const policies = vault.policies || [];
  const secrets = vault.secrets || [];
  const ns = job.namespace || defaultNamespace;

  const copyPath = async (value: string) => {
    try {
      await copyText(value);
      toast.success(tr(`已复制路径：${value}`, `Copied path: ${value}`), { recordHistory: false });
    } catch (ex: unknown) {
      toast.error(ex instanceof Error ? ex.message : tr('复制失败', 'Copy failed'));
    }
  };

  return (
    <Modal
      open={Boolean(job)}
      onClose={onClose}
      size="lg"
      title={tr(`Vault 引用详情 · ${ns}/${job.id}`, `Vault References · ${ns}/${job.id}`)}
      footer={
        <div className="flex items-center justify-between gap-2">
          <Link
            to="/vault"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
          >
            <span>{tr('前往 Vault 集群与 KV 工作台', 'Open Vault Clusters & KV Workbench')}</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </Link>
          <Button size="sm" onClick={onClose}>
            {tr('关闭', 'Close')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-xs">
        <div className="space-y-1.5">
          <div className="font-medium text-slate-700 dark:text-slate-300">
            {tr('Vault 角色 (role)', 'Vault Roles')}
          </div>
          {roles.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {roles.map((r) => (
                <Badge key={r} tone="purple">
                  <span className="font-mono">{r}</span>
                </Badge>
              ))}
            </div>
          ) : (
            <div className="text-slate-400">{tr('未在 vault 块中声明 role', 'No role declared in vault block')}</div>
          )}
        </div>

        {policies.length > 0 && (
          <div className="space-y-1.5">
            <div className="font-medium text-slate-700 dark:text-slate-300">
              {tr('Vault 策略 (policies)', 'Vault Policies')}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {policies.map((p) => (
                <Badge key={p} tone="neutral">
                  <span className="font-mono">{p}</span>
                </Badge>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-2">
          <div className="font-medium text-slate-700 dark:text-slate-300">
            {tr(`Secret 路径 (${secrets.length})`, `Secret Paths (${secrets.length})`)}
          </div>
          {secrets.length === 0 ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
              {tr('模板中未检测到静态 secret "..." 引用（仅注入 VAULT_TOKEN）。', 'No static secret "..." references found in templates (VAULT_TOKEN only).')}
            </div>
          ) : (
            <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
              {secrets.map((s, idx) => (
                <div key={`${s.path}:${idx}`} className="flex flex-col gap-1.5 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 break-all">
                        {s.dynamic ? tr('<动态路径表达式>', '<dynamic secret expression>') : s.path}
                      </span>
                      {s.raw_path && s.raw_path !== s.path && (
                        <span className="ml-2 font-mono text-[11px] text-slate-400">
                          ({s.raw_path})
                        </span>
                      )}
                    </div>
                    {!s.dynamic && (
                      <Button size="sm" variant="ghost" onClick={() => void copyPath(s.path)}>
                        <Copy className="h-3 w-3" />
                        <span>{tr('复制路径', 'Copy')}</span>
                      </Button>
                    )}
                  </div>
                  {s.keys && s.keys.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-[11px] text-slate-400">{tr('字段：', 'Keys:')}</span>
                      {s.keys.map((k) => (
                        <span
                          key={k}
                          className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                        >
                          {k}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
