import {
  Plus,
  Trash2,
} from 'lucide-react';
import { CodeEditor } from '../../components/CodeEditor';
import {
  Button,
  Input,
  Modal,
  Select,
} from '../../components/ui';
import { type CustomPolicyPresetId, parseKVPath } from '../../lib/vaultHelpers';
import { RoleSecretPathStatus } from './RoleSecretPathStatus';
import type { IntegrationsPageState } from './useIntegrationsPage';

/** Add or edit a workload role with path checks and a live preview. */
export function IntegrationRoleModal({ v }: { v: IntegrationsPageState }) {
  const { items, selected, nomadNamespaces, vaultMounts, showRole, setShowRole, editingRole, setEditingRole, savingRole, roleForm, setRoleForm, updateRoleSecretPath, applyCustomPolicyPreset, saveRole, locale, tr } = v;
  const isConsul = selected?.integration_type === 'nomad_consul';
  // Role form live path preview
  const roleSecretPathRows = roleForm.secret_paths.split('\n');
  const roleParsedPreviews = isConsul
    ? []
    : roleForm.secret_paths
        .split(/[,\r\n]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((raw) => parseKVPath(raw, vaultMounts[0] || 'secret', locale));
  const validRolePreviews = roleParsedPreviews.filter((p) => p.path);
  const hasAccidentalDataPrefix = !isConsul && roleForm.policy_mode === 'explicit' && roleParsedPreviews.some((p) => p.hadDataPrefix);
  const hasTrailingSlashWarning = !isConsul && roleForm.policy_mode === 'explicit' && validRolePreviews.some((p) => p.hasTrailingSlash && !p.isWildcard);
  return (
    <Modal
      open={showRole}
      title={editingRole ? tr(`编辑工作负载 Role：${editingRole.role_name}`, `Edit Workload Role: ${editingRole.role_name}`) : tr('添加工作负载 Role', 'Add Workload Role')}
      onClose={() => {
        setShowRole(false);
        setEditingRole(null);
      }}
    >
      <form onSubmit={saveRole} className="space-y-3 text-xs">
        <Input
          label={tr('Role 名称', 'Role Name')}
          placeholder={isConsul
            ? tr('例：app-config（绑定到 Task 模板读取的 KV 前缀）', 'e.g. app-config (bound to the KV prefix task templates read)')
            : tr('例：postgres（在 Job 的 vault.role 中引用）', 'e.g. postgres (referenced in Job vault.role)')}
          hint={editingRole ? tr('Role 名称创建后不可修改。', 'Role name cannot be changed after creation.') : undefined}
          disabled={Boolean(editingRole)}
          required
          value={roleForm.role_name}
          onChange={(e) => {
            const roleName = e.target.value;
            setRoleForm((prev) => {
              const defaultMount = vaultMounts[0] || 'secret';
              const previousDefaultPath = `${defaultMount}/apps/${prev.role_name.trim() || 'app'}`;
              const paths = prev.secret_paths.split('\n');
              const filled = paths.filter((path) => path.trim());
              // 仅同步空路径或上一次的默认路径，保留用户自定义的内容。
              const syncSecretPath = prev.policy_mode === 'explicit'
                && (filled.length === 0 || (filled.length === 1 && filled[0] === previousDefaultPath));
              if (syncSecretPath) {
                const firstFilled = Math.max(paths.findIndex((path) => path.trim()), 0);
                paths[firstFilled] = `${defaultMount}/apps/${roleName.trim() || 'app'}`;
              }
              return {
                ...prev,
                role_name: roleName,
                secret_paths: syncSecretPath ? paths.join('\n') : prev.secret_paths,
              };
            });
          }}
        />
        <Select
          label={tr('授权方式（Policy 模式）', 'Policy Mode')}
          value={roleForm.policy_mode}
          onChange={(e) => setRoleForm({
            ...roleForm,
            policy_mode: e.target.value,
            secret_paths: roleForm.secret_paths.split(/[,\r\n]+/).map((p) => p.trim()).filter(Boolean).join(e.target.value === 'templated' ? ', ' : '\n'),
          })}
        >
          <option value="explicit">{isConsul ? tr('只读 Consul KV 前缀（key_prefix policy = "read"）', 'Read-Only Consul KV Prefix') : tr('指定固定密钥路径（推荐新手，按路径精确授权）', 'Explicit secret paths (recommended, grant exact paths)')}</option>
          <option value="templated">{isConsul ? tr('读写 Consul KV 前缀（key_prefix policy = "write"）', 'Read/Write Consul KV Prefix') : tr('按任务名自动隔离（读取 挂载/Namespace/Job名 下的密钥）', 'Templated per-job isolation (<mount>/<namespace>/<job>)')}</option>
        </Select>

        <div className="space-y-1.5">
          {isConsul ? (
            <fieldset className="min-w-0 space-y-1.5">
              <legend className="mb-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">{tr('允许访问的 Consul KV 前缀', 'Allowed Consul KV Prefixes')}</legend>
              {roleSecretPathRows.map((path, index) => (
                <div key={index} className="flex items-center gap-2">
                  <input
                    aria-label={tr(`KV 前缀 ${index + 1}`, `KV Prefix ${index + 1}`)}
                    className="min-w-0 flex-1 rounded-lg border border-[#dce3ee] bg-white px-3 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    placeholder={tr('例：apps/demo/', 'e.g. apps/demo/')}
                    required={index === 0 && !roleForm.custom_policy_hcl.trim()}
                    value={path}
                    onChange={(e) => updateRoleSecretPath(index, e.target.value)}
                  />
                  <Button size="sm" onClick={() => updateRoleSecretPath(index, null)}>
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              ))}
              <Button size="sm" onClick={() => setRoleForm((prev) => ({ ...prev, secret_paths: `${prev.secret_paths}\n` }))}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                {tr('添加前缀', 'Add Prefix')}
              </Button>
            </fieldset>
          ) : roleForm.policy_mode === 'templated' ? (
            <Input
              label={tr('KV 存储空间名称', 'KV Mount Name')}
              placeholder={tr('例：secret', 'e.g. secret')}
              hint={tr('填写 Vault KV v2 挂载名（如 secret），多个用逗号分隔。', 'Vault KV v2 mount name (e.g. secret), comma-separated.')}
              value={roleForm.secret_paths}
              onChange={(e) => setRoleForm({ ...roleForm, secret_paths: e.target.value })}
            />
          ) : (
            <fieldset className="min-w-0 space-y-1.5">
              <legend className="mb-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">{tr('允许读取的 Secret 路径', 'Allowed Secret Paths')}</legend>
              {roleSecretPathRows.map((path, index) => (
                <div key={index} className="flex items-center gap-2">
                  <input
                    aria-label={tr(`Secret 路径 ${index + 1}`, `Secret Path ${index + 1}`)}
                    className="min-w-0 flex-1 rounded-lg border border-[#dce3ee] bg-white px-3 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    placeholder={tr('例：secret/apps/postgres', 'e.g. secret/apps/postgres')}
                    required={index === 0 && roleParsedPreviews.length === 0 && !roleForm.custom_policy_hcl.trim()}
                    value={path}
                    onChange={(e) => updateRoleSecretPath(index, e.target.value)}
                    onBlur={(e) => {
                      const value = e.currentTarget.value;
                      if (value.includes(',')) {
                        updateRoleSecretPath(index, value.split(',').map((p) => p.trim()).filter(Boolean).join('\n'));
                      }
                    }}
                    onPaste={(e) => {
                      const pasted = e.clipboardData.getData('text');
                      if (!/[,\r\n]/.test(pasted)) return;
                      e.preventDefault();
                      const { value, selectionStart, selectionEnd } = e.currentTarget;
                      const combined = value.slice(0, selectionStart ?? 0) + pasted + value.slice(selectionEnd ?? value.length);
                      updateRoleSecretPath(index, combined.split(/[,\r\n]+/).map((p) => p.trim()).filter(Boolean).join('\n'));
                    }}
                  />
                  <RoleSecretPathStatus
                    key={JSON.stringify([selected?.target_cluster_id, path])}
                    value={path}
                    vaultId={selected?.target_cluster_id}
                  />
                  <Button
                    size="sm"
                    aria-label={tr(`删除 Secret 路径 ${index + 1}`, `Remove Secret Path ${index + 1}`)}
                    onClick={() => updateRoleSecretPath(index, null)}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              ))}
              <Button size="sm" onClick={() => setRoleForm((prev) => ({ ...prev, secret_paths: `${prev.secret_paths}\n` }))}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                {tr('添加路径', 'Add Path')}
              </Button>
              <span className="block text-xs text-slate-500">
                {tr('格式为「挂载名/密钥路径」，可粘贴多行或逗号分隔的路径（省略 data/）。精确路径授权单个 Secret，末尾加 /* 可授权目录下的子路径（例如 secret/apps/*）。状态仅供参考，可以先保存 Role，再创建 Secret。', 'Use "<mount>/<path>" and omit data/. Paste multiple paths separated by newlines or commas. Exact paths grant access to one secret. Append /* (e.g. secret/apps/*) to allow child paths. You can save the role before creating the secret.')}
              </span>
            </fieldset>
          )}
          {vaultMounts.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-500">
              <span>{tr('Vault 已有挂载：', 'Available KV Mounts: ')}</span>
              {vaultMounts.map((m) => (
                <button
                  key={m}
                  type="button"
                  className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-800"
                  onClick={() => {
                    const appHint = roleForm.role_name.trim() || 'app';
                    const next = roleForm.policy_mode === 'templated' ? m : `${m}/apps/${appHint}`;
                    setRoleForm({ ...roleForm, secret_paths: next });
                  }}
                >
                  {m}
                </button>
              ))}
            </div>
          )}
          {hasAccidentalDataPrefix && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
              <span>{tr(<>检测到路径里多写了 <code className="font-mono">/data/</code>，保存时会自动帮您简化为 Role 授权路径。</>, <>Detected <code className="font-mono">/data/</code> in path; it will be stripped for the Role policy on save.</>)}</span>
              <button
                type="button"
                className="font-semibold underline"
                onClick={() =>
                  setRoleForm({
                    ...roleForm,
                    secret_paths: roleParsedPreviews.map((p) => p.rolePath).filter(Boolean).join('\n'),
                  })
                }
              >
                {tr('立即修正', 'Fix Now')}
              </button>
            </div>
          )}
          {hasTrailingSlashWarning && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
              <span>
                {tr(
                  <>末尾的 <code className="font-mono">/</code> 保存时会被去掉，仅授权该精确路径本身，<strong>不会</strong>包含子路径。如需放行整个目录请改为 <code className="font-mono">/*</code>，或补全具体密钥名（如 <code className="font-mono">secret/apps/app</code>）。</>,
                  <>Trailing <code className="font-mono">/</code> is stripped on save, granting access to that exact path only (not children). Use <code className="font-mono">/*</code> to match a directory.</>,
                )}
              </span>
              <button
                type="button"
                className="shrink-0 font-semibold underline"
                onClick={() =>
                  setRoleForm({
                    ...roleForm,
                    secret_paths: roleParsedPreviews
                      .map((p) => (p.hasTrailingSlash && p.path && !p.isWildcard ? `${p.rolePath}/*` : p.rolePath))
                      .filter(Boolean)
                      .join('\n'),
                  })
                }
              >
                {tr('改为 /* 通配', 'Switch to /*')}
              </button>
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <Input
            label={tr('允许使用的 Nomad Namespace', 'Allowed Nomad Namespace')}
            list="integration-ns-list"
            required
            hint={tr('只有在这个 Nomad Namespace 下运行的 Job 才能使用这个 Role。', 'Only Nomad Jobs in this Namespace may assume this Role.')}
            value={roleForm.bound_namespace}
            onChange={(e) => setRoleForm({ ...roleForm, bound_namespace: e.target.value })}
          />
          <datalist id="integration-ns-list">
            {nomadNamespaces.map((ns) => <option key={ns} value={ns} />)}
          </datalist>
          {nomadNamespaces.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-500">
              <span>{tr('快速选择：', 'Quick select: ')}</span>
              {nomadNamespaces.map((ns) => (
                <button
                  key={ns}
                  type="button"
                  className={`rounded border px-1.5 py-0.5 font-mono ${
                    roleForm.bound_namespace === ns
                      ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-950/50 dark:text-indigo-200'
                      : 'border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800'
                  }`}
                  onClick={() => setRoleForm({ ...roleForm, bound_namespace: ns })}
                >
                  {ns}
                </button>
              ))}
            </div>
          )}
        </div>

        {roleForm.policy_mode === 'explicit' && validRolePreviews.length > 0 && (
          <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/50 p-2.5 text-[11px] leading-relaxed space-y-2 dark:border-indigo-500/30 dark:bg-indigo-950/20">
            <div className="font-semibold text-indigo-950 dark:text-indigo-100">{tr('效果预览', 'Policy Preview')}</div>
            {validRolePreviews.map((p, idx) => (
              <div key={`${p.rolePath}-${idx}`} className={idx > 0 ? 'border-t border-indigo-200/60 pt-1.5 space-y-0.5 dark:border-indigo-500/20' : 'space-y-0.5'}>
                {p.isWildcard ? (
                  <>
                    <div>
                      • {tr('Vault 通配授权：', 'Vault Wildcard Access: ')}<code className="font-mono">{p.rolePath}</code>
                      <span className="text-slate-600 dark:text-slate-300">{tr('（允许读取该前缀下所有子路径，请确认符合最小权限原则）', ' (reads all child paths under this prefix; ensure least privilege)')}</span>
                    </div>
                    <div>
                      • {tr('Job ', 'Job ')}<code className="font-mono">template</code> {tr('写法：需填具体密钥路径，如 ', 'usage: specify a concrete path like ')}
                      <code className="font-mono">{`{{ with secret "${p.templateExamplePath}" }}`}</code>
                      <span className="text-slate-600 dark:text-slate-300">{tr('（模板中不可写 *）', ' (wildcards not allowed in templates)')}</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      • {tr('Vault 精确授权：', 'Vault Exact Access: ')}<code className="font-mono">{p.rolePath}</code>
                      <span className="text-slate-600 dark:text-slate-300">
                        {tr(
                          <>（仅此一条，<strong>不含</strong>其下的子路径如 <code className="font-mono">{`${p.rolePath}/xxx`}</code>）</>,
                          <> (this exact key only; <strong>excludes</strong> child paths such as <code className="font-mono">{`${p.rolePath}/xxx`}</code>)</>,
                        )}
                      </span>
                    </div>
                    <div>
                      • {tr('Job ', 'Job ')}<code className="font-mono">template</code> {tr('写法：', 'usage: ')}
                      <code className="font-mono">{`{{ with secret "${p.templatePath}" }}`}</code>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}

        <details open={Boolean(roleForm.custom_policy_hcl.trim())} className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 dark:border-slate-800 dark:bg-slate-950/40">
          <summary className="cursor-pointer font-medium text-slate-700 dark:text-slate-200">{tr('高级选项（Token 续期周期 / 自定义 Policy HCL）', 'Advanced Options (Token Period / Custom Policy HCL)')}</summary>
          <div className="mt-2.5 space-y-3">
            <Input
              label={tr('Token 续期周期', 'Token Period')}
              hint={tr('Nomad 客户端自动向 Vault 续期令牌的时间间隔，默认 1h。', 'Renewal interval for Vault tokens managed by Nomad Client, default 1h.')}
              value={roleForm.token_period}
              onChange={(e) => setRoleForm({ ...roleForm, token_period: e.target.value })}
            />
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="role-custom-policy" className="font-medium text-slate-700 dark:text-slate-200">
                  {tr('自定义 Policy HCL（可选，填写后将覆盖上方自动生成的只读规则）', 'Custom Policy HCL (optional; overrides generated read-only rules)')}
                </label>
                {roleForm.custom_policy_hcl.trim() && (
                  <button
                    type="button"
                    onClick={() => setRoleForm((prev) => ({ ...prev, custom_policy_hcl: '' }))}
                    className="text-[11px] text-slate-500 hover:text-rose-600 hover:underline dark:text-slate-400 dark:hover:text-rose-400"
                  >
                    {tr('清空恢复自动生成', 'Clear & Auto-generate')}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-slate-500 dark:text-slate-400">{tr('常用模板：', 'Presets:')}</span>
                {(
                  [
                    { id: 'from-paths', label: tr('由上方路径生成', 'From Paths Above') },
                    { id: 'single-rw', label: tr('单路径读写', 'Single Key R/W') },
                    { id: 'dir-rw', label: tr('目录通配读写', 'Directory R/W') },
                    { id: 'shared-read-app-rw', label: tr('读公共 + 写私有', 'Read Shared + Write App') },
                  ] as Array<{ id: CustomPolicyPresetId; label: string }>
                ).map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => void applyCustomPolicyPreset(preset.id)}
                    className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-slate-700 transition hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-indigo-500 dark:hover:text-indigo-300"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <CodeEditor
                label={tr('自定义 Policy HCL', 'Custom Policy HCL')}
                value={roleForm.custom_policy_hcl}
                onChange={(value) => setRoleForm({ ...roleForm, custom_policy_hcl: value })}
                textarea={{
                  id: 'role-custom-policy',
                  rows: 7,
                  spellCheck: false,
                  placeholder: tr('留空按上方密钥路径自动生成只读 Policy；如需写权限（如回写配置、推送证书），可点击上方模板快速填入后再微调。', 'Leave blank to generate read-only Policy from paths above; pick a preset above or write custom Vault Policy HCL when write access is needed.'),
                  className: 'w-full rounded-lg border border-[#dce3ee] bg-white p-2 font-mono text-[11px] leading-relaxed text-slate-900 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100',
                }}
              />
              <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                {tr(
                  <>提示：KV v2 规则需写带 <code className="font-mono">/data/</code> 与 <code className="font-mono">/metadata/</code> 的路径；写入用 <code className="font-mono">["create", "update"]</code>，软删除用 <code className="font-mono">["delete"]</code>，列目录需在 <code className="font-mono">metadata/</code> 上配 <code className="font-mono">["read", "list"]</code>。</>,
                  <>Tip: KV v2 rules require <code className="font-mono">/data/</code> and <code className="font-mono">/metadata/</code> paths; writes use <code className="font-mono">["create", "update"]</code>, soft deletes use <code className="font-mono">["delete"]</code>, and listing requires <code className="font-mono">["read", "list"]</code> on <code className="font-mono">metadata/</code>.</>,
                )}
              </p>
            </div>
          </div>
        </details>

        <div className="flex justify-end gap-2">
          <Button
            type="button"
            onClick={() => {
              setShowRole(false);
              setEditingRole(null);
            }}
          >
            {tr('取消', 'Cancel')}
          </Button>
          <Button type="submit" variant="primary" loading={savingRole}>{tr('保存', 'Save')}</Button>
        </div>
      </form>
    </Modal>
  );
}
