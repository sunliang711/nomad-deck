import { Copy, RefreshCw, Terminal } from 'lucide-react';
import { restartAllocation, stopAllocation } from '../../api/nomad.ts';
import { copyText } from '../../lib/clipboard';
import { Button, SectionTabs, Select, StatusBadge } from '../../components/UI';
import { Drawer } from '../../components/Drawer';
import { extractAllocPorts } from '../../lib/allocResourceChart';
import type { JobRuntimeState } from './useJobRuntime';
import { AllocEventsTab } from './AllocEventsTab';
import { AllocFilesTab } from './AllocFilesTab';
import { AllocLogsTab } from './AllocLogsTab';

/** Drawer that inspects one allocation: logs, events and files. */
export function AllocationDrawer({ r }: { r: JobRuntimeState }) {
  const { selectedJob, setErr, selectedAlloc, logTask, allocTab, setTerminal, toast, askConfirm, updateRuntimeRoute, loadJobRuntime, inspectAlloc, closeInspection, isAdmin, tr, clusterId } = r;
  return (
    <Drawer
      title={
        <>
          <span className="font-mono">Allocation {selectedAlloc.ID.slice(0, 8)}</span>
          <StatusBadge value={selectedAlloc.ClientStatus} />
        </>
      }
      subtitle={`Job ${selectedJob.id} · ${selectedAlloc.TaskGroup || ''} · ${tr('节点', 'Node')} ${selectedAlloc.NodeName || '-'} · ID: ${selectedAlloc.ID}`}
      width="2xl"
      onClose={closeInspection}
      headerExtra={
        <Button size="sm" onClick={() => void inspectAlloc(selectedAlloc, allocTab)}>
          <RefreshCw className="h-3.5 w-3.5" />
          <span>{tr('刷新', 'Refresh')}</span>
        </Button>
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 w-full">
          <div className="flex flex-wrap items-center gap-1.5">
            {isAdmin && logTask && (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={selectedAlloc.TaskStates?.[logTask]?.State !== 'running'}
                  onClick={() => setTerminal({ allocId: selectedAlloc.ID, task: logTask })}
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>{tr('打开交互式终端', 'Open Shell (Exec)')}</span>
                </Button>
                <Button
                  size="sm"
                  disabled={selectedAlloc.TaskStates?.[logTask]?.State !== 'running'}
                  onClick={() =>
                    void askConfirm(tr(`确定要重启 Allocation ${selectedAlloc.ID.slice(0, 8)} 中的任务 ${logTask} 吗？`, `Restart task ${logTask} in Allocation ${selectedAlloc.ID.slice(0, 8)}?`), {
                      title: tr('重启 Task', 'Restart Task'),
                      confirmText: tr('确认重启', 'Restart'),
                    })
                      .then((ok) =>
                        ok
                          ? restartAllocation(clusterId, selectedAlloc.ID, logTask).then(() => {
                              toast.success(tr('已请求重启 Task', 'Task restart requested'));
                              return loadJobRuntime(true);
                            })
                          : undefined,
                      )
                      .catch((ex) => setErr(ex.message))
                  }
                >
                  {tr('重启 Task', 'Restart Task')}
                </Button>
                <Button
                  size="sm"
                  variant="danger-outline"
                  disabled={['complete', 'failed', 'lost'].includes(selectedAlloc.ClientStatus)}
                  onClick={() =>
                    void askConfirm(tr(`确定要停止 Allocation ${selectedAlloc.ID.slice(0, 8)} 吗？调度器可能会重新拉起新副本。`, `Stop Allocation ${selectedAlloc.ID.slice(0, 8)}? The scheduler may place a replacement.`), {
                      title: tr('停止 Allocation', 'Stop Allocation'),
                      confirmText: tr('确认停止', 'Stop'),
                      danger: true,
                    })
                      .then((ok) =>
                        ok
                          ? stopAllocation(clusterId, selectedAlloc.ID).then(() => {
                              toast.success(tr('已请求停止 Alloc', 'Allocation stop requested'));
                              return loadJobRuntime(true);
                            })
                          : undefined,
                      )
                      .catch((ex) => setErr(ex.message))
                  }
                >
                  {tr('停止 Alloc', 'Stop Alloc')}
                </Button>
              </>
            )}
          </div>
          <Button size="sm" variant="secondary" onClick={closeInspection}>
            {tr('关闭', 'Close')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionTabs
            variant="underline"
            tabs={[
              { id: 'logs', label: tr('实时日志', 'Live Logs') },
              { id: 'events', label: tr('端口、资源与事件', 'Ports, Resources & Events') },
              { id: 'files', label: tr('文件浏览', 'Files') },
            ]}
            active={allocTab}
            onChange={(t) => updateRuntimeRoute({ alloc_tab: t })}
          />
          {Object.keys(selectedAlloc.TaskStates || {}).length > 0 && (
            <div className="flex items-center gap-1.5 text-slate-500">
              <span className="shrink-0">Task:</span>
              <div className="w-36">
                <Select
                  aria-label={tr('选择 Task', 'Select Task')}
                  size="sm"
                  value={logTask}
                  onChange={(e) => updateRuntimeRoute({ task: e.target.value })}
                >
                  {Object.keys(selectedAlloc.TaskStates || {}).map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          )}
        </div>

        {(() => {
          const selectedPorts = extractAllocPorts(selectedAlloc);
          if (selectedPorts.length === 0 || allocTab === 'events') return null;
          return (
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/40">
              <span className="font-medium text-slate-500 dark:text-slate-400">Ports:</span>
              {selectedPorts.map((p) => (
                <button
                  key={`${p.label}:${p.hostAddress}`}
                  type="button"
                  title={tr(`点击复制 ${p.hostAddress}`, `Click to copy ${p.hostAddress}`)}
                  onClick={() =>
                    void copyText(p.hostAddress)
                      .then(() => toast.success(tr(`已复制 ${p.hostAddress}`, `Copied ${p.hostAddress}`)))
                      .catch((ex) => toast.error(ex?.message || tr('复制失败', 'Copy failed')))
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700 hover:border-indigo-300 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-indigo-500/40 dark:hover:text-indigo-300"
                >
                  <span className="font-semibold">{p.label}</span>
                  <span className="text-slate-400">·</span>
                  <span>{p.hostAddress}</span>
                  {p.mappedPort && <span className="text-slate-400">→ {p.mappedPort}</span>}
                </button>
              ))}
            </div>
          );
        })()}

        <AllocLogsTab r={r} />

        <AllocEventsTab r={r} />

        <AllocFilesTab r={r} />
      </div>
    </Drawer>
  );
}
