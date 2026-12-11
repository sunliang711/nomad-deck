import {
  Button,
  ErrorAlert,
  Input,
  Modal,
  Select,
} from '../../components/ui';
import type { IntegrationsPageState } from './useIntegrationsPage';

/** New integration with suggested clusters, name and auth mount. */
export function IntegrationCreateModal({ v }: { v: IntegrationsPageState }) {
  const { items, clusters, showCreate, setShowCreate, createForm, setCreateForm, createTouched, setCreateTouched, createErr, setCreateErr, suggestCreateDefaults, createIntegration, tr } = v;
  return (
    <Modal open={showCreate} title={tr('新建集群联动', 'New Cluster Integration')} onClose={() => setShowCreate(false)}>
      {(() => {
        const isConsul = createForm.integration_type === 'nomad_consul';
        const nomadClusters = clusters.filter((c) => c.type === 'nomad');
        const targetClusters = clusters.filter((c) => c.type === (isConsul ? 'consul' : 'vault'));
        const selectedNomadId = createForm.source_cluster_id || nomadClusters[0]?.id || '';
        const selectedTargetId = createForm.target_cluster_id || targetClusters[0]?.id || '';
        const existingForNomad = items.find((it) => it.source_cluster_id === selectedNomadId && it.integration_type === createForm.integration_type);
        return (
          <form onSubmit={createIntegration} className="space-y-3 text-xs">
            <ErrorAlert message={createErr} onClose={() => setCreateErr('')} />
            <Select
              label={tr('联动类型', 'Integration Type')}
              value={createForm.integration_type}
              onChange={(e) => {
                const kind = e.target.value as 'nomad_vault_jwt' | 'nomad_consul';
                const targets = clusters.filter((c) => c.type === (kind === 'nomad_consul' ? 'consul' : 'vault'));
                const boundIds = new Set(items.filter((it) => it.integration_type === kind).map((it) => it.source_cluster_id));
                const nextNomad = nomadClusters.find((c) => !boundIds.has(c.id))?.id || selectedNomadId;
                const nextTarget = targets[0]?.id || '';
                const sug = suggestCreateDefaults(nextNomad, nextTarget, kind);
                setCreateForm((prev) => ({
                  ...prev,
                  integration_type: kind,
                  source_cluster_id: nextNomad,
                  target_cluster_id: nextTarget,
                  name: createTouched.name ? prev.name : sug.name,
                  auth_path: createTouched.auth_path ? prev.auth_path : sug.authPath,
                }));
              }}
            >
              <option value="nomad_vault_jwt">{tr('Nomad → Vault (Workload Identity 密钥注入)', 'Nomad → Vault (Workload Identity Secrets)')}</option>
              <option value="nomad_consul">{tr('Nomad → Consul (服务注册 / Connect 服务网格 / KV)', 'Nomad → Consul (Discovery / Connect Mesh / KV)')}</option>
            </Select>
            <Input
              label={tr('联动名称', 'Integration Name')}
              required
              placeholder={isConsul ? tr('例：nomad-consul', 'e.g. nomad-consul') : tr('例：nomad-vault', 'e.g. nomad-vault')}
              value={createForm.name}
              onChange={(e) => {
                setCreateTouched((prev) => ({ ...prev, name: true }));
                setCreateForm({ ...createForm, name: e.target.value });
              }}
            />
            <Select
              label={tr('Nomad 集群', 'Nomad Cluster')}
              value={selectedNomadId}
              onChange={(e) => {
                const nextNomad = e.target.value;
                const sug = suggestCreateDefaults(nextNomad, selectedTargetId, isConsul ? 'nomad_consul' : 'nomad_vault_jwt');
                setCreateForm((prev) => ({
                  ...prev,
                  source_cluster_id: nextNomad,
                  name: createTouched.name ? prev.name : sug.name,
                  auth_path: createTouched.auth_path ? prev.auth_path : sug.authPath,
                }));
              }}
            >
              {nomadClusters.map((c) => {
                const bound = items.find((it) => it.source_cluster_id === c.id && it.integration_type === createForm.integration_type);
                return (
                  <option key={c.id} value={c.id}>
                    {c.name}{bound ? tr(`（已绑定联动：${bound.name}）`, ` (bound: ${bound.name})`) : ''}
                  </option>
                );
              })}
            </Select>
            {existingForNomad && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                {tr(
                  `该 Nomad 集群已绑定同类型联动「${existingForNomad.name}」（指向 ${existingForNomad.target_cluster || existingForNomad.target_cluster_id}）。每个 Nomad 集群最多可同时绑定 1 个 Vault 和 1 个 Consul。`,
                  `This Nomad cluster is already bound to "${existingForNomad.name}". A Nomad cluster can bind at most 1 Vault and 1 Consul cluster.`,
                )}
              </p>
            )}
            <Select
              label={isConsul ? tr('Consul 集群（服务发现与 Connect 网格）', 'Consul Cluster (Discovery & Connect Mesh)') : tr('Vault 集群（密码存在这里）', 'Vault Cluster (where secrets live)')}
              value={selectedTargetId}
              onChange={(e) => {
                const nextTarget = e.target.value;
                const sug = suggestCreateDefaults(selectedNomadId, nextTarget, isConsul ? 'nomad_consul' : 'nomad_vault_jwt');
                setCreateForm((prev) => ({
                  ...prev,
                  target_cluster_id: nextTarget,
                  auth_path: createTouched.auth_path ? prev.auth_path : sug.authPath,
                }));
              }}
            >
              {targetClusters.length === 0 ? (
                <option value="">{isConsul ? tr('暂无 Consul 集群', 'No Consul clusters') : tr('暂无 Vault 集群', 'No Vault clusters')}</option>
              ) : (
                targetClusters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)
              )}
            </Select>
            {isConsul && (
              <Select
                label={tr('节点连接策略（Option A：优先同机 Agent + 远端回退）', 'Connectivity Strategy (Option A: Co-located Preferred + Remote Fallback)')}
                value={createForm.connect_mode}
                onChange={(e) => setCreateForm({ ...createForm, connect_mode: e.target.value as 'prefer_colocated' | 'remote_only' })}
              >
                <option value="prefer_colocated">{tr('prefer_colocated · 优先连本机 127.0.0.1（支持 Connect Envoy），无同机 Consul 时回退远端 Server', 'prefer_colocated · Local 127.0.0.1 (Connect-ready) with remote Server fallback')}</option>
                <option value="remote_only">{tr('remote_only · 全部 Nomad 节点直连远端 Consul Server（不支持 Connect Sidecar）', 'remote_only · Direct to Consul Server (no Connect Sidecars)')}</option>
              </Select>
            )}
            <details className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/40">
              <summary className="cursor-pointer font-medium text-slate-700 dark:text-slate-200">
                {tr(`高级参数（${isConsul ? 'Auth 前缀' : 'Auth Mount'}：`, `Advanced Options (${isConsul ? 'Auth Prefix' : 'Auth Mount'}: `)}<code className="font-mono">{createForm.auth_path || tr('自动生成', 'auto')}</code>）
              </summary>
              <div className="mt-3 space-y-2">
                <Input
                  label={isConsul ? 'Consul JWT Auth Prefix' : 'Vault JWT Auth Mount'}
                  hint={tr('多个 Nomad 集群复用同一目标集群时使用不同前缀以区分（留空自动生成）。', 'Distinct prefix/mount per Nomad cluster sharing the target (auto-generated if blank).')}
                  value={createForm.auth_path}
                  onChange={(e) => {
                    setCreateTouched((prev) => ({ ...prev, auth_path: true }));
                    setCreateForm({ ...createForm, auth_path: e.target.value });
                  }}
                />
              </div>
            </details>
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setShowCreate(false)}>{tr('取消', 'Cancel')}</Button>
              <Button type="submit" variant="primary" disabled={Boolean(existingForNomad) || !selectedTargetId}>{tr('创建联动', 'Create Integration')}</Button>
            </div>
          </form>
        );
      })()}
    </Modal>
  );
}
