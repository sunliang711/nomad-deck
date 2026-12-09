import { type JobCenterTab } from '../../lib/selectionMemory';
import { SectionTabs, Select } from '../../components/ui';
import { ItemSwitcher } from '../../components/ItemSwitcher';
import { STARTER_SAMPLES } from '../../lib/jobBlueprints';
import type { JobCenterPageState } from './useJobCenterPage';

/** Cluster and namespace pickers and the page tabs. */
export function JobCenterToolbar({ v }: { v: JobCenterPageState }) {
  const { clusters, clusterId, setClusterId, namespace, setNamespace, jobs, templates, pageTab, updatePageTab, setInspectingJob, loadJobs, namespaceOptions, tr } = v;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <ItemSwitcher
          label={tr('Nomad 集群', 'Nomad Cluster')}
          selectedId={clusterId}
          onSelect={(id) => {
            setClusterId(id);
            setInspectingJob(null, { clusterId: id });
          }}
          items={clusters.map((c) => ({
            id: c.id,
            name: c.name,
            status: c.init_state === 'uninitialized' ? 'uninitialized' : c.health_status,
          }))}
        />
        <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <span className="shrink-0">{tr('命名空间', 'Namespace')}</span>
          <div className="w-40">
            <Select
              aria-label={tr('任务命名空间', 'Job Namespace')}
              size="sm"
              value={namespace}
              onChange={(e) => {
                setNamespace(e.target.value);
                setInspectingJob(null, { namespace: e.target.value });
              }}
            >
              {pageTab === 'list' && <option value="*">{tr('全部 Namespace (*)', 'All Namespaces (*)')}</option>}
              {namespaceOptions.map((ns) => (
                <option key={ns} value={ns}>
                  {ns}
                </option>
              ))}
            </Select>
          </div>
        </div>
      </div>

      <SectionTabs
        tabs={[
          { id: 'list', label: tr('运行态 Jobs', 'Runtime Jobs'), badge: jobs.length },
          { id: 'templates', label: tr('模板库', 'Templates'), badge: STARTER_SAMPLES.length + templates.length },
        ]}
        active={pageTab}
        onChange={(next) => {
          const nextTab = next as JobCenterTab;
          updatePageTab(nextTab);
          if (nextTab === 'list') void loadJobs();
        }}
      />
    </div>
  );
}
