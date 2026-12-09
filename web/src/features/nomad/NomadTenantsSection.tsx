import { Plus } from 'lucide-react';
import { Button, Card } from '../../components/ui';
import type { NomadPageState } from './useNomadPage';

/** Namespaces and node pools. */
export function NomadTenantsSection({ v }: { v: NomadPageState }) {
  const { nodes, namespaces, pools, setGovernanceEdit, isAdmin, tr } = v;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card
        title={`Namespaces (${namespaces.length})`}
        description={tr('多租户逻辑隔离空间，控制任务、变量与 ACL 权限边界', 'Logical multi-tenant isolation for jobs, variables, and ACL boundaries')}
        actions={
          isAdmin && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => setGovernanceEdit({ kind: 'namespaces', name: '', description: '', meta: {}, creating: true })}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('新建 Namespace', 'New Namespace')}</span>
            </Button>
          )
        }
      >
        <div className="space-y-2 text-xs">
          {namespaces.map((ns) => (
            <div
              key={ns.name}
              className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/50 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/30"
            >
              <div className="min-w-0">
                <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">{ns.name}</div>
                {ns.description && <div className="mt-0.5 text-[11px] text-slate-500 truncate">{ns.description}</div>}
              </div>
              {isAdmin && (
                <Button
                  size="sm"
                  onClick={() =>
                    setGovernanceEdit({
                      kind: 'namespaces',
                      name: ns.name,
                      description: ns.description || '',
                      meta: ns.meta || {},
                      creating: false,
                    })
                  }
                >
                  {tr('编辑', 'Edit')}
                </Button>
              )}
            </div>
          ))}
        </div>
      </Card>

      <Card
        title={`Node Pools (${pools.length})`}
        description={tr('按硬件规格或业务分组划分 Client 节点调度池', 'Group Client nodes by hardware profile or workload tier')}
        actions={
          isAdmin && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => setGovernanceEdit({ kind: 'node-pools', name: '', description: '', meta: {}, creating: true })}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('新建 Node Pool', 'New Node Pool')}</span>
            </Button>
          )
        }
      >
        <div className="space-y-2 text-xs">
          {pools.map((p) => (
            <div
              key={p.name}
              className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/50 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/30"
            >
              <div className="min-w-0">
                <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">{p.name}</div>
                {p.description && <div className="mt-0.5 text-[11px] text-slate-500 truncate">{p.description}</div>}
              </div>
              {isAdmin && (
                <Button
                  size="sm"
                  onClick={() =>
                    setGovernanceEdit({
                      kind: 'node-pools',
                      name: p.name,
                      description: p.description || '',
                      meta: p.meta || {},
                      creating: false,
                    })
                  }
                >
                  {tr('编辑', 'Edit')}
                </Button>
              )}
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
