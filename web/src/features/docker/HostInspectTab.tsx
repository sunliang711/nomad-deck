import { RefreshCw } from 'lucide-react';
import type { Node } from '../../api/nodes.ts';
import { Button, Card, EmptyState, ErrorAlert, LoadingState } from '../../components/UI';
import { useI18n } from '../../lib/i18n';
import { InspectBuildCache } from './InspectBuildCache';
import { InspectCleanupBar } from './InspectCleanupBar';
import { InspectConfigDrift } from './InspectConfigDrift';
import { InspectContainers } from './InspectContainers';
import { InspectDiskUsage } from './InspectDiskUsage';
import { InspectImages } from './InspectImages';
import { InspectLastCleanup } from './InspectLastCleanup';
import { InspectVolumes } from './InspectVolumes';
import type { HostInspectState } from './useHostInspect';

/** Inspect & prune tab: live read-only inspection of a host's Docker runtime and selective cleanup. */
export function HostInspectTab({
  host,
  nodeId,
  isAdmin,
  inspect,
  onInstall,
}: {
  host: Node;
  nodeId: string;
  isAdmin: boolean;
  inspect: HostInspectState;
  onInstall: () => void;
}) {
  const { tr } = useI18n();
  const { inspectData, inspectLoading, inspectErr, setInspectErr, runInspect, diskDetail, selectedImagesSummary, selectedContainers, selectedVolumes, pruneOpts, lastCleanup } = inspect;
  return (
    <div className="space-y-4">
      <Card
        title={tr('宿主机运行时实时巡检', 'Live Host Runtime Inspector')}
        description={tr('只读探测当前主机的磁盘占用、本地镜像、容器归属（识别非 Nomad 孤儿容器）与配置文件差异。', 'Read-only probe for this host’s disk usage, local images, container ownership (detect non-Nomad containers), and config drift.')}
        actions={
            <Button
              variant="primary"
              size="sm"
              loading={inspectLoading}
              disabled={!host.docker_mode || host.docker_mode === 'absent'}
              onClick={() => void runInspect(nodeId)}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{tr('重新巡检', 'Re-inspect')}</span>
            </Button>
        }
      >
        <ErrorAlert message={inspectErr} onClose={() => setInspectErr('')} />
        {!host.docker_mode || host.docker_mode === 'absent' || inspectData?.mode === 'absent' ? (
          <EmptyState
            title={tr('该主机尚未安装 Docker Engine', 'Docker Engine Not Installed on This Host')}
            description={tr('安装 Docker Engine 后即可查看空间占用、镜像列表并执行安全清理。', 'Install Docker Engine to inspect disk usage, images, and run safe pruning.')}
            action={isAdmin ? <Button variant="primary" onClick={onInstall}>{tr('安装 Docker', 'Install Docker')}</Button> : undefined}
          />
        ) : inspectLoading && !inspectData ? (
          <LoadingState label={tr('正在通过 SSH 采集节点 Docker 运行时状态...', 'Collecting host Docker runtime state over SSH...')} />
        ) : !inspectData ? (
          <EmptyState
            title={tr('尚未采集节点信息', 'Not Inspected Yet')}
            action={
              <Button variant="primary" onClick={() => void runInspect(nodeId)}>
                {tr('开始巡检', 'Inspect Now')}
              </Button>
            }
          />
        ) : (
          <div className="space-y-5">
            {inspectData.inspect_error && (
              <ErrorAlert
                message={tr(`部分巡检命令返回异常：${inspectData.inspect_error}`, `Runtime probe reported an error: ${inspectData.inspect_error}`)}
              />
            )}

            <div className="space-y-3">
              <InspectDiskUsage inspect={inspect} data={inspectData} />
              {diskDetail === 'images' && <InspectImages inspect={inspect} data={inspectData} isAdmin={isAdmin} />}
              {diskDetail === 'containers' && <InspectContainers inspect={inspect} data={inspectData} isAdmin={isAdmin} />}
              {diskDetail === 'local-volumes' && <InspectVolumes inspect={inspect} data={inspectData} isAdmin={isAdmin} />}
              {diskDetail === 'build-cache' && <InspectBuildCache inspect={inspect} isAdmin={isAdmin} />}
            </div>

            {isAdmin && (selectedImagesSummary.count > 0 || selectedContainers.length > 0 || selectedVolumes.length > 0 || pruneOpts.build_cache) && (
              <InspectCleanupBar inspect={inspect} data={inspectData} />
            )}

            {lastCleanup?.nodeId === nodeId && <InspectLastCleanup inspect={inspect} />}

            <InspectConfigDrift inspect={inspect} data={inspectData} />

          </div>
        )}
      </Card>
    </div>
  );
}
