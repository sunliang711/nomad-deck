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
    <Modal open={showCreate} title={tr('新建 Nomad-Vault 联动', 'New Nomad-Vault Integration')} onClose={() => setShowCreate(false)}>
      {(() => {
        const nomadClusters = clusters.filter((c) => c.type === 'nomad');
        const vaultClusters = clusters.filter((c) => c.type === 'vault');
        const selectedNomadId = createForm.source_cluster_id || nomadClusters[0]?.id || '';
        const selectedVaultId = createForm.target_cluster_id || vaultClusters[0]?.id || '';
        const existingForNomad = items.find((it) => it.source_cluster_id === selectedNomadId);
        return (
          <form onSubmit={createIntegration} className="space-y-3 text-xs">
            <ErrorAlert message={createErr} onClose={() => setCreateErr('')} />
            <Input
              label={tr('联动名称', 'Integration Name')}
              required
              placeholder={tr('例：nomad-vault', 'e.g. nomad-vault')}
              value={createForm.name}
              onChange={(e) => {
                setCreateTouched((prev) => ({ ...prev, name: true }));
                setCreateForm({ ...createForm, name: e.target.value });
              }}
            />
            <Select
              label={tr('Nomad 集群（使用密码的任务跑在这里）', 'Nomad Cluster (where workloads run)')}
              value={selectedNomadId}
              onChange={(e) => {
                const nextNomad = e.target.value;
                const sug = suggestCreateDefaults(nextNomad, selectedVaultId);
                setCreateForm((prev) => ({
                  ...prev,
                  source_cluster_id: nextNomad,
                  name: createTouched.name ? prev.name : sug.name,
                  auth_path: createTouched.auth_path ? prev.auth_path : sug.authPath,
                }));
              }}
            >
              {nomadClusters.map((c) => {
                const bound = items.find((it) => it.source_cluster_id === c.id);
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
                  `该 Nomad 集群已绑定联动「${existingForNomad.name}」（指向 ${existingForNomad.target_cluster || existingForNomad.target_cluster_id}）。一个 Nomad 集群只能绑定一个 Vault；一个 Vault 可对接多个 Nomad 集群。`,
                  `This Nomad cluster is already bound to "${existingForNomad.name}" (${existingForNomad.target_cluster || existingForNomad.target_cluster_id}). A Nomad cluster can bind only one Vault, while one Vault can serve multiple Nomad clusters.`,
                )}
              </p>
            )}
            <Select
              label={tr('Vault 集群（密码存在这里）', 'Vault Cluster (where secrets live)')}
              value={selectedVaultId}
              onChange={(e) => {
                const nextVault = e.target.value;
                const sug = suggestCreateDefaults(selectedNomadId, nextVault);
                setCreateForm((prev) => ({
                  ...prev,
                  target_cluster_id: nextVault,
                  auth_path: createTouched.auth_path ? prev.auth_path : sug.authPath,
                }));
              }}
            >
              {vaultClusters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            <details className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/40">
              <summary className="cursor-pointer font-medium text-slate-700 dark:text-slate-200">
                {tr('高级参数（Auth Mount：', 'Advanced Options (Auth Mount: ')}<code className="font-mono">{createForm.auth_path || tr('自动生成', 'auto')}</code>）
              </summary>
              <div className="mt-3 space-y-2">
                <Input
                  label="Vault JWT Auth Mount"
                  hint={tr('同一个 Vault 对接多个 Nomad 集群时需使用不同的 Auth 路径（已自动避开冲突，留空则按集群名自动生成）。', 'Each Nomad cluster sharing the same Vault needs a distinct auth mount path (auto-generated if blank).')}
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
              <Button type="submit" variant="primary" disabled={Boolean(existingForNomad)}>{tr('创建联动', 'Create Integration')}</Button>
            </div>
          </form>
        );
      })()}
    </Modal>
  );
}
