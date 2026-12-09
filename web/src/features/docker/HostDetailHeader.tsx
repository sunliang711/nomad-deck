import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Server as ServerIcon } from 'lucide-react';
import type { Node } from '../../api/nodes.ts';
import { Badge, Button, Card, EmptyState, SectionTabs, StatusBadge } from '../../components/ui';
import { useI18n } from '../../lib/i18n';
import { dockerModeLabelOf, dockerStatusLabelOf } from './labels';
import { dockerMatrixPath, type DockerHostTab } from './navigation';
import type { DockerTab } from './types';

/** Breadcrumb, identity and detail tabs of the selected host, or a not-found notice. */
export function HostDetailHeader({
  nodeId,
  host,
  tab,
  isAdmin,
  err,
  switchTab,
}: {
  nodeId: string;
  host: Node | null;
  tab: DockerTab;
  isAdmin: boolean;
  err: string;
  switchTab: (next: DockerTab) => void;
}) {
  const { locale, tr } = useI18n();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  return (
    <>
      <nav aria-label={tr('宿主机详情导航', 'Host Detail Navigation')} className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
        <Link to={dockerMatrixPath(searchParams)} className="inline-flex items-center gap-1.5 text-indigo-600 hover:underline dark:text-indigo-400">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          {tr('返回宿主机矩阵', 'Back to Host Matrix')}
        </Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page">{host?.name || nodeId}</span>
      </nav>
      {host ? (
        <div className="space-y-4 rounded-2xl border border-[#e3e8f1] bg-white p-5 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold text-slate-900 dark:text-slate-100">
                <ServerIcon className="h-5 w-5 shrink-0 text-indigo-500" aria-hidden="true" />
                <span className="break-all">{host.name}</span>
                {host.is_control_plane_host && (
                  <Badge tone={host.control_plane_in_docker ? 'amber' : 'neutral'}>{tr('同机', 'Co-located')}</Badge>
                )}
              </h2>
              <div className="mt-1 break-all font-mono text-xs text-slate-500 dark:text-slate-400">
                {host.ssh_user}@{host.host}:{host.ssh_port}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge value={host.status || 'unknown'} />
              <Badge tone={host.docker_mode === 'managed' ? 'blue' : host.docker_mode === 'external' ? 'amber' : 'neutral'}>
                {dockerModeLabelOf(host.docker_mode || 'absent', locale)}
              </Badge>
              {host.docker_mode && host.docker_mode !== 'absent' && <StatusBadge value={host.docker_status || 'unknown'} />}
            </div>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span>Docker <span className="font-mono text-slate-800 dark:text-slate-200">{host.docker_version || '-'}</span></span>
            <span>{host.os_info || tr('系统信息待探测', 'OS Not Probed')}</span>
            <span className="font-mono">{host.arch || '-'}</span>
          </div>
          <SectionTabs
            variant="underline"
            tabs={[
              { id: 'overview', label: tr('概览', 'Overview') },
              { id: 'inspect', label: tr('巡检与清理', 'Inspect & Prune') },
              ...(isAdmin
                ? [
                    { id: 'config', label: tr('配置与升级', 'Config & Upgrade') },
                    { id: 'proxy', label: tr('镜像拉取代理', 'Pull Proxy') },
                  ]
                : []),
            ]}
            active={tab}
            onChange={(id) => switchTab(id as DockerHostTab)}
          />
        </div>
      ) : (
        <Card>
          <EmptyState
            title={tr('未找到该宿主机', 'Host Not Found')}
            description={err || tr('该宿主机可能已被移除，请返回矩阵选择现有主机。', 'This host may have been removed. Return to the matrix and select an existing host.')}
            action={<Button onClick={() => navigate(dockerMatrixPath(searchParams))}>{tr('返回宿主机矩阵', 'Back to Host Matrix')}</Button>}
          />
        </Card>
      )}
    </>
  );
}

/** Overview tab of a host: engine and system facts. */
export function HostOverview({ host }: { host: Node }) {
  const { locale, tr } = useI18n();
  return (
    <div>
      <Card title={tr('引擎与宿主机信息', 'Engine & Host Information')}>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-3 text-xs">
          <dt className="text-slate-500">{tr('Docker 版本', 'Docker Version')}</dt>
          <dd className="m-0 break-all font-mono text-slate-800 dark:text-slate-200">{host.docker_version || '-'}</dd>
          <dt className="text-slate-500">{tr('管理模式', 'Management Mode')}</dt>
          <dd className="m-0 text-slate-800 dark:text-slate-200">{dockerModeLabelOf(host.docker_mode || 'absent', locale)}</dd>
          <dt className="text-slate-500">{tr('引擎状态', 'Engine Status')}</dt>
          <dd className="m-0 text-slate-800 dark:text-slate-200">{!host.docker_mode || host.docker_mode === 'absent' ? tr('未安装', 'Not Installed') : dockerStatusLabelOf(host.docker_status, locale) || tr('待探测', 'Pending Probe')}</dd>
          <dt className="text-slate-500">{tr('系统环境', 'Operating System')}</dt>
          <dd className="m-0 break-words text-slate-800 dark:text-slate-200">{host.os_info || '-'}</dd>
          <dt className="text-slate-500">{tr('架构 / 包管理器', 'Architecture / Package Manager')}</dt>
          <dd className="m-0 break-all font-mono text-slate-800 dark:text-slate-200">{[host.arch, host.package_manager].filter(Boolean).join(' · ') || '-'}</dd>
        </dl>
      </Card>
    </div>
  );
}
