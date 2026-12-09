import { Button, SectionTabs } from '../../components/ui';
import type { NomadPageState } from './useNomadPage';
import { NomadPoliciesSection } from './NomadPoliciesSection';
import { NomadTenantsSection } from './NomadTenantsSection';
import { NomadTokensSection } from './NomadTokensSection';

/** Governance tab: namespaces and node pools, ACL policies, ACL tokens and roles. */
export function NomadGovernanceTab({ v }: { v: NomadPageState }) {
  const { govSubTab, setGovSubTab, namespaces, pools, policies, tokens, roles, handleRevealMgmtToken, isAdmin, tr } = v;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTabs
          variant="underline"
          tabs={[
            { id: 'tenants', label: 'Namespaces & Node Pools', badge: namespaces.length + pools.length },
            { id: 'policies', label: 'ACL Policies', badge: policies.length },
            { id: 'tokens', label: 'ACL Tokens & Roles', badge: tokens.length + roles.length },
          ]}
          active={govSubTab}
          onChange={(next) => setGovSubTab(next as 'tenants' | 'policies' | 'tokens')}
        />
        {isAdmin && (
          <Button size="sm" onClick={handleRevealMgmtToken}>
            {tr('查看 Management (Root) Token', 'Reveal Management (Root) Token')}
          </Button>
        )}
      </div>

      {govSubTab === 'tenants' && <NomadTenantsSection v={v} />}

      {govSubTab === 'policies' && <NomadPoliciesSection v={v} />}

      {govSubTab === 'tokens' && <NomadTokensSection v={v} />}
    </div>
  );
}
