import { Boxes, Check, ChevronRight, Container, Copy, HardDrive, Minus, Network, Plus, RefreshCw, Server, Shield, Trash2 } from 'lucide-react';
import { duplicateBlock, nodeAt, type NodePath } from '../../../lib/hclBuilder';
import { addGroupPort, addGroupVolume, addReadyTask, findChildBlock, getAttrExpr, inspectTaskImage, listChildBlocks, listGroupPorts, listUnhandledBlocks, parseLiteralBool, parseLiteralNumber, parseLiteralString, removeNodeAtPath, setAttrExpr, setBlockLabel, setGroupEphemeralDisk, setGroupRestart, updateGroupPort } from '../../../lib/hclVisualModel';
import { Badge, Button, Input, Select, Switch } from '../../../components/ui';
import { GROUP_HANDLED_BLOCKS } from './builderConstants';
import { SectionBox } from './SectionBox';
import type { ReactNode } from 'react';
import { type BuilderContext } from './builderContext';

/** Form for a task group. Called inline by the builder, not rendered as a component. */
export function renderGroupForm(b: BuilderContext, gPath: NodePath): ReactNode {
  const { document, schema, groupSection, setError, options, setCreateHostVol, builderId, commit, jobPath, groups, source, readOnly, tr, jumpToTreePath, selectInForm, renderFormSections, openServiceForm, renderServiceCards } = b;
  const grpNode = nodeAt(document, gPath)!;
  const grpName = grpNode.labels?.[0] || '';
  const countVal = parseLiteralNumber(getAttrExpr(document, gPath, 'count')) ?? 1;
  const netBlk = findChildBlock(document, gPath, 'network');
  const netMode = netBlk ? parseLiteralString(getAttrExpr(document, netBlk.path, 'mode')) || '' : '';
  const ports = listGroupPorts(document, gPath);
  const services = listChildBlocks(document, gPath, 'service');
  const diskBlk = findChildBlock(document, gPath, 'ephemeral_disk');
  const restartBlk = findChildBlock(document, gPath, 'restart');
  const volumes = listChildBlocks(document, gPath, 'volume');
  const tasks = listChildBlocks(document, gPath, 'task');
  const unhandled = listUnhandledBlocks(document, gPath, GROUP_HANDLED_BLOCKS);
  const knownHostVolumes = Object.keys(options.host_volumes || {});
  const knownHostNetworks = Object.keys(options.host_networks || {});

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          <span className="rounded-lg bg-sky-50 p-1.5 text-sky-600 dark:bg-sky-500/15 dark:text-sky-300">
            <Boxes className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1 text-[11px] text-slate-400">
              <button type="button" onClick={() => jobPath && selectInForm(jobPath)} className="hover:text-indigo-600">
                Job
              </button>
              <ChevronRight className="h-3 w-3" />
              <span>{tr('任务组', 'Group')}</span>
            </div>
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {grpName || tr('未命名任务组', 'Unnamed Group')}
            </div>
          </div>
        </div>
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                const res = addReadyTask(document, gPath);
                commit(res.document, res.path);
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('添加任务', 'Add Task')}</span>
            </Button>
            <Button
              size="sm"
              title={tr('复制当前任务组', 'Duplicate group')}
              onClick={() => {
                try {
                  const next = duplicateBlock(document, gPath, schema);
                  commit(next.document, next.path);
                } catch (ex: any) {
                  setError(ex.message);
                }
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              <span>{tr('复制', 'Duplicate')}</span>
            </Button>
            {groups.length > 1 && (
              <Button
                size="sm"
                variant="danger-outline"
                onClick={() => commit(removeNodeAtPath(document, gPath), jobPath || [])}
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{tr('删除', 'Delete')}</span>
              </Button>
            )}
          </div>
        )}
      </div>

      {renderFormSections('group')}

      <SectionBox hidden={groupSection !== 'base'} icon={<Server className="h-4 w-4" />} title={tr('任务组名称与副本数', 'Group Name & Count')}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 items-end">
          <Input
            label={tr('任务组名称 (group)', 'Group Name (group)')}
            disabled={readOnly}
            value={grpName}
            placeholder={tr('例：app', 'e.g. app')}
            onChange={(e) => commit(setBlockLabel(document, gPath, e.target.value))}
          />
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-slate-700 dark:text-slate-300">{tr('实例副本数 (count)', 'Instance Count (count)')}</div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center rounded-lg border border-[#dce3ee] bg-white dark:border-slate-700 dark:bg-slate-950">
                <button
                  type="button"
                  disabled={readOnly || countVal <= 0}
                  aria-label={tr('减少副本数', 'Decrease count')}
                  onClick={() => commit(setAttrExpr(document, gPath, 'count', String(Math.max(0, countVal - 1))))}
                  className="px-2.5 py-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800 rounded-l-lg"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <input
                  aria-label={tr('实例副本数', 'Instance count')}
                  type="number"
                  min={0}
                  disabled={readOnly}
                  value={countVal}
                  onChange={(e) => {
                    const n = Math.max(0, Math.round(Number(e.target.value) || 0));
                    commit(setAttrExpr(document, gPath, 'count', String(n)));
                  }}
                  className="w-16 border-x border-[#dce3ee] bg-transparent py-1.5 text-center font-mono text-xs font-semibold text-slate-900 focus:outline-none dark:border-slate-700 dark:text-slate-100"
                />
                <button
                  type="button"
                  disabled={readOnly}
                  aria-label={tr('增加副本数', 'Increase count')}
                  onClick={() => commit(setAttrExpr(document, gPath, 'count', String(countVal + 1)))}
                  className="px-2.5 py-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800 rounded-r-lg"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
              {[1, 2, 3].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={readOnly}
                  onClick={() => commit(setAttrExpr(document, gPath, 'count', String(preset)))}
                  className={`rounded-lg border px-2 py-1 text-[11px] font-mono ${
                    countVal === preset
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200'
                      : 'border-slate-200 text-slate-500 hover:border-slate-300 dark:border-slate-700 dark:text-slate-400'
                  }`}
                >
                  ×{preset}
                </button>
              ))}
            </div>
          </div>
        </div>
      </SectionBox>

      <SectionBox
        hidden={groupSection !== 'network'}
        icon={<Network className="h-4 w-4" />}
        title={tr(`网络与端口映射 (${ports.length})`, `Networking & Ports (${ports.length})`)}
        description={tr('在这里声明端口标签，随后在 Task 中一键勾选即可暴露给 Docker 容器', 'Declare port labels here, then select them in each Task to expose container ports')}
        actions={
          !readOnly && (
            <Button size="sm" onClick={() => commit(addGroupPort(document, gPath, { label: 'http', toPort: 80 }))}>
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('添加端口', 'Add Port')}</span>
            </Button>
          )
        }
      >
        {netBlk && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500">{tr('任务组网络模式', 'Task Group Network Mode')}</span>
            {[
              { id: '', label: tr('默认 host（省略 mode）', 'Default host (omit mode)') },
              { id: 'host', label: 'host' },
              { id: 'bridge', label: tr('bridge (需 CNI)', 'bridge (requires CNI)') },
            ].map((m) => (
              <button
                key={m.id || 'default'}
                type="button"
                disabled={readOnly}
                aria-pressed={netMode === m.id}
                onClick={() => commit(setAttrExpr(document, netBlk.path, 'mode', m.id ? JSON.stringify(m.id) : null))}
                className={`rounded-lg border px-2.5 py-1 text-[11px] ${
                  netMode === m.id
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-700 font-medium dark:bg-indigo-500/20 dark:text-indigo-200'
                    : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                }`}
              >
                {m.label}
              </button>
            ))}
            <p className="basis-full text-[11px] text-slate-500 dark:text-slate-400">{tr('在 Linux 上，组级模式为 host 时，Docker 容器默认使用 Docker 的 bridge 网络，可通过任务的 config.network_mode 指定。', 'On Linux, Docker tasks use the Docker bridge by default in group host mode. Set config.network_mode on the task to override it.')}</p>
          </div>
        )}

        {ports.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-200 py-4 text-center text-[11px] text-slate-400 dark:border-slate-800">
            {tr('尚未声明端口。若服务需要对外监听（如 HTTP 80、Postgres 5432），请点击右上角「添加端口」。', 'No ports declared yet. Click "Add Port" to expose listeners (e.g. HTTP 80, Postgres 5432).')}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="hidden sm:grid sm:grid-cols-[1.1fr_1fr_1fr_1fr_auto] gap-2 px-2 text-[11px] text-slate-500">
              <span>{tr('端口标签 (label)', 'Port Label (label)')}</span>
              <span>{tr('宿主机端口 (static，留空动态)', 'Host Port (static, blank = dynamic)')}</span>
              <span>{tr('容器内端口 (to)', 'Container Port (to)')}</span>
              <span>{tr('宿主机网络 (host_network，可选)', 'Host Network (optional)')}</span>
              <span className="w-8" />
            </div>
            {ports.map((p) => (
              <div
                key={p.path.join('.')}
                className="grid grid-cols-1 gap-2 sm:grid-cols-[1.1fr_1fr_1fr_1fr_auto] items-center rounded-lg border border-slate-200/80 bg-slate-50/50 p-2 dark:border-slate-800 dark:bg-slate-950/30"
              >
                <input
                  aria-label={tr('端口标签', 'Port label')}
                  disabled={readOnly}
                  value={p.label}
                  placeholder={tr('例：http / db', 'e.g. http / db')}
                  onChange={(e) => commit(updateGroupPort(document, p.path, { label: e.target.value }))}
                  className="rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                />
                <input
                  aria-label={tr('宿主机固定端口', 'Static host port')}
                  type="number"
                  min={1}
                  max={65535}
                  disabled={readOnly}
                  value={p.staticPort}
                  placeholder={tr('默认：动态分配', 'Default: Dynamic')}
                  onChange={(e) => commit(updateGroupPort(document, p.path, { staticPort: e.target.value }))}
                  className="rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                />
                <input
                  aria-label={tr('容器目标端口', 'Container port')}
                  type="number"
                  min={1}
                  max={65535}
                  disabled={readOnly}
                  value={p.toPort}
                  placeholder={tr('默认：同宿主机', 'Default: Same as host')}
                  onChange={(e) => commit(updateGroupPort(document, p.path, { toPort: e.target.value }))}
                  className="rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                />
                <input
                  aria-label={tr('宿主机网络', 'Host network')}
                  list={`${builderId}-host-networks`}
                  disabled={readOnly}
                  value={p.hostNetwork}
                  placeholder={tr('默认', 'Default')}
                  onChange={(e) => commit(updateGroupPort(document, p.path, { hostNetwork: e.target.value }))}
                  className="rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                />
                {!readOnly && (
                  <button
                    type="button"
                    aria-label={tr(`删除端口 ${p.label}`, `Delete port ${p.label}`)}
                    onClick={() => commit(removeNodeAtPath(document, p.path))}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
            {knownHostNetworks.length > 0 && (
              <datalist id={`${builderId}-host-networks`}>
                {knownHostNetworks.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            )}
          </div>
        )}
      </SectionBox>

      <SectionBox
        hidden={groupSection !== 'base'}
        icon={<Container className="h-4 w-4" />}
        title={tr(`组内任务 (${tasks.length})`, `Tasks (${tasks.length})`)}
        description={tr('点击任务卡片进入容器镜像、资源配额、环境变量与 Vault 密钥配置', 'Click a task card to configure image, resources, env vars, and Vault secrets')}
        actions={
          !readOnly && (
            <Button
              size="sm"
              onClick={() => {
                const res = addReadyTask(document, gPath);
                commit(res.document, res.path);
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('添加任务', 'Add Task')}</span>
            </Button>
          )
        }
      >
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {tasks.map((tk) => {
            const drv = parseLiteralString(getAttrExpr(document, tk.path, 'driver')) || 'docker';
            const cfgBlk = findChildBlock(document, tk.path, 'config');
            const img = cfgBlk ? inspectTaskImage(document, getAttrExpr(document, cfgBlk.path, 'image')).summary : '';
            const resBlk = findChildBlock(document, tk.path, 'resources');
            const cpu = resBlk ? parseLiteralNumber(getAttrExpr(document, resBlk.path, 'cpu')) : undefined;
            const mem = resBlk ? parseLiteralNumber(getAttrExpr(document, resBlk.path, 'memory')) : undefined;
            const hasVault = Boolean(findChildBlock(document, tk.path, 'vault'));
            return (
              <button
                key={tk.path.join('.')}
                type="button"
                onClick={() => selectInForm(tk.path)}
                className="flex flex-col gap-1.5 rounded-xl border border-slate-200 bg-slate-50/50 p-3 text-left transition hover:border-indigo-400 hover:bg-indigo-50/30 dark:border-slate-800 dark:bg-slate-950/40 dark:hover:border-indigo-500/50"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{tk.label || 'task'}</span>
                  <div className="flex items-center gap-1">
                    <Badge>{drv}</Badge>
                    {hasVault && <Badge tone="green">Vault</Badge>}
                    <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                  </div>
                </div>
                <div className="truncate font-mono text-[11px] text-slate-500">
                  {img || (drv === 'docker' ? tr('未指定镜像', 'No image specified') : tr('命令执行', 'Command exec'))}
                  {(cpu || mem) ? ` · ${cpu ?? '-'}MHz / ${mem ?? '-'}MiB` : ''}
                </div>
              </button>
            );
          })}
        </div>
      </SectionBox>

      <SectionBox
        hidden={groupSection !== 'storage'}
        icon={<HardDrive className="h-4 w-4" />}
        title={tr('临时存储盘与持久化卷', 'Ephemeral Disk & Volumes')}
        description={tr('临时盘随 Allocation 保留本地数据；宿主机/CSI 卷可用于跨调度持久化', 'Ephemeral disk stays per Allocation; host/CSI volumes persist across allocations')}
        actions={
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-slate-500">{tr('临时盘', 'Ephemeral')}</span>
            <Switch
              label={tr('启用临时存储盘', 'Enable ephemeral disk')}
              disabled={readOnly}
              checked={Boolean(diskBlk)}
              onChange={(checked) => commit(setGroupEphemeralDisk(document, gPath, checked))}
            />
          </div>
        }
      >
        {diskBlk && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 items-center rounded-lg border border-slate-200/80 bg-slate-50/50 p-3 dark:border-slate-800 dark:bg-slate-950/30">
            <Input
              label={tr('临时盘大小 (MiB)', 'Disk Size (MiB)')}
              type="number"
              min={64}
              disabled={readOnly}
              value={String(parseLiteralNumber(getAttrExpr(document, diskBlk.path, 'size')) ?? 300)}
              onChange={(e) => commit(setGroupEphemeralDisk(document, gPath, true, { size: Number(e.target.value) || 300 }))}
            />
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-4">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={parseLiteralBool(getAttrExpr(document, diskBlk.path, 'sticky')) ?? false}
                onChange={(e) => commit(setGroupEphemeralDisk(document, gPath, true, { sticky: e.target.checked }))}
              />
              <span>{tr('尽量保留在原节点 (sticky)', 'Prefer same node (sticky)')}</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-4">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={parseLiteralBool(getAttrExpr(document, diskBlk.path, 'migrate')) ?? false}
                onChange={(e) => commit(setGroupEphemeralDisk(document, gPath, true, { migrate: e.target.checked }))}
              />
              <span>{tr('允许跨节点迁移数据 (migrate)', 'Allow cross-node migrate (migrate)')}</span>
            </label>
          </div>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">{tr(`声明持久化卷 (volume · ${volumes.length})`, `Persistent Volumes (volume · ${volumes.length})`)}</span>
            {!readOnly && (
              <Button size="sm" onClick={() => commit(addGroupVolume(document, gPath, { source: knownHostVolumes[0] || 'data' }))}>
                <Plus className="h-3.5 w-3.5" />
                <span>{tr('声明卷', 'Add Volume')}</span>
              </Button>
            )}
          </div>
          {volumes.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 px-3 py-3 text-[11px] text-slate-400 dark:border-slate-800">
              {tr('暂未声明 volume 块。若需挂载宿主机目录（host）或外部存储（csi），点击右上角「声明卷」后即可在 Task 的 ', 'No volumes declared. Click "Add Volume" for host paths or CSI storage, then mount via ')}<code className="font-mono">volume_mount</code>{tr(' 中引用；如需挂载 Docker 命名卷，请前往对应 Docker Task 的「存储」页签配置 ', ' in a Task. For Docker named volumes, configure ')}<code className="font-mono">mount</code>{tr('。', ' in the Docker Task’s Storage tab.')}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="hidden sm:grid sm:grid-cols-[1fr_95px_1.2fr_auto_auto] gap-2 px-2 text-[11px] text-slate-500">
                <span>{tr('卷本地名 (label)', 'Local Name (label)')}</span>
                <span>{tr('类型', 'Type')}</span>
                <span>{tr('来源 (source)', 'Source')}</span>
                <span>{tr('权限', 'Access')}</span>
                <span className="w-7" />
              </div>
              {volumes.map((v) => {
                const vType = parseLiteralString(getAttrExpr(document, v.path, 'type')) || 'host';
                const vSource = parseLiteralString(getAttrExpr(document, v.path, 'source')) || '';
                const vRo = parseLiteralBool(getAttrExpr(document, v.path, 'read_only')) ?? false;
                const vAttach = parseLiteralString(getAttrExpr(document, v.path, 'attachment_mode')) || 'file-system';
                const vAccess = parseLiteralString(getAttrExpr(document, v.path, 'access_mode')) || 'single-node-writer';
                const trimmedSource = vSource.trim();
                const hostVolNodes = vType === 'host' && trimmedSource ? options.host_volumes?.[trimmedSource] || [] : [];
                const validHostVolName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(trimmedSource);
                return (
                  <div key={v.path.join('.')} className="space-y-2 rounded-lg border border-slate-200/80 bg-slate-50/50 p-2 dark:border-slate-800 dark:bg-slate-950/30">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_95px_1.2fr_auto_auto] items-center">
                      <input
                        aria-label={tr('卷本地名称', 'Volume local name')}
                        disabled={readOnly}
                        value={v.label}
                        placeholder={tr('例：data', 'e.g. data')}
                        onChange={(e) => commit(setBlockLabel(document, v.path, e.target.value))}
                        className="min-w-0 rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                      />
                      <Select
                        aria-label={tr('卷类型', 'Volume type')}
                        size="sm"
                        disabled={readOnly}
                        value={vType}
                        onChange={(e) => {
                          const nextType = e.target.value;
                          let nextDoc = setAttrExpr(document, v.path, 'type', JSON.stringify(nextType));
                          if (nextType === 'csi') {
                            if (!getAttrExpr(nextDoc, v.path, 'attachment_mode')) {
                              nextDoc = setAttrExpr(nextDoc, v.path, 'attachment_mode', '"file-system"');
                            }
                            if (!getAttrExpr(nextDoc, v.path, 'access_mode')) {
                              nextDoc = setAttrExpr(nextDoc, v.path, 'access_mode', '"single-node-writer"');
                            }
                          } else {
                            nextDoc = setAttrExpr(nextDoc, v.path, 'attachment_mode', null);
                            nextDoc = setAttrExpr(nextDoc, v.path, 'access_mode', null);
                          }
                          commit(nextDoc);
                        }}
                      >
                        <option value="host">host</option>
                        <option value="csi">csi</option>
                      </Select>
                      <input
                        aria-label={tr('卷来源名称', 'Volume source')}
                        list={`${builderId}-host-volumes`}
                        disabled={readOnly}
                        value={vSource}
                        placeholder={vType === 'csi' ? tr('CSI 卷 ID', 'CSI volume ID') : tr('宿主机 host_volume 名', 'Host host_volume name')}
                        onChange={(e) => commit(setAttrExpr(document, v.path, 'source', JSON.stringify(e.target.value)))}
                        className="min-w-0 rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                      />
                      <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 px-1 whitespace-nowrap">
                        <input
                          type="checkbox"
                          disabled={readOnly}
                          checked={vRo}
                          onChange={(e) => commit(setAttrExpr(document, v.path, 'read_only', e.target.checked ? 'true' : 'false'))}
                        />
                        {tr('只读', 'Read-only')}
                      </label>
                      {!readOnly && (
                        <button
                          type="button"
                          aria-label={tr(`删除卷 ${v.label}`, `Delete volume ${v.label}`)}
                          onClick={() => commit(removeNodeAtPath(document, v.path))}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    {vType === 'host' && trimmedSource && (
                      hostVolNodes.length > 0 ? (
                        <div className="flex items-center gap-1.5 px-1 text-[11px] text-emerald-700 dark:text-emerald-300">
                          <Check className="h-3 w-3 shrink-0" />
                          <span>{tr(`已在节点 ${hostVolNodes.join('、')} 就绪`, `Ready on nodes: ${hostVolNodes.join(', ')}`)}</span>
                        </div>
                      ) : validHostVolName ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200/80 bg-amber-50/70 px-2.5 py-1.5 text-[11px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                          <span>
                            {tr('当前集群暂无 Host Volume ', 'Host Volume not found in cluster: ')}<code className="font-mono font-semibold">{trimmedSource}</code>
                          </span>
                          {!readOnly && (
                            <Button
                              size="sm"
                              type="button"
                              onClick={() => setCreateHostVol({ name: trimmedSource, readOnly: vRo })}
                            >
                              <Plus className="h-3 w-3" />
                              <span>{tr('在节点创建', 'Create on Node')}</span>
                            </Button>
                          )}
                        </div>
                      ) : (
                        <div className="px-1 text-[11px] text-amber-700 dark:text-amber-300">
                          {tr('Host Volume 名称需以字母或数字开头，仅支持字母、数字、下划线和连字符', 'Host Volume name must start with alphanumeric and contain only letters, digits, _ or -')}
                        </div>
                      )
                    )}
                    {vType === 'csi' && (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 border-t border-slate-200/70 pt-2 dark:border-slate-800">
                        <Select
                          label={tr('CSI 挂载模式 (attachment_mode)', 'CSI Attachment Mode')}
                          size="sm"
                          disabled={readOnly}
                          value={vAttach}
                          onChange={(e) => commit(setAttrExpr(document, v.path, 'attachment_mode', JSON.stringify(e.target.value)))}
                        >
                          <option value="file-system">{tr('file-system（文件系统）', 'file-system')}</option>
                          <option value="block-device">{tr('block-device（裸块设备）', 'block-device')}</option>
                        </Select>
                        <Select
                          label={tr('CSI 访问模式 (access_mode)', 'CSI Access Mode')}
                          size="sm"
                          disabled={readOnly}
                          value={vAccess}
                          onChange={(e) => commit(setAttrExpr(document, v.path, 'access_mode', JSON.stringify(e.target.value)))}
                        >
                          <option value="single-node-writer">single-node-writer</option>
                          <option value="single-node-reader-only">single-node-reader-only</option>
                          <option value="multi-node-reader-only">multi-node-reader-only</option>
                          <option value="multi-node-single-writer">multi-node-single-writer</option>
                          <option value="multi-node-multi-writer">multi-node-multi-writer</option>
                        </Select>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {knownHostVolumes.length > 0 && (
            <datalist id={`${builderId}-host-volumes`}>
              {knownHostVolumes.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          )}
        </div>
      </SectionBox>

      <SectionBox
        hidden={groupSection !== 'network'}
        icon={<Shield className="h-4 w-4" />}
        title={tr(`服务发现与健康检查 (service · ${services.length})`, `Service Discovery & Health Checks (service · ${services.length})`)}
        description={tr('推荐在任务组级注册服务（Nomad 原生服务发现或 Consul），支持标签与 HTTP / TCP 探活', 'Register group-level services (Nomad or Consul) with tags and HTTP/TCP checks')}
        actions={
          !readOnly && (
            <Button
              size="sm"
              onClick={() => openServiceForm(gPath, gPath, grpName || 'my-service')}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('注册服务', 'Register Service')}</span>
            </Button>
          )
        }
      >
        {renderServiceCards(services, ports, tr('未注册服务。如需服务发现或自动健康探测，点击「注册服务」。', 'No services registered. Click "Register Service" to enable discovery and health checks.'))}
      </SectionBox>

      <SectionBox
        hidden={groupSection !== 'advanced'}
        icon={<RefreshCw className="h-4 w-4" />}
        title={tr('故障重启策略 (restart)', 'Restart Policy (restart)')}
        description={tr('任务意外退出时在同一节点上的自动重启策略', 'Automatic task restart policy on the same node after unexpected exit')}
        actions={
          <Switch
            label={tr('自定义故障重启策略', 'Custom restart policy')}
            disabled={readOnly}
            checked={Boolean(restartBlk)}
            onChange={(checked) => commit(setGroupRestart(document, gPath, checked))}
          />
        }
      >
        {restartBlk && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Input
              label={tr('重试次数 (attempts)', 'Attempts')}
              type="number"
              min={0}
              disabled={readOnly}
              value={String(parseLiteralNumber(getAttrExpr(document, restartBlk.path, 'attempts')) ?? 3)}
              onChange={(e) => commit(setGroupRestart(document, gPath, true, { attempts: Number(e.target.value) || 0 }))}
            />
            <Input
              label={tr('统计窗口 (interval)', 'Interval')}
              disabled={readOnly}
              value={parseLiteralString(getAttrExpr(document, restartBlk.path, 'interval')) || '10m'}
              onChange={(e) => commit(setGroupRestart(document, gPath, true, { interval: e.target.value }))}
            />
            <Input
              label={tr('重试延迟 (delay)', 'Delay')}
              disabled={readOnly}
              value={parseLiteralString(getAttrExpr(document, restartBlk.path, 'delay')) || '15s'}
              onChange={(e) => commit(setGroupRestart(document, gPath, true, { delay: e.target.value }))}
            />
            <Select
              label={tr('超限行为 (mode)', 'Mode')}
              size="sm"
              disabled={readOnly}
              value={parseLiteralString(getAttrExpr(document, restartBlk.path, 'mode')) || 'delay'}
              onChange={(e) => commit(setGroupRestart(document, gPath, true, { mode: e.target.value }))}
            >
              <option
                value="delay"
                title={tr(
                  '在 interval 统计窗口内用完 attempts 次重启机会后，等待该窗口结束，再开始新一轮重启。等待的是统计窗口剩余时间，不是上方 delay 设置的单次重启间隔。',
                  'After all restart attempts are exhausted within interval, wait until that window ends and start a new round. This wait is the remaining interval, not the delay between individual restarts.',
                )}
              >
                {tr('delay（延迟重试）', 'delay (retry after delay)')}
              </option>
              <option
                value="fail"
                title={tr(
                  '在 interval 统计窗口内用完 attempts 次重启机会后，将任务标记为失败，停止当前 Allocation 内的本地重启。是否创建新的 Allocation 重新运行，由 reschedule 策略决定；不等于永久停止整个 Job。',
                  'After all restart attempts are exhausted within interval, mark the task failed and stop local restarts in the current allocation. The reschedule policy determines whether a replacement allocation runs; this does not permanently stop the whole job.',
                )}
              >
                {tr('fail（停止重试）', 'fail (stop retrying)')}
              </option>
            </Select>
          </div>
        )}
      </SectionBox>

      {groupSection === 'advanced' && unhandled.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-300">
          <span>{tr('已无损保留其他任务组块：', 'Preserved extra group blocks:')}</span>
          {unhandled.map((blk) => (
            <button
              key={blk.path.join('.')}
              type="button"
              onClick={() => jumpToTreePath(blk.path)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-indigo-600 hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:text-indigo-300"
            >
              <span>{blk.name}{blk.label ? ` "${blk.label}"` : ''}</span>
              <ChevronRight className="h-3 w-3" />
            </button>
          ))}
        </div>
      )}
    </div>
  );

}
