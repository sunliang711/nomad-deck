import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, ShieldCheck, Terminal } from 'lucide-react';
import { applyIntegration, planIntegration, putIntegrationRole, type IntegrationRoleInput } from '../../api/integrations.ts';
import { isTaskActiveStatus, isTaskFailureStatus } from '../../lib/actionLabels';
import { useI18n } from '../../lib/i18n';
import { useOpsDrawer } from '../../lib/opsDrawer';
import { CodeEditor } from '../../components/CodeEditor';
import { useToast } from '../../components/Toast';
import { Badge, Button, ErrorAlert, Input, Modal } from '../../components/UI';
import { getOperation, streamOperation } from '../../api/operations.ts';
import type { PreflightFixAction } from './preflightTypes';

export function VaultRoleQuickFixModal({
  open,
  action,
  clusterMode,
  onClose,
  onFixed,
}: {
  open: boolean;
  action: PreflightFixAction | null;
  clusterMode?: string;
  onClose: () => void;
  onFixed: () => Promise<void> | void;
}) {
  const { tr } = useI18n();
  const toast = useToast();
  const { openTask } = useOpsDrawer();

  const [roleName, setRoleName] = useState('');
  const [namespace, setNamespace] = useState('default');
  const [secretPathsText, setSecretPathsText] = useState('');
  const [customPolicy, setCustomPolicy] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [applyImmediately, setApplyImmediately] = useState(true);

  const [needsSingleConfirm, setNeedsSingleConfirm] = useState(false);
  const [confirmSingle, setConfirmSingle] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [taskId, setTaskId] = useState('');
  const [taskStatus, setTaskStatus] = useState('');
  const [stepText, setStepText] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open || !action) return;
    setRoleName(action.role_name || '');
    setNamespace(action.namespace || 'default');
    setSecretPathsText((action.secret_paths || []).join(', '));
    setCustomPolicy(action.custom_policy_hcl || '');
    setShowAdvanced(Boolean(action.custom_policy_hcl));
    setApplyImmediately(true);
    setNeedsSingleConfirm(false);
    setConfirmSingle(false);
    setSubmitting(false);
    setTaskId('');
    setTaskStatus('');
    setStepText('');
    setErr('');
  }, [open, action]);

  useEffect(() => {
    if (!open || !taskId) return;
    let active = true;

    const finalize = async (status: string, errMsg?: string) => {
      if (!active) return;
      setTaskStatus(status);
      if (isTaskFailureStatus(status)) {
        setErr(
          errMsg ||
            tr(
              '应用联动任务失败，可点击右侧按钮打开任务日志查看详情',
              'Failed to apply integration; open task logs for details',
            ),
        );
        return;
      }
      await Promise.resolve(onFixed());
      if (!active) return;
      toast.success(
        action?.needs_apply_only
          ? tr(`联动「${action.integration_name || ''}」已应用生效`, `Integration "${action.integration_name || ''}" applied`)
          : tr(`Vault Role「${roleName}」已创建并生效`, `Vault Role "${roleName}" saved and active`),
      );
      onClose();
    };

    const stop = streamOperation(taskId, {
      onEvent: (ev, data) => {
        if (!active) return;
        if (ev === 'step' && data?.name) {
          setStepText(data.name);
        } else if (ev === 'done' && data) {
          stop();
          void finalize(data.status || 'succeeded', data.error);
        }
      },
    });

    const timer = window.setInterval(() => {
      void getOperation(taskId)
        .then((res) => {
          const st = res.operation?.status || '';
          if (st && !isTaskActiveStatus(st)) {
            window.clearInterval(timer);
            stop();
            void finalize(st, res.operation?.error_message);
          }
        })
        .catch(() => {});
    }, 2500);

    return () => {
      active = false;
      window.clearInterval(timer);
      stop();
    };
  }, [open, taskId, roleName, action?.needs_apply_only, action?.integration_name]);

  const running = Boolean(taskId) && (!taskStatus || isTaskActiveStatus(taskStatus));
  const busy = submitting || running;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!action?.integration_id || busy) return;
    setErr('');

    const applyOnly = Boolean(action.needs_apply_only);
    const paths = secretPathsText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (!applyOnly) {
      if (!roleName.trim()) {
        setErr(tr('请填写 Vault Role 名称', 'Please enter a Vault Role name'));
        return;
      }
      if (paths.length === 0 && !customPolicy.trim()) {
        setErr(tr('请至少填写一条授权 Secret 路径或自定义 Policy HCL', 'Provide at least one secret path or custom Policy HCL'));
        return;
      }
    }

    setSubmitting(true);
    try {
      if (!applyOnly) {
        const payload: Record<string, any> = {
          role_name: roleName.trim(),
          policy_mode: action.policy_mode || 'explicit',
          secret_paths: paths,
          custom_policy_hcl: customPolicy.trim(),
          bound_claims: { nomad_namespace: namespace.trim() || 'default' },
        };
        if (action.policy_name) payload.policy_name = action.policy_name;
        if (action.token_period) payload.token_period = action.token_period;

        await putIntegrationRole(action.integration_id, action.role_id || undefined, payload as IntegrationRoleInput);
      }

      if (!applyOnly && !applyImmediately) {
        await Promise.resolve(onFixed());
        toast.success(tr(`Vault Role「${roleName.trim()}」已保存为草稿`, `Vault Role "${roleName.trim()}" saved as draft`));
        onClose();
        return;
      }

      const preview = await planIntegration(action.integration_id);
      if (preview.plan?.errors?.length) {
        throw new Error(preview.plan.errors.join('\n'));
      }
      const requiresSingleConfirm = clusterMode === 'single' && preview.plan?.scope === 'vault_and_nomad';
      if (requiresSingleConfirm && !confirmSingle) {
        setNeedsSingleConfirm(true);
        setErr(
          tr(
            '应用此联动将重启单节点 Nomad Server 并造成短暂中断，请先勾选下方确认框后再继续。',
            'Applying this integration restarts the single-node Nomad Server briefly. Check the confirmation box below to continue.',
          ),
        );
        return;
      }

      const res = await applyIntegration(action.integration_id, {
        confirm_single_node: requiresSingleConfirm && confirmSingle,
      });
      if (res.task?.id) {
        setTaskId(res.task.id);
        setTaskStatus('running');
        openTask(
          res.task.id,
          tr(`应用联动：${action.integration_name || action.role_name || ''}`, `Apply Integration: ${action.integration_name || action.role_name || ''}`),
        );
      } else {
        await Promise.resolve(onFixed());
        toast.success(tr('联动已应用生效', 'Integration applied'));
        onClose();
      }
    } catch (ex: any) {
      setErr(ex?.message || tr('操作失败', 'Operation failed'));
    } finally {
      setSubmitting(false);
    }
  };

  const title = action?.needs_apply_only
    ? tr('应用 Nomad-Vault 联动', 'Apply Nomad-Vault Integration')
    : action?.role_id
      ? tr(`一键修复 Vault Role · ${action.role_name || ''}`, `Fix Vault Role · ${action.role_name || ''}`)
      : tr(`一键创建 Vault Role · ${action?.role_name || ''}`, `Create Vault Role · ${action?.role_name || ''}`);

  return (
    <Modal open={open} title={title} onClose={running ? () => {} : onClose} wide>
      {!action ? null : (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 text-xs">
          <ErrorAlert message={err} onClose={() => setErr('')} />

          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-900/50">
            <ShieldCheck className="h-4 w-4 text-indigo-500 shrink-0" />
            <span className="text-slate-600 dark:text-slate-300">
              {tr('目标联动：', 'Target Integration: ')}
              <strong className="font-semibold text-slate-900 dark:text-slate-100">
                {action.integration_name || action.integration_id}
              </strong>
            </span>
            {action.role_id && !action.needs_apply_only && (
              <Badge tone="amber">{tr('将更新已有 Role', 'Updating existing Role')}</Badge>
            )}
          </div>

          {action.needs_apply_only ? (
            <p className="leading-5 text-slate-600 dark:text-slate-300">
              {tr(
                '即将对联动配置执行 Plan 并下发应用，使草稿 Role 或最新 CA 配置生效。仅更新 Vault Role 时不会重启 Nomad Server。',
                'This will plan and apply the integration so pending roles or updated CA certificates become active. Vault-only role updates do not restart Nomad Server.',
              )}
            </p>
          ) : (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  label={tr('Vault Role 名称', 'Vault Role Name')}
                  value={roleName}
                  disabled={Boolean(action.role_id) || busy}
                  onChange={(e) => setRoleName(e.target.value)}
                  placeholder={tr('例：postgres', 'e.g. postgres')}
                />
                <Input
                  label={tr('允许 Nomad Namespace', 'Allowed Nomad Namespace')}
                  value={namespace}
                  disabled={busy}
                  onChange={(e) => setNamespace(e.target.value)}
                  placeholder={tr('默认：default', 'Default: default')}
                />
              </div>

              <Input
                label={tr('授权 KV 逻辑路径（逗号分隔，不含 /data/）', 'Authorized KV Logical Paths (comma-separated, without /data/)')}
                value={secretPathsText}
                disabled={busy}
                onChange={(e) => setSecretPathsText(e.target.value)}
                placeholder={tr('例：secret/apps/postgres', 'e.g. secret/apps/postgres')}
                hint={tr(
                  '已根据当前模板自动推导所需路径；精确路径不含子路径，如需目录通配可用 /*。',
                  'Automatically inferred from the current template; exact paths do not include subpaths (use /* for wildcards).',
                )}
              />

              <div className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="flex w-full items-center justify-between text-left font-medium text-slate-700 dark:text-slate-200"
                >
                  <span>
                    {tr('自定义 Vault Policy HCL（写权限或细粒度策略）', 'Custom Vault Policy HCL (write permissions or fine-grained rules)')}
                  </span>
                  <span className="text-[11px] text-indigo-600 dark:text-indigo-400">
                    {showAdvanced ? tr('收起', 'Hide') : customPolicy.trim() ? tr('已填入 · 展开查看', 'Pre-filled · Expand') : tr('展开选填', 'Expand optional')}
                  </span>
                </button>
                {showAdvanced && (
                  <div className="mt-2.5 space-y-1.5">
                    <CodeEditor
                      label={tr('自定义 Vault Policy HCL', 'Custom Vault Policy HCL')}
                      value={customPolicy}
                      onChange={setCustomPolicy}
                      textarea={{
                        rows: 6,
                        disabled: busy,
                        placeholder: 'path "secret/data/..." {\n  capabilities = ["read"]\n}',
                        className: 'w-full rounded-lg border border-slate-200 bg-white p-2.5 font-mono text-[11px] text-slate-900 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100',
                      }}
                    />
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tr(
                        '留空则按上方路径自动生成只读 Policy；填入后将以该 HCL 覆盖默认策略。',
                        'Leave blank to auto-generate a read-only policy from the paths above; non-empty HCL overrides the default policy.',
                      )}
                    </p>
                  </div>
                )}
              </div>

              <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={applyImmediately}
                  disabled={busy}
                  onChange={(e) => setApplyImmediately(e.target.checked)}
                />
                <span>
                  {tr(
                    '保存后立即应用联动（仅新增/修改 Role 时只更新 Vault，不重启 Nomad）',
                    'Apply integration immediately after saving (role-only updates touch Vault only without restarting Nomad)',
                  )}
                </span>
              </label>
            </div>
          )}

          {needsSingleConfirm && (
            <label className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950 cursor-pointer dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-100">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={confirmSingle}
                disabled={busy}
                onChange={(e) => setConfirmSingle(e.target.checked)}
              />
              <span className="leading-5">
                {tr(
                  '我了解当前为单节点 Nomad 集群，应用联动会重启 Nomad Server 并造成短暂服务中断。',
                  'I understand this is a single-node Nomad cluster and applying the integration will briefly restart Nomad Server.',
                )}
              </span>
            </label>
          )}

          {taskId && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2.5 dark:border-indigo-500/30 dark:bg-indigo-950/30">
              <div className="flex items-center gap-2 text-indigo-900 dark:text-indigo-200">
                {running ? (
                  <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                )}
                <span>
                  {running
                    ? stepText || tr('正在应用联动配置，请稍候…', 'Applying integration configuration...')
                    : tr('联动应用已完成', 'Integration apply completed')}
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={() => openTask(taskId, tr(`应用联动：${action.integration_name || ''}`, `Apply Integration: ${action.integration_name || ''}`))}
              >
                <Terminal className="h-3.5 w-3.5" />
                <span>{tr('查看任务日志', 'Task Logs')}</span>
              </Button>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" disabled={running} onClick={onClose}>
              {tr('取消', 'Cancel')}
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>
                {action.needs_apply_only
                  ? tr('立即应用联动', 'Apply Integration')
                  : applyImmediately
                    ? tr('保存并应用联动', 'Save & Apply')
                    : tr('仅保存草稿', 'Save Draft')}
              </span>
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
