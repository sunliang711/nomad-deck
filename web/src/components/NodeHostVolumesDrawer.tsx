import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Database, Download, Loader2, RefreshCw, Upload } from 'lucide-react';
import { apiGet, openSSE } from '../lib/api';
import { isTaskActiveStatus } from '../lib/actionLabels';
import { useI18n } from '../lib/i18n';
import { useOpsDrawer } from '../lib/opsDrawer';
import {
  buildHostVolumeExportDownloadPath,
  buildHostVolumeExportTicketPath,
} from '../lib/volumeTransfer';
import { Drawer } from './Drawer';
import { Badge, Button, EmptyState, ErrorAlert } from './UI';
import { VolumeExportModal } from './VolumeExportModal';
import { VolumeImportModal } from './VolumeImportModal';

export interface HostVolumeAllocRef {
  alloc_id: string;
  job_id: string;
  namespace: string;
  task_group: string;
  client_status: string;
}

export interface NodeHostVolumeView {
  name: string;
  path: string;
  read_only: boolean;
  create: boolean;
  inherited: boolean;
  dir_exists: boolean;
  is_symlink?: boolean;
  non_empty: boolean;
  size_bytes: number;
  size: string;
  in_use_allocs: HostVolumeAllocRef[];
}

interface NodeHostVolumesReport {
  cluster_id: string;
  cluster_name: string;
  node_id: string;
  node_name: string;
  role: string;
  nomad_reachable: boolean;
  nomad_warning?: string;
  ssh_warning?: string;
  volumes: NodeHostVolumeView[];
}

function formatAllocLabel(a: HostVolumeAllocRef): string {
  const shortId = a.alloc_id.slice(0, 8);
  const nsPrefix = a.namespace && a.namespace !== 'default' ? `${a.namespace}/` : '';
  return `${nsPrefix}${a.job_id}:${a.task_group} (${shortId})`;
}

