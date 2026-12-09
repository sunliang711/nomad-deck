import { Link } from 'react-router-dom';
import { ArrowUpRight, Search } from 'lucide-react';
import { searchNomad } from '../../api/nomad.ts';
import { Button, SectionTabs, Select } from '../../components/ui';
import { NAMESPACE_SCOPED_TABS } from './useNomadWorkbench';
import type { NomadWorkbenchState } from './useNomadWorkbench';

/** Sub-view tabs, namespace filter, search and refresh. */
export function WorkbenchToolbar({ w }: { w: NomadWorkbenchState }) {
  const { subTab, setSubTab, namespace, setNamespace, namespaces, searchQ, setSearchQ, setSearchRes, clients, servers, topology, volumes, plugins, variables, evaluations, setErr, clusterId, tr } = w;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5">
      <SectionTabs
        variant="underline"
        tabs={[
          { id: 'clients', label: 'Clients', title: tr('运行任务容器/Allocations 的计算工作节点，可执行调度启用/禁用与 Drain 排空', 'Worker nodes running allocations; supports scheduling eligibility toggle and Drain') },
          { id: 'servers', label: 'Servers', title: tr('通过 Raft 共识维护集群状态和执行调度决策的控制面节点', 'Control-plane nodes maintaining cluster state via Raft consensus and scheduling') },
          { id: 'topology', label: tr('拓扑容量', 'Topology'), title: tr('按数据中心与节点汇总的 CPU/内存分配率与剩余调度容量视图', 'CPU and memory allocation summary grouped by datacenter and client node') },
          { id: 'storage', label: tr('存储 / CSI', 'Storage / CSI'), title: tr('Container Storage Interface 持久化卷及对应存储插件（如 Ceph/NFS/EBS）', 'Container Storage Interface persistent volumes and storage plugins') },
          { id: 'variables', label: 'Variables', title: tr('Nomad 内置键值密钥/配置存储，支持带 CAS（乐观锁版本号）的原子更新', 'Nomad built-in key-value secret/config store supporting CAS optimistic concurrency') },
          { id: 'evaluations', label: 'Evaluations', title: tr('每次 Job 变更、节点故障或周期触发产生的调度计算请求，用于决定 Allocation 迁移', 'Scheduler evaluation requests triggered by job updates, node failures, or periodic schedules') },
        ]}
        active={subTab}
        onChange={setSubTab}
      />

      <div className="flex flex-wrap items-center gap-2">
        {NAMESPACE_SCOPED_TABS.has(subTab) && (
          <div className="w-40">
            <Select
              aria-label={tr('工作台 Namespace', 'Workbench Namespace')}
              size="sm"
              value={namespace}
              onChange={(e) => setNamespace(e.target.value)}
            >
              <option value="*">{tr('全部 Namespace (*)', 'All Namespaces (*)')}</option>
              {(namespaces.length ? namespaces : [{ name: 'default' }]).map((ns: any) => {
                const nsName = ns.name || ns.Name;
                return (
                  <option key={nsName} value={nsName}>
                    {nsName}
                  </option>
                );
              })}
            </Select>
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!searchQ.trim()) return;
            void searchNomad(clusterId, searchQ.trim())
              .then((r) => setSearchRes(r))
              .catch((ex) => setErr(ex.message));
          }}
          className="flex items-center gap-1.5"
        >
          <input
            placeholder={tr('集群全局搜索…', 'Cluster global search...')}
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            className="h-8 w-40 rounded-lg border border-[#dce3ee] bg-white px-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
          <Button size="sm" type="submit" aria-label={tr('执行全局搜索', 'Run global search')}>
            <Search className="h-3.5 w-3.5" />
          </Button>
        </form>
        <Link
          to={`/jobs?cluster_id=${encodeURIComponent(clusterId)}`}
          className="inline-flex h-8 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 text-xs font-medium text-indigo-700 transition hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25"
        >
          <span>{tr('管理 Jobs', 'Manage Jobs')}</span>
          <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    </div>
  );
}
