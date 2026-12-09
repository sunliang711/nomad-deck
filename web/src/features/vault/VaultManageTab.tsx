import { RefreshCw } from 'lucide-react';
import { VaultKVWorkbench } from './VaultKVWorkbench';
import { Button, SectionTabs } from '../../components/UI';
import type { VaultPageState } from './useVaultPage';
import { VaultAuthCard } from './VaultAuthCard';
import { VaultPoliciesCard } from './VaultPoliciesCard';

/** Auth / Policy / KV tab. */
export function VaultManageTab({ v }: { v: VaultPageState }) {
  const { selectedId, auths, policies, mounts, manageTab, setManageTab, kvMount, setShowKVMount, loadManage, isAdmin, tr } = v;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTabs
          variant="underline"
          tabs={[
            { id: 'kv', label: 'KV', badge: mounts.length },
            { id: 'policies', label: 'ACL Policies', badge: policies.length },
            { id: 'auth', label: tr('Auth 认证方法', 'Auth Methods'), badge: auths.length },
          ]}
          active={manageTab}
          onChange={(next) => setManageTab(next as 'kv' | 'policies' | 'auth')}
        />
        <Button size="sm" onClick={() => void loadManage()}>
          <RefreshCw className="h-3.5 w-3.5" />
          <span>{tr('刷新数据', 'Refresh')}</span>
        </Button>
      </div>

      {manageTab === 'kv' && (
        <VaultKVWorkbench
          key={selectedId}
          clusterId={selectedId}
          mounts={mounts}
          isAdmin={isAdmin}
          preferredMount={kvMount}
          onEnableMount={() => setShowKVMount(true)}
        />
      )}

      {manageTab === 'policies' && <VaultPoliciesCard v={v} />}

      {manageTab === 'auth' && <VaultAuthCard v={v} />}
    </div>
  );
}
