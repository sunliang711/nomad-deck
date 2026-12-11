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
  const isConsul = selected?.integration_type === 'nomad_consul';
  return (
    <Modal open={showEditIntegration} title={tr(`编辑联动：${selected?.name || ''}`, `Edit Integration: ${selected?.name || ''}`)} onClose={() => setShowEditIntegration(false)}>
      <form onSubmit={updateIntegration} className="space-y-3 text-xs">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
          {tr(
            <>源集群（<span className="font-mono">{selected?.source_cluster || selected?.source_cluster_id}</span>）、目标集群（<span className="font-mono">{selected?.target_cluster || selected?.target_cluster_id}</span>）与 Auth 路径（<span className="font-mono">{selected?.auth_path}</span>）创建后不可修改；保存变更后请点击「应用联动」下发。</>,
            <>Source (<span className="font-mono">{selected?.source_cluster || selected?.source_cluster_id}</span>), Target (<span className="font-mono">{selected?.target_cluster || selected?.target_cluster_id}</span>), and Auth Path (<span className="font-mono">{selected?.auth_path}</span>) are immutable after creation. Click &quot;Apply Integration&quot; after saving.</>,
          )}
        </div>
        <Input
          label={tr('联动名称', 'Integration Name')}
          required
          value={editIntegrationForm.name}
          onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, name: e.target.value })}
        />
        {isConsul && (
          <Select
            label={tr('连接策略', 'Connectivity Mode')}
            value={editIntegrationForm.connect_mode}
            onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, connect_mode: e.target.value as 'prefer_colocated' | 'remote_only' })}
          >
            <option value="prefer_colocated">{tr('prefer_colocated（优先连本机 127.0.0.1 + Connect gRPC，余节点回退远端）', 'prefer_colocated (Co-located 127.0.0.1 + Connect gRPC with remote fallback)')}</option>
            <option value="remote_only">{tr('remote_only（全部直连远端 Server，不使用本地 gRPC）', 'remote_only (Direct to remote Server without local gRPC)')}</option>
          </Select>
        )}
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
                  <option value="url">{tr('url（目标实时拉取 Nomad JWKS）', 'url (Target fetches Nomad JWKS live)')}</option>
                  <option value="static">{tr('static（控制面静态下发公钥）', 'static (Control plane pushes static JWKS)')}</option>
                </Select>
              </div>
              <Input
                label={tr('身份令牌 TTL', 'Identity Token TTL')}
                required
                placeholder={tr('例：1h', 'e.g. 1h')}
                value={editIntegrationForm.identity_ttl}
                onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, identity_ttl: e.target.value })}
              />
            </div>
            <Input
              label="Audience (aud)"
              placeholder={tr(isConsul ? '例：consul.io' : '例：vault.io', isConsul ? 'e.g. consul.io' : 'e.g. vault.io')}
              value={editIntegrationForm.aud}
              onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, aud: e.target.value })}
            />
            <Input
              label={tr('自定义 JWKS URL（可选）', 'Custom JWKS URL (optional)')}
              placeholder={tr('自动推导', 'Auto')}
              value={editIntegrationForm.jwks_url}
              onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, jwks_url: e.target.value })}
            />
            {isConsul ? (
              <Input
                label={tr('远端 Consul Server 覆盖地址（可选）', 'Remote Consul Server Override (optional)')}
                placeholder={tr('自动推导', 'Auto')}
                value={editIntegrationForm.consul_address}
                onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, consul_address: e.target.value })}
              />
            ) : (
              <>
                <Input
                  label={tr('自定义 Vault 地址（可选）', 'Custom Vault Address (optional)')}
                  placeholder={tr('自动推导', 'Auto')}
                  value={editIntegrationForm.vault_address}
                  onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, vault_address: e.target.value })}
                />
                <Input
                  label={tr('默认 Role（可选）', 'Default Role (optional)')}
                  placeholder={tr('默认：需 Job 显式指定 role', 'Default: explicit role required')}
                  value={editIntegrationForm.default_role}
                  onChange={(e) => setEditIntegrationForm({ ...editIntegrationForm, default_role: e.target.value })}
                />
              </>
            )}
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