export function NodeHostVolumesDrawer({
  open,
  clusterId,
  nodeId,
  nodeName,
  isAdmin,
  onClose,
}: {
  open: boolean;
  clusterId: string;
  nodeId: string;
  nodeName: string;
  isAdmin: boolean;
  onClose: () => void;
}) {
  const { tr } = useI18n();
  const { openTask } = useOpsDrawer();

  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<NodeHostVolumesReport | null>(null);
  const [err, setErr] = useState('');
  const [exportTarget, setExportTarget] = useState<NodeHostVolumeView | null>(null);
  const [importTarget, setImportTarget] = useState<NodeHostVolumeView | null>(null);
  const [watchTaskId, setWatchTaskId] = useState('');

  const load = useCallback(async () => {
    if (!clusterId || !nodeId) return;
    setLoading(true);
    setErr('');
    try {
      const res = await apiGet<NodeHostVolumesReport>(
        `/api/v1/clusters/${encodeURIComponent(clusterId)}/nodes/${encodeURIComponent(nodeId)}/host-volumes`,
      );
      setReport(res);
    } catch (ex: any) {
      setErr(ex?.message || tr('加载节点 Host Volumes 失败', 'Failed to load node Host Volumes'));
    } finally {
      setLoading(false);
    }
  }, [clusterId, nodeId, tr]);

  useEffect(() => {
    if (!open) return;
    setReport(null);
    setExportTarget(null);
    setImportTarget(null);
    void load();
  }, [open, load]);

  useEffect(() => {
    if (!open || !watchTaskId) return;
    let active = true;
    const stop = openSSE(`/api/v1/operations/${watchTaskId}/stream`, {
      onEvent: (ev, data) => {
        if (!active) return;
        if (ev === 'done' && data) {
          stop();
          setWatchTaskId('');
          void load();
        }
      },
    });
    const timer = window.setInterval(() => {
      void apiGet<{ operation?: { status?: string } }>(`/api/v1/operations/${watchTaskId}`)
        .then((res) => {
          const st = res.operation?.status || '';
          if (st && !isTaskActiveStatus(st)) {
            window.clearInterval(timer);
            stop();
            if (active) {
              setWatchTaskId('');
              void load();
            }
          }
        })
        .catch(() => {});
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
      stop();
    };
  }, [open, watchTaskId, load]);

  if (!open) return null;

  const targetLabel = `${report?.cluster_name || clusterId} / ${report?.node_name || nodeName}`;

  return (
    <>
      <Drawer
        title={tr(`节点 Host Volumes · ${report?.node_name || nodeName}`, `Node Host Volumes · ${report?.node_name || nodeName}`)}
        subtitle={report?.cluster_name || ''}
        width="xl"
        onClose={onClose}
      >
        <div className="space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
              <Database className="h-4 w-4 text-indigo-500" />
              <span>
                {tr(
                  '查看节点已生效的 Host Volume 占用情况并执行数据导入导出；新增或删除卷配置请前往「插件/配置」。',
                  'Inspect effective Host Volumes on this node and export/import volume data. Use Plugins/Config to add or remove volume definitions.',
                )}
              </span>
            </div>
            <Button size="sm" loading={loading} onClick={() => void load()}>
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{tr('刷新', 'Refresh')}</span>
            </Button>
          </div>

          <ErrorAlert message={err} onClose={() => setErr('')} />

          {report?.nomad_warning && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{report.nomad_warning}</span>
            </div>
          )}

          {report?.ssh_warning && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{report.ssh_warning}</span>
            </div>
          )}

          {loading && !report ? (
            <div className="flex items-center justify-center gap-2 py-12 text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{tr('正在采集 Host Volumes 目录大小与运行实例占用…', 'Inspecting Host Volumes disk usage and running allocations...')}</span>
            </div>
          ) : !report || report.volumes.length === 0 ? (
            <EmptyState
              title={tr('当前节点未配置 Host Volume', 'No Host Volumes Configured')}
              description={tr('可在集群默认配置或该节点的「插件/配置 → 存储」中添加 Host Volume 后再执行导入导出。', 'Add a Host Volume in cluster defaults or node Plugins/Config → Storage first.')}
            />
          ) : (
            <div className="space-y-2.5">
              {report.volumes.map((vol) => {
                const inUseLabels = (vol.in_use_allocs || []).map(formatAllocLabel);
                const canExport = vol.dir_exists && !vol.is_symlink;
                return (
                  <div
                    key={vol.name}
                    className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5 dark:border-slate-800 dark:bg-slate-950/60"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">{vol.name}</span>
                          <Badge tone={vol.inherited ? 'blue' : 'neutral'}>
                            {vol.inherited ? tr('集群默认', 'Inherited') : tr('节点自有', 'Node-own')}
                          </Badge>
                          <Badge tone={vol.read_only ? 'amber' : 'green'}>
                            {vol.read_only ? tr('Job 只读', 'Job Read-only') : tr('读写', 'Read-write')}
                          </Badge>
                          {!vol.dir_exists && (
                            <Badge tone="neutral">{vol.is_symlink ? tr('符号链接异常', 'Symlink') : tr('目录未创建', 'Dir Missing')}</Badge>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 break-all">{vol.path}</div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <span className="font-mono text-xs font-semibold tabular-nums text-slate-800 dark:text-slate-200">
                          {vol.size || '-'}
                        </span>
                        {isAdmin && (
                          <>
                            <Button
                              size="sm"
                              disabled={!canExport}
                              title={!canExport ? tr('宿主机目录不存在或为符号链接，无法导出', 'Directory missing or symlink') : undefined}
                              onClick={() => setExportTarget(vol)}
                            >
                              <Download className="h-3 w-3" />
                              <span>{tr('导出', 'Export')}</span>
                            </Button>
                            <Button
                              size="sm"
                              disabled={Boolean(vol.is_symlink)}
                              onClick={() => setImportTarget(vol)}
                            >
                              <Upload className="h-3 w-3" />
                              <span>{tr('导入', 'Import')}</span>
                            </Button>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="text-slate-500">{tr('运行实例占用：', 'Active Allocations:')}</span>
                      {inUseLabels.length === 0 ? (
                        <Badge tone="neutral">{tr('未占用', 'Idle')}</Badge>
                      ) : (
                        inUseLabels.map((lbl) => (
                          <Badge key={lbl} tone="amber">
                            <span className="font-mono">{lbl}</span>
                          </Badge>
                        ))
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Drawer>

      {exportTarget && (
        <VolumeExportModal
          open={Boolean(exportTarget)}
          title={tr(`导出 Host Volume：${exportTarget.name}`, `Export Host Volume: ${exportTarget.name}`)}
          targetLabel={targetLabel}
          volumeName={exportTarget.name}
          volumePath={exportTarget.path}
          sizeLabel={exportTarget.size}
          inUseItems={(exportTarget.in_use_allocs || []).map(formatAllocLabel)}
          ticketEndpoint={buildHostVolumeExportTicketPath(clusterId, nodeId, exportTarget.name)}
          downloadEndpoint={buildHostVolumeExportDownloadPath(clusterId, nodeId, exportTarget.name)}
          onClose={() => setExportTarget(null)}
        />
      )}

      {importTarget && (
        <VolumeImportModal
          open={Boolean(importTarget)}
          kind="nomad_host"
          title={tr(`导入 Host Volume：${importTarget.name}`, `Import Host Volume: ${importTarget.name}`)}
          nodeId={nodeId}
          targetLabel={targetLabel}
          initialVolumeName={importTarget.name}
          volumePath={importTarget.path}
          readOnlyForJobs={importTarget.read_only}
          dirExists={importTarget.dir_exists}
          nonEmpty={importTarget.non_empty}
          inUseItems={(importTarget.in_use_allocs || []).map(formatAllocLabel)}
          nomadUnreachableWarning={report && !report.nomad_reachable ? (report.nomad_warning || tr('无法连接 Nomad API 检查占用', 'Nomad API unreachable')) : ''}
          buildImportEndpoint={(name) =>
            `/api/v1/clusters/${encodeURIComponent(clusterId)}/nodes/${encodeURIComponent(nodeId)}/host-volumes/${encodeURIComponent(name)}/import`
          }
          onClose={() => setImportTarget(null)}
          onSubmitted={(taskId, volName) => {
            setWatchTaskId(taskId);
            openTask(taskId, tr(`导入 Host Volume: ${volName}`, `Import Host Volume: ${volName}`));
          }}
        />
      )}
    </>
  );
}
