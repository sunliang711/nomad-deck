import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, Search } from 'lucide-react';
import type { Node } from '../../api/nodes.ts';
import { HostIdentityLink } from '../../components/HostIdentityLink';
import { Badge, Button, Card, EmptyState, Select, StatusBadge } from '../../components/ui';
import { useI18n } from '../../lib/i18n';
import { dockerModeLabelOf, dockerStatusLabelOf } from './labels';
import { dockerHostPath } from './navigation';
import type { DockerTab } from './types';
import type { InstallBatchState } from './useInstallBatch';

/** Host matrix tab: Docker Engine state of every managed host, with batch install of missing engines. */
export function HostMatrix({
  nodes,
  isAdmin,
  batch,
  switchTab,
}: {
  nodes: Node[];
  isAdmin: boolean;
  batch: InstallBatchState;
  switchTab: (next: DockerTab, extra?: Record<string, string>) => void;
}) {
  const { locale, tr } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const { batchSelected, setBatchSelected, batchBusy, handleBatchInstall } = batch;

  const hostQuery = searchParams.get('q') || '';
  const modeParam = searchParams.get('mode') || '';
  const modeFilter = ['managed', 'external', 'absent'].includes(modeParam) ? modeParam : 'all';

  const updateHostFilter = (key: 'q' | 'mode', value: string) => {
    const params = new URLSearchParams(searchParams);
    if (value && (key !== 'mode' || value !== 'all')) params.set(key, value);
    else params.delete(key);
    setSearchParams(params, { replace: true });
  };

  const filteredNodes = useMemo(() => {
    const q = hostQuery.trim().toLowerCase();
    return nodes.filter((n) => {
      const mode = n.docker_mode || 'absent';
      if (modeFilter !== 'all' && mode !== modeFilter) return false;
      if (!q) return true;
      return (
        String(n.name || '').toLowerCase().includes(q) ||
        String(n.host || '').toLowerCase().includes(q) ||
        String(n.docker_version || '').toLowerCase().includes(q)
      );
    });
  }, [nodes, hostQuery, modeFilter]);

  const selectableHosts = useMemo(
    () => filteredNodes.filter((n) => !n.docker_mode || n.docker_mode === 'absent'),
    [filteredNodes],
  );
  // 当前列表没有待安装主机时，隐藏批量安装勾选列。
  const showBatchSelection = isAdmin && selectableHosts.length > 0;

  return (
    <Card
      title={tr('宿主机 Docker Engine 状态矩阵', 'Host Docker Engine Matrix')}
      description={tr('查看并管理所有纳管 Linux 主机上的容器引擎；业务容器请前往 Nomad Job 中心部署和观测。', 'View and manage Docker Engines across all managed Linux hosts; manage business containers in Nomad Job Center.')}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && batchSelected.length > 0 && (
            <Button size="sm" variant="primary" loading={batchBusy} onClick={() => void handleBatchInstall()}>
              {tr(`为选中的 ${batchSelected.length} 台安装 Docker`, `Install Docker on ${batchSelected.length} selected`)}
            </Button>
          )}
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              type="search"
              value={hostQuery}
              onChange={(e) => updateHostFilter('q', e.target.value)}
              aria-label={tr('搜索宿主机', 'Search Hosts')}
              placeholder={tr('搜索主机 / IP / 版本...', 'Filter host / IP / version...')}
              className="h-8 w-48 rounded-lg border border-slate-200 bg-white pl-8 pr-2.5 text-xs text-slate-800 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
          <div className="w-36">
            <Select
              size="sm"
              aria-label={tr('筛选 Docker 模式', 'Filter Docker Mode')}
              value={modeFilter}
              onChange={(e) => updateHostFilter('mode', e.target.value)}
            >
              <option value="all">{tr('全部模式', 'All Modes')}</option>
              <option value="managed">{tr('平台托管', 'Managed')}</option>
              <option value="external">{tr('外部安装', 'External')}</option>
              <option value="absent">{tr('未安装', 'Not Installed')}</option>
            </Select>
          </div>
        </div>
      }
    >
      {nodes.length === 0 ? (
        <EmptyState
          title={tr('尚未纳管 Linux 主机', 'No Linux Hosts Registered')}
          description={tr('请先在「基础设施」中添加并探测 Linux 主机，再回到此页面安装与治理 Docker。', 'Add and probe Linux hosts in Infrastructure first, then manage Docker here.')}
          action={
            <Link
              to="/infra"
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
            >
              <span>{tr('前往基础设施', 'Go to Infrastructure')}</span>
            </Link>
          }
        />
      ) : filteredNodes.length === 0 ? (
        <EmptyState
          title={tr('没有匹配的主机', 'No Matching Hosts')}
          description={tr('尝试清空搜索关键字或切换 Docker 模式筛选条件。', 'Try clearing the search query or switching the Docker mode filter.')}
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                {showBatchSelection && (
                  <th className="w-8 py-2.5 pl-2 align-middle">
                    <input
                      type="checkbox"
                      className="block cursor-pointer"
                      aria-label={tr('选择全部未安装 Docker 的主机', 'Select all hosts without Docker')}
                      title={tr('全选当前列表中未安装 Docker 的主机，用于批量安装', 'Select all hosts without Docker in the current list for batch installation')}
                      checked={selectableHosts.every((n) => batchSelected.includes(n.id))}
                      onChange={(e) =>
                        setBatchSelected(
                          e.target.checked
                            ? selectableHosts.map((n) => n.id)
                            : [],
                        )
                      }
                    />
                  </th>
                )}
                <th className="py-2.5 pl-2 pr-4">{tr('主机 / 地址', 'Host / Address')}</th>
                <th className="py-2.5 pr-4">{tr('主机连通性', 'Host Status')}</th>
                <th className="py-2.5 pr-4">{tr('Docker 模式', 'Docker Mode')}</th>
                <th className="py-2.5 pr-4">{tr('引擎版本与状态', 'Version & Status')}</th>
                <th className="py-2.5 pr-4">{tr('系统环境', 'OS / Arch')}</th>
                <th className="py-2.5 text-right">{tr('操作', 'Actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filteredNodes.map((n) => (
                <tr key={n.id}>
                  {showBatchSelection && (
                    <td className="py-1.5 pl-2 align-middle">
                      {(!n.docker_mode || n.docker_mode === 'absent') && (
                        <input
                          type="checkbox"
                          className="block cursor-pointer"
                          aria-label={tr(`选择 ${n.name} 批量安装 Docker`, `Select ${n.name} for batch install`)}
                          checked={batchSelected.includes(n.id)}
                          onChange={(e) =>
                            setBatchSelected((cur) => (e.target.checked ? [...cur, n.id] : cur.filter((id) => id !== n.id)))
                          }
                        />
                      )}
                    </td>
                  )}
                  <td className="py-1.5 pr-3">
                    <HostIdentityLink
                      to={dockerHostPath(n.id, 'overview', searchParams)}
                      name={n.name}
                      address={`${n.ssh_user}@${n.host}:${n.ssh_port}`}
                      controlPlaneBadge={
                        n.is_control_plane_host
                          ? {
                              label: tr('同机', 'Co-located'),
                              tone: n.control_plane_in_docker ? 'amber' : 'neutral',
                              tip: n.control_plane_in_docker
                                ? tr(
                                    '该主机与 NomadDeck 控制面同机，且当前控制面运行在 Docker 容器中：请勿在此重装或重启该主机 Docker，否则会中断控制面服务。',
                                    'Co-located with NomadDeck control plane running inside a Docker container: do not reinstall or restart Docker here, as it will interrupt the control plane.',
                                  )
                                : tr(
                                    '该主机与 NomadDeck 控制面同机；当前控制面以宿主机进程运行，未运行在 Docker 容器中，操作该主机 Docker 不会中断控制面。',
                                    'Co-located with NomadDeck control plane running natively on the host (not in Docker); Docker operations here will not interrupt the control plane.',
                                  ),
                            }
                          : null
                      }
                    />
                  </td>
                  <td className="py-3 pr-4 whitespace-nowrap">
                    <StatusBadge value={n.status || 'unknown'} />
                  </td>
                  <td className="py-3 pr-4 whitespace-nowrap">
                    <Badge tone={!n.docker_mode || n.docker_mode === 'absent' ? 'neutral' : n.docker_mode === 'managed' ? 'blue' : 'amber'}>
                      {dockerModeLabelOf(n.docker_mode, locale)}
                    </Badge>
                  </td>
                  <td className="py-3 pr-4 whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-slate-800 dark:text-slate-200">{n.docker_version || '-'}</span>
                      {n.docker_mode && n.docker_mode !== 'absent' && <StatusBadge value={n.docker_status || 'unknown'} />}
                    </div>
                    {dockerStatusLabelOf(n.docker_status, locale) && (
                      <div className="mt-0.5 text-[11px] text-slate-500">{dockerStatusLabelOf(n.docker_status, locale)}</div>
                    )}
                  </td>
                  <td className="py-3 pr-4">
                    <div className="truncate max-w-[200px] text-slate-700 dark:text-slate-300" title={n.os_info || ''}>
                      {n.os_info || '-'}
                    </div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {[n.arch, n.package_manager].filter(Boolean).join(' · ') || '-'}
                    </div>
                  </td>
                  <td className="py-3 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <Button
                        size="sm"
                        onClick={() => {
                          switchTab('overview', { node: n.id });
                        }}
                      >
                        <ArrowRight className="h-3.5 w-3.5" />
                        <span>{tr('详情', 'Details')}</span>
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
