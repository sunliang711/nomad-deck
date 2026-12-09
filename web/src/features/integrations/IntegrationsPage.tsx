import {
  Link2,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { ItemSwitcher } from '../../components/ItemSwitcher';
import {
  Button,
  Card,
  EmptyState,
  ErrorAlert,
  PageHeader,
} from '../../components/ui';
import { useIntegrationsPage } from './useIntegrationsPage';
import { IntegrationApplyBanner } from './IntegrationApplyBanner';
import { IntegrationCreateModal } from './IntegrationCreateModal';
import { IntegrationDetail } from './IntegrationDetail';
import { IntegrationDoctorModal } from './IntegrationDoctorModal';
import { IntegrationEditModal } from './IntegrationEditModal';
import { IntegrationExampleModal } from './IntegrationExampleModal';
import { IntegrationGuide } from './IntegrationGuide';
import { IntegrationPlanModal } from './IntegrationPlanModal';
import { IntegrationRoleModal } from './IntegrationRoleModal';

export function IntegrationsPage() {
  const v = useIntegrationsPage();
  const { items, selected, needsApply, err, setErr, load, selectItem, openCreateModal, integrationDisplayStatus, isAdmin, tr } = v;

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('集群联动', 'Integrations')}
        subtitle={tr('让 Nomad 任务自动拿“动态门禁卡”去 Vault 安全读取密码，无需在 Job 中写死任何凭据', 'Let Nomad jobs exchange OIDC workload identities for dynamic Vault tokens without hardcoding secrets')}
        actions={
          <>
            <Button onClick={() => void load()}>
              <RefreshCw className="h-4 w-4" />
              <span>{tr('刷新', 'Refresh')}</span>
            </Button>
            {isAdmin && (
              <Button variant="primary" onClick={openCreateModal}>
                <Plus className="h-4 w-4" />
                <span>{tr('新建联动', 'New Integration')}</span>
              </Button>
            )}
          </>
        }
      />

      <IntegrationGuide v={v} />

      {selected && needsApply && <IntegrationApplyBanner v={v} />}


      <ItemSwitcher
        label={tr('联动配置', 'Integration')}
        selectedId={selected?.id || ''}
        onSelect={(id) => void selectItem(id)}
        items={items.map((it) => ({
          id: it.id,
          name: it.name,
          status: integrationDisplayStatus(it),
          subtitle: `${it.source_cluster || it.source_cluster_id} ↔ ${it.target_cluster || it.target_cluster_id}`,
        }))}
      />

      <ErrorAlert message={err} onClose={() => setErr('')} />

      {!selected ? (
        <Card>
          <EmptyState
            icon={<Link2 className="w-6 h-6" />}
            title={tr('暂无 Nomad-Vault 联动配置', 'No Nomad-Vault Integrations')}
            description={tr('点击右上角「新建联动」，选好 Nomad 与 Vault 集群，即可打通自动认证并生成可直接使用的工作负载示例。', 'Click "New Integration" above to link a Nomad cluster with a Vault cluster and generate ready-to-run workload examples.')}
          />
        </Card>
      ) : (
        <IntegrationDetail v={v} />
      )}

      <IntegrationPlanModal v={v} />

      <IntegrationDoctorModal v={v} />

      <IntegrationExampleModal v={v} />

      <IntegrationCreateModal v={v} />

      <IntegrationEditModal v={v} />

      <IntegrationRoleModal v={v} />
    </div>
  );
}
