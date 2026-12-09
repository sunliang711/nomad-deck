import {
  Button,
  Input,
  Modal,
  Select,
} from '../../components/ui';
import type { IntegrationsPageState } from './useIntegrationsPage';

/** Edit integration settings. */
export function IntegrationEditModal({ v }: { v: IntegrationsPageState }) {
  const { selected, showEditIntegration, setShowEditIntegration, savingIntegration, editIntegrationForm, setEditIntegrationForm, updateIntegration, tr } = v;
  return (
    <Modal open={showEditIntegration} title={tr(`编辑联动：${selected?.name || ''}`, `Edit Integration: ${selected?.name || ''}`)} onClose={() => setShowEditIntegration(false)}>
      <form onSubmit={updateIntegration} className="space-y-3 text-xs">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
          {tr(
            <>源集群（<span className="font-mono">{selected?.source_cluster || selected?.source_cluster_id}</span>）、目标集群（<span className="font-mono">{selected?.target_cluster || selected?.target_cluster_id}</span>）与 Auth Mount（<span className="font-mono">{selected?.auth_path}</span>）创建后不可修改；保存变更后请点击「应用联动」下发。</>,
            <>Source (<span className="font-mono">{selected?.source_cluster || selected?.source_cluster_id}</span>), Target (<span className="font-mono">{selected?.target_cluster || selected?.target_cluster_id}</span>), and Auth Mount (<span className="font-mono">{selected?.auth_path}</span>) are immutable after creation. Click &quot;Apply Integration&quot; after saving.</>,
          )}
        </div>
        <Input
          label={tr('联动名称', 'Integration Name')}
          required
          value={editIntegrationForm.name}
          onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, name: e.target.value })}
        />
        <details className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/40">
          <summary className="cursor-pointer font-medium text-slate-700 dark:text-slate-200">
            {tr('高级参数（JWKS、Audience 与地址覆盖，通常保持默认）', 'Advanced Options (JWKS, Audience & Address Overrides)')}
          </summary>
          <div className="mt-3 space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Select
                  label={tr('JWKS 模式', 'JWKS Mode')}
                  value={editIntegrationForm.jwks_mode}
                  onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, jwks_mode: e.target.value })}
                >
                  <option value="url">{tr('url（Vault 实时拉取 Nomad JWKS）', 'url (Vault fetches Nomad JWKS live)')}</option>
                  <option value="static">{tr('static（控制面静态下发公钥）', 'static (Control plane pushes static JWKS)')}</option>
                </Select>
                <p className="text-[11px] text-slate-500">{tr('url 表示 Vault 自动连 Nomad 拉公钥；仅当 Nomad 开启严格客户端证书校验时再换 static。', 'url lets Vault pull keys directly from Nomad; switch to static only if strict Nomad client certs block it.')}</p>
              </div>
              <Input
                label={tr('身份令牌 TTL', 'Identity Token TTL')}
                required
                hint={tr('Nomad 签发给任务的身份 JWT 有效期，例如 1h。', 'Lifetime of workload identity JWT issued by Nomad, e.g. 1h.')}
                placeholder={tr('例：1h', 'e.g. 1h')}
                value={editIntegrationForm.identity_ttl}
                onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, identity_ttl: e.target.value })}
              />
            </div>
            <Input
              label="Audience (aud)"
              hint={tr('门禁卡上的适用标识，两边对上才认，默认 vault.io。', 'Audience claim expected by Vault; must match on both sides (default: vault.io).')}
              placeholder={tr('例：vault.io，多个用逗号分隔', 'e.g. vault.io (comma-separated)')}
              value={editIntegrationForm.aud}
              onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, aud: e.target.value })}
            />
            <Input
              label={tr('自定义 JWKS URL（可选）', 'Custom JWKS URL (optional)')}
              hint={tr('留空则自动使用 Nomad 统一入口或 Server 地址。', 'Leave blank to derive automatically from Nomad public URL or servers.')}
              placeholder={tr('自动推导', 'Auto')}
              value={editIntegrationForm.jwks_url}
              onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, jwks_url: e.target.value })}
            />
            <Input
              label={tr('自定义 Vault 地址（可选）', 'Custom Vault Address (optional)')}
              hint={tr('留空则自动使用 Vault 统一入口或节点地址。', 'Leave blank to derive automatically from Vault public URL or nodes.')}
              placeholder={tr('自动推导', 'Auto')}
              value={editIntegrationForm.vault_address}
              onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, vault_address: e.target.value })}
            />
            <Input
              label={tr('默认 Role（可选）', 'Default Role (optional)')}
              hint={tr('Job 里如果只写了 vault {} 没写 role 名时兜底使用，一般留空更安全。', 'Fallback when a job defines vault {} without a role; safer left blank.')}
              placeholder={tr('默认：需 Job 显式指定 role', 'Default: explicit role required')}
              value={editIntegrationForm.default_role}
              onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, default_role: e.target.value })}
            />
          </div>
        </details>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={() => setShowEditIntegration(false)}>{tr('取消', 'Cancel')}</Button>
          <Button type="submit" variant="primary" loading={savingIntegration}>{tr('保存', 'Save')}</Button>
        </div>
      </form>
    </Modal>
  );
}
