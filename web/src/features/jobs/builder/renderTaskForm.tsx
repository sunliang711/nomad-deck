import { Link } from 'react-router-dom';
import { Check, ChevronDown, ChevronRight, Code2, Container, Copy, Cpu, Database, FileCode2, HardDrive, KeyRound, Network, Plus, Shield, SlidersHorizontal, SquareTerminal, Trash2 } from 'lucide-react';
import { applyVaultToTask, duplicateBlock, nodeAt, type NodePath } from '../../../lib/hclBuilder';
import { addTaskEnvRow, findChildBlock, getAttrExpr, getAttrNode, listChildBlocks, listGroupPorts, listTaskEnvRows, listUnhandledBlocks, parseLiteralBool, parseLiteralNumber, parseLiteralString, parseLiteralStringList, removeNodeAtPath, setAttrExpr, setBlockLabel, setTaskConfigAttr, setTaskDockerLogging, setTaskDriver, setTaskResources, setTaskVault, toggleTaskDockerPort, updateTaskEnvRow } from '../../../lib/hclVisualModel';
import { buildTemplateData, parseKVPath } from '../../../lib/vaultHelpers';
import { Badge, Button, Input, Select, Switch } from '../../../components/ui';
import { TaskTemplatesEditor } from './TaskTemplatesEditor';
import { TemplateDiagnostics } from './TemplateDiagnostics';
import { templateMountRemovalImpact } from '../../../lib/templateDiagnostics';
import { RESOURCE_PRESETS, TASK_HANDLED_BLOCKS } from './builderConstants';
import { ValueEditor, StringListEditor } from './ValueEditors';
import { DockerNetworkModeField, DockerImageField } from './DockerFields';
import { DockerMountsSection } from './DockerMountsSection';
import { SectionBox } from './SectionBox';
import type { ReactNode } from 'react';
import { type BuilderContext } from './builderContext';

/** Form for a task. Called inline by the builder, not rendered as a component. */
export function renderTaskForm(b: BuilderContext, tPath: NodePath, gPath: NodePath): ReactNode {
  const { document, schema, taskSection, setQuickAdd, error, setError, filter, adding, showDockerAdv, setShowDockerAdv, showVaultWizardInline, setShowVaultWizardInline, options, vaultRoles, vaultIntegrations, vaultHelper, setVaultHelper, toast, askConfirm, vaultRoleInputRef, commit, jobPath, variables, readOnly, locale, isEn, tr, jumpToTreePath, selectInForm, renderFormSections, openServiceForm, renderServiceCards } = b;
  const taskNode = nodeAt(document, tPath)!;
  const taskName = taskNode.labels?.[0] || '';
  const parentGroup = nodeAt(document, gPath);
  const parentGroupName = parentGroup?.labels?.[0] || 'group';
  const siblingTasks = listChildBlocks(document, gPath, 'task');

  const driver = parseLiteralString(getAttrExpr(document, tPath, 'driver')) || 'docker';
  const availableDrivers = Array.from(new Set(['docker', 'exec', 'raw_exec', ...options.drivers, driver]));
  const healthyDrivers = new Set(options.drivers);

  const cfgBlk = findChildBlock(document, tPath, 'config');
  const cfgBody = cfgBlk?.node.body;
  const dockerImageExpression = getAttrNode(cfgBody, 'image')?.expression;
  const rawDockerConfig = !cfgBlk && getAttrNode(taskNode.body, 'config');
  const dockerNetworkModeExpression = getAttrNode(cfgBody, 'network_mode')?.expression;
  const dockerNetworkMode = parseLiteralString(dockerNetworkModeExpression);
  const editableDockerNetworkMode = !rawDockerConfig && (dockerNetworkModeExpression === undefined
    || (dockerNetworkMode !== undefined && !/\$\{|%\{/.test(dockerNetworkMode)));
  const groupNetwork = findChildBlock(document, gPath, 'network');
  const groupUsesBridge = Boolean(groupNetwork && parseLiteralString(getAttrExpr(document, groupNetwork.path, 'mode')) === 'bridge');
  const dockerPortExpression = getAttrNode(cfgBody, 'ports')?.expression;
  const dockerPortList = parseLiteralStringList(dockerPortExpression);
  const dockerPorts = dockerPortList || [];
  const editableDockerPorts = dockerPortExpression === undefined || dockerPortList !== undefined;
  const dockerVolumeExpression = getAttrNode(cfgBody, 'volumes')?.expression;
  const dockerVolumeList = parseLiteralStringList(dockerVolumeExpression);
  const dockerVolumes = dockerVolumeList || [];
  const editableDockerVolumes = dockerVolumeExpression === undefined || dockerVolumeList !== undefined;
  const dockerEntrypoint = parseLiteralStringList(getAttrNode(cfgBody, 'entrypoint')?.expression) || [];
  const dockerCommand = parseLiteralString(getAttrNode(cfgBody, 'command')?.expression) || '';
  const dockerArgs = parseLiteralStringList(getAttrNode(cfgBody, 'args')?.expression) || [];
  const dockerForcePull = parseLiteralBool(getAttrNode(cfgBody, 'force_pull')?.expression) ?? false;
  const dockerPrivileged = parseLiteralBool(getAttrNode(cfgBody, 'privileged')?.expression) ?? false;
  const dockerLogging = cfgBlk && findChildBlock(document, cfgBlk.path, 'logging');
  const rawDockerLogging = getAttrNode(cfgBody, 'logging');
  const loggingBody = dockerLogging?.node.body;
  const loggingType = getAttrNode(loggingBody, 'type') || getAttrNode(loggingBody, 'driver');
  const loggingConfig = dockerLogging && findChildBlock(document, dockerLogging.path, 'config');
  const rawLoggingConfig = getAttrNode(loggingBody, 'config');

  const groupPorts = listGroupPorts(document, gPath);
  const groupVolumes = listChildBlocks(document, gPath, 'volume');

  const resBlk = findChildBlock(document, tPath, 'resources');
  const cpu = parseLiteralNumber(resBlk ? getAttrExpr(document, resBlk.path, 'cpu') : undefined);
  const mem = parseLiteralNumber(resBlk ? getAttrExpr(document, resBlk.path, 'memory') : undefined);
  const memMax = parseLiteralNumber(resBlk ? getAttrExpr(document, resBlk.path, 'memory_max') : undefined);

  const envState = listTaskEnvRows(document, tPath);
  const vaultBlk = findChildBlock(document, tPath, 'vault');
  const vaultRoleVal = vaultBlk ? parseLiteralString(getAttrExpr(document, vaultBlk.path, 'role')) || '' : '';
  const vaultEnvVal = vaultBlk ? parseLiteralBool(getAttrExpr(document, vaultBlk.path, 'env')) ?? false : false;
  const templates = listChildBlocks(document, tPath, 'template');
  const volumeMounts = listChildBlocks(document, tPath, 'volume_mount');
  const taskServices = listChildBlocks(document, tPath, 'service');
  const unhandled = listUnhandledBlocks(document, tPath, TASK_HANDLED_BLOCKS);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          <span className="rounded-lg bg-emerald-50 p-1.5 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300">
            {driver === 'exec' || driver === 'raw_exec' ? (
              <SquareTerminal className="h-4 w-4" />
            ) : (
              <Container className="h-4 w-4" />
            )}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1 text-[11px] text-slate-400">
              <button type="button" onClick={() => jobPath && selectInForm(jobPath)} className="hover:text-indigo-600">
                Job
              </button>
              <ChevronRight className="h-3 w-3" />
              <button type="button" onClick={() => selectInForm(gPath)} className="hover:text-indigo-600">
                {parentGroupName}
              </button>
              <ChevronRight className="h-3 w-3" />
              <span>{tr('任务', 'Task')}</span>
            </div>
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {taskName || tr('未命名任务', 'Unnamed Task')}
            </div>
          </div>
        </div>
        {!readOnly && (
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              title={tr('复制当前任务', 'Duplicate task')}
              onClick={() => {
                try {
                  const next = duplicateBlock(document, tPath, schema);
                  commit(next.document, next.path);
                } catch (ex: any) {
                  setError(ex.message);
                }
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              <span>{tr('复制', 'Duplicate')}</span>
            </Button>
            {siblingTasks.length > 1 && (
              <Button
                size="sm"
                variant="danger-outline"
                onClick={() => commit(removeNodeAtPath(document, tPath), gPath)}
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{tr('删除', 'Delete')}</span>
              </Button>
            )}
          </div>
        )}
      </div>

      {renderFormSections('task')}

      {(taskSection === 'storage' || taskSection === 'secrets') && <TemplateDiagnostics document={document} taskPath={tPath} />}

      {/* 1. Identity & Driver */}
      <SectionBox hidden={taskSection !== 'base'} icon={<Container className="h-4 w-4" />} title={tr('任务标识与运行环境', 'Task Identity & Driver')}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label={tr('任务名称 (task)', 'Task Name (task)')}
            disabled={readOnly}
            value={taskName}
            placeholder={tr('例：server', 'e.g. server')}
            onChange={(e) => commit(setBlockLabel(document, tPath, e.target.value))}
          />
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-slate-700 dark:text-slate-300">{tr('运行驱动 (driver)', 'Task Driver (driver)')}</div>
            <div className="flex flex-wrap gap-1.5">
              {availableDrivers.map((d) => {
                const active = driver === d;
                const ready = healthyDrivers.has(d);
                return (
                  <button
                    key={d}
                    type="button"
                    disabled={readOnly}
                    title={ready ? tr('当前集群已检测到此驱动就绪', 'Driver is healthy on this cluster') : undefined}
                    onClick={() => commit(setTaskDriver(document, tPath, d))}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-xs transition ${
                      active
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
                    }`}
                  >
                    {ready && (
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-emerald-300' : 'bg-emerald-500'}`}
                        aria-hidden="true"
                      />
                    )}
                    <span>{d}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Driver-specific configuration */}
        {driver === 'docker' ? (
          <div className="space-y-3 border-t border-slate-100 pt-3 dark:border-slate-800">
            <DockerImageField
              key={tPath.join('.')}
              doc={document}
              expression={dockerImageExpression}
              readOnly={readOnly}
              onChange={(nextExpr) => commit(setTaskConfigAttr(document, tPath, 'image', nextExpr))}
              onOpenVariable={(varPath) => selectInForm(varPath)}
            />
          </div>
        ) : driver === 'exec' || driver === 'raw_exec' ? (
          <div className="space-y-3 border-t border-slate-100 pt-3 dark:border-slate-800">
            <Input
              label={tr('可执行程序路径 (command)', 'Executable Path (command)')}
              disabled={readOnly}
              value={dockerCommand}
              placeholder={tr('例：/bin/sh', 'e.g. /bin/sh')}
              onChange={(e) =>
                commit(setTaskConfigAttr(document, tPath, 'command', JSON.stringify(e.target.value)))
              }
            />
            <StringListEditor
              label={tr('命令行参数 (args)', 'Command Arguments (args)')}
              placeholder={tr('例：-c', 'e.g. -c')}
              items={dockerArgs}
              disabled={readOnly}
              onChange={(next) =>
                commit(setTaskConfigAttr(document, tPath, 'args', next.length ? JSON.stringify(next) : null))
              }
            />
          </div>
        ) : (
          <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-300">
            <span>{tr('当前使用自定义驱动 ', 'Using custom driver ')}<code className="font-mono font-semibold">{driver}</code>{tr('，可在高级结构树中编辑驱动专有字段。', '; edit driver-specific fields in the AST Tree view.')}</span>
            <Button size="sm" onClick={() => cfgBlk ? jumpToTreePath(cfgBlk.path) : jumpToTreePath(tPath)}>
              {tr('编辑 config', 'Edit config')}
            </Button>
          </div>
        )}
      </SectionBox>

      {/* Task Resources */}
      <SectionBox
        hidden={taskSection !== 'base'}
        icon={<Cpu className="h-4 w-4" />}
        title={tr('计算资源配额 (resources)', 'Compute Resources (resources)')}
        description={tr('Nomad 会依据配额自动寻找剩余算力足够的 Client 节点', 'Nomad schedules tasks onto Client nodes matching these resource limits')}
      >
        {!readOnly && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {RESOURCE_PRESETS.map((p) => {
              const active = cpu === p.cpu && mem === p.memory;
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => commit(setTaskResources(document, tPath, { cpu: p.cpu, memory: p.memory }))}
                  className={`rounded-xl border px-3 py-2 text-left transition ${
                    active
                      ? 'border-indigo-500 bg-indigo-50/70 ring-1 ring-indigo-500/20 dark:border-indigo-400 dark:bg-indigo-500/15'
                      : 'border-slate-200 bg-slate-50/50 hover:border-indigo-300 dark:border-slate-800 dark:bg-slate-950/30'
                  }`}
                >
                  <div className="font-semibold text-slate-900 dark:text-slate-100">{isEn ? p.labelEn : p.label}</div>
                  <div className="mt-0.5 font-mono text-[10px] text-slate-500 dark:text-slate-400">{p.hint}</div>
                </button>
              );
            })}
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 items-end">
          <Input
            label={tr('CPU 配额 (MHz)', 'CPU (MHz)')}
            type="number"
            min={20}
            step={50}
            disabled={readOnly}
            value={cpu !== undefined ? String(cpu) : ''}
            placeholder={tr('例：100', 'e.g. 100')}
            onChange={(e) => commit(setTaskResources(document, tPath, { cpu: e.target.value ? Number(e.target.value) : null }))}
          />
          <Input
            label={tr('内存配额 (MiB)', 'Memory (MiB)')}
            type="number"
            min={16}
            step={32}
            disabled={readOnly}
            value={mem !== undefined ? String(mem) : ''}
            placeholder={tr('例：128', 'e.g. 128')}
            onChange={(e) => commit(setTaskResources(document, tPath, { memory: e.target.value ? Number(e.target.value) : null }))}
          />
          <Input
            label={tr('突发内存上限 (MiB)', 'Max Memory (MiB)')}
            type="number"
            min={16}
            step={64}
            disabled={readOnly}
            value={memMax !== undefined ? String(memMax) : ''}
            placeholder={tr('可选', 'Optional')}
            onChange={(e) =>
              commit(setTaskResources(document, tPath, { memoryMax: e.target.value ? Number(e.target.value) : null }))
            }
          />
        </div>
      </SectionBox>

      {/* 2. Environment Variables */}
      {driver === 'docker' && (
        <SectionBox
          hidden={taskSection !== 'network'}
          icon={<Network className="h-4 w-4" />}
          title={tr('容器网络与端口', 'Container Networking & Ports')}
          actions={!readOnly && editableDockerPorts && (
            <Button size="sm" onClick={() => {
              const labels = groupPorts.map((port) => port.label);
              let label = 'http';
              let suffix = 2;
              while (labels.includes(label)) label = `http${suffix++}`;
              setQuickAdd({ form: { kind: 'port', label, labels }, path: tPath, groupPath: gPath });
            }}>
              <Plus className="h-3.5 w-3.5" />
              {tr('声明并绑定端口', 'Declare and Bind Port')}
            </Button>
          )}
        >
          <div className="max-w-md space-y-2">
            {editableDockerNetworkMode ? (
              <DockerNetworkModeField
                key={tPath.join('.')}
                mode={dockerNetworkMode}
                groupUsesBridge={groupUsesBridge}
                readOnly={readOnly}
                onChange={(mode) => {
                  if (mode === dockerNetworkMode) return;
                  commit(setTaskConfigAttr(document, tPath, 'network_mode', mode === undefined ? null : JSON.stringify(mode)));
                }}
              />
            ) : (
              <Input
                label={tr('容器网络模式 (config.network_mode)', 'Container Network Mode (config.network_mode)')}
                hint={tr('当前值使用 HCL 表达式，可在高级结构树中编辑。', 'This value uses an HCL expression. Edit it in AST Tree.')}
                className="font-mono"
                disabled={readOnly}
                readOnly
                value={dockerNetworkModeExpression ?? ''}
              />
            )}
          </div>
          {/* 1-click Group port binding */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">{tr('暴露端口绑定 (config.ports)', 'Port Mapping (config.ports)')}</span>
              <button
                type="button"
                onClick={() => selectInForm(gPath, 'network')}
                className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
              >
                {tr('管理任务组端口', 'Manage Group Ports')}
              </button>
            </div>
            {!editableDockerPorts ? (
              <p className="text-xs text-slate-500">{tr('端口列表使用 HCL 表达式，可在高级结构树中编辑。', 'The port list uses an HCL expression. Edit it in AST Tree.')}</p>
            ) : groupPorts.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 px-3 py-2 text-[11px] text-slate-400 dark:border-slate-800">
                {tr('所属任务组暂未声明端口。', 'No ports have been declared in this group.')}
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {groupPorts.map((p) => {
                  const bound = dockerPorts.includes(p.label);
                  return (
                    <button
                      key={p.path.join('.')}
                      type="button"
                      disabled={readOnly || !editableDockerPorts}
                      aria-pressed={bound}
                      onClick={() => commit(toggleTaskDockerPort(document, tPath, p.label))}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-xs transition ${
                        bound
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700 font-semibold dark:bg-indigo-500/20 dark:text-indigo-200'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                      }`}
                    >
                      {bound && <Check className="h-3 w-3" />}
                      <span>{p.label}</span>
                      {(p.staticPort || p.toPort) && (
                        <span className="text-[10px] opacity-75">
                          ({p.staticPort || tr('动态', 'dynamic')}→{p.toPort || p.staticPort || tr('自动', 'auto')})
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </SectionBox>
      )}

      {driver === 'docker' && (
        <DockerMountsSection
          hidden={taskSection !== 'storage'}
          document={document}
          taskPath={tPath}
          readOnly={readOnly}
          options={options}
          onChange={commit}
          onEditTree={jumpToTreePath}
        />
      )}

      {driver === 'docker' && (
        <SectionBox hidden={taskSection !== 'storage'} icon={<HardDrive className="h-4 w-4" />} title={tr('容器目录挂载', 'Container Bind Mounts')}>
          <StringListEditor
            label={tr('容器目录挂载 (volumes)', 'Container Bind Mounts (volumes)')}
            hint={tr('如 local/pgdata:/var/lib/postgresql/data', 'e.g. local/pgdata:/var/lib/postgresql/data')}
            placeholder={tr('例：local/data:/var/lib/data', 'e.g. local/data:/var/lib/data')}
            items={dockerVolumes}
            disabled={readOnly || !editableDockerVolumes}
            onRemove={async (index) => {
              const next = dockerVolumes.filter((_, i) => i !== index);
              const affected = templateMountRemovalImpact(document, tPath, next);
              if (affected.length && !(await askConfirm(
                tr('删除此挂载后，下列模板文件将失去这些容器路径：', 'Removing this mount removes these container paths for the following templates:')
                  + '\n' + affected.map((file) => `${file.destination} → ${file.targets.join(', ')}`).join('\n')
                  + '\n\n' + tr('依赖这些路径的配置可能失效。模板文件仍会保留，确认删除挂载吗？', 'Configuration using these paths may stop working. Templates will be kept. Remove the mount?'),
                { title: tr('确认删除配置文件挂载', 'Remove configuration mount'), confirmText: tr('删除挂载', 'Remove mount'), danger: true },
              ))) return;
              commit(setTaskConfigAttr(document, tPath, 'volumes', next.length ? JSON.stringify(next) : null));
            }}
            onChange={(next) =>
              commit(
                setTaskConfigAttr(
                  document,
                  tPath,
                  'volumes',
                  next.length > 0 ? JSON.stringify(next) : null,
                ),
              )
            }
          />
          {!editableDockerVolumes && (
            <div className="space-y-2 text-xs text-slate-500">
              <p>{tr('当前 volumes 使用表达式，已保留原配置。请在结构树中编辑。', 'The volumes expression is preserved. Edit it in the AST tree.')}</p>
              <pre className="whitespace-pre-wrap break-all font-mono">{dockerVolumeExpression}</pre>
              <Button size="sm" variant="ghost" onClick={() => jumpToTreePath(cfgBlk!.path)}>
                {tr('在结构树编辑原生表达式', 'Edit raw expression in AST Tree')}
              </Button>
            </div>
          )}
        </SectionBox>
      )}

      {driver === 'docker' && (
        <DockerMountsSection
          hidden={taskSection !== 'storage'}
          document={document}
          taskPath={tPath}
          readOnly={readOnly}
          options={options}
          onChange={commit}
          onEditTree={jumpToTreePath}
        />
      )}

      <SectionBox
        hidden={taskSection !== 'secrets'}
        icon={<Code2 className="h-4 w-4" />}
        title={tr(`环境变量 (env · ${envState.rows.length})`, `Environment Variables (env · ${envState.rows.length})`)}
        description={tr('注入普通明文配置；密码与密钥建议通过下方 Vault 模板动态注入', 'Inject non-sensitive config; use Vault templates below for secrets')}
        actions={
          !readOnly && envState.mode !== 'attribute' && (
            <Button size="sm" onClick={() => commit(addTaskEnvRow(document, tPath))}>
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('添加变量', 'Add Variable')}</span>
            </Button>
          )
        }
      >
        {envState.mode === 'attribute' ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
            <span>{tr('当前 ', 'Current ')}<code className="font-mono">env</code>{tr(' 使用原生 HCL 表达式，已无损保留。', ' uses a raw HCL expression and is preserved.')}</span>
            <Button size="sm" onClick={() => jumpToTreePath(tPath)}>
              {tr('在结构树编辑', 'Edit in AST Tree')}
            </Button>
          </div>
        ) : envState.rows.length === 0 ? (
          <div className="text-[11px] text-slate-400">{tr('暂无环境变量。', 'No environment variables configured.')}</div>
        ) : (
          <div className="space-y-2">
            {envState.rows.map((row) => (
              <div
                key={row.path.join('.')}
                className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.4fr_auto] items-center rounded-lg border border-slate-200/80 bg-slate-50/50 p-2 dark:border-slate-800 dark:bg-slate-950/30"
              >
                <input
                  aria-label={tr('环境变量名', 'Env key')}
                  disabled={readOnly}
                  value={row.key}
                  placeholder="KEY"
                  onChange={(e) => commit(updateTaskEnvRow(document, row.path, { key: e.target.value }))}
                  className="rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                />
                <input
                  aria-label={tr('环境变量值', 'Env value')}
                  disabled={readOnly}
                  value={row.value}
                  placeholder="VALUE"
                  onChange={(e) =>
                    commit(updateTaskEnvRow(document, row.path, { value: e.target.value, raw: row.isRawExpression }))
                  }
                  className="rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                />
                {!readOnly && (
                  <button
                    type="button"
                    aria-label={tr(`删除环境变量 ${row.key}`, `Delete env ${row.key}`)}
                    onClick={() => commit(removeNodeAtPath(document, row.path))}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </SectionBox>

      {/* 4. Vault Secret & Templates */}
      <SectionBox
        hidden={taskSection !== 'secrets'}
        icon={<KeyRound className="h-4 w-4" />}
        title={tr(`配置文件与密钥模板 (template · ${templates.length})`, `Configuration & Secret Templates (template · ${templates.length})`)}
        description={tr('生成普通配置文件或环境变量；读取 Vault 密钥时再绑定身份，普通模板无需 Vault', 'Render configuration files or environment variables; bind a Vault identity only when reading Vault secrets')}
        actions={
          !readOnly && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                onClick={() => {
                  if (!vaultBlk) {
                    setShowVaultWizardInline(false);
                    toast.error(tr('请先在下方绑定 Vault 身份 (vault.role)，再接入 Vault 密钥', 'Please bind a Vault identity (vault.role) below before adding Vault secrets'));
                    vaultRoleInputRef.current?.focus();
                    return;
                  }
                  setShowVaultWizardInline((v) => {
                    const next = !v;
                    if (next) {
                      const matched = vaultRoles.find((r) => r.role === vaultRoleVal);
                      setVaultHelper((prev) => ({
                        ...prev,
                        role: vaultRoleVal || 'default',
                        secretPath: matched?.secret_paths?.[0] || prev.secretPath,
                      }));
                    }
                    return next;
                  });
                }}
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>{showVaultWizardInline && vaultBlk ? tr('收起快捷向导', 'Hide Wizard') : tr('一键接入 Vault 密钥', 'Vault Secret Wizard')}</span>
              </Button>
            </div>
          )
        }
      >
        {/* Vault Role binding strip */}
        <div className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3 space-y-2.5 dark:border-slate-800 dark:bg-slate-950/30">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-slate-800 dark:text-slate-100">{tr('Vault 身份绑定 (vault.role)', 'Vault Identity Binding (vault.role)')}</span>
              {vaultBlk ? <Badge tone="green">{tr('已绑定', 'Bound')} {vaultRoleVal || 'default'}</Badge> : <Badge>{tr('未绑定', 'Unbound')}</Badge>}
            </div>
            <div className="flex items-center gap-2">
              <Link to="/integrations" className="text-[11px] text-indigo-600 hover:underline dark:text-indigo-400">
                {tr('管理联动 Role', 'Manage Roles')}
              </Link>
              {!readOnly && vaultBlk && (
                <button
                  type="button"
                  onClick={() => {
                    setShowVaultWizardInline(false);
                    commit(setTaskVault(document, tPath, null));
                  }}
                  className="text-[11px] text-rose-600 hover:underline dark:text-rose-400"
                >
                  {tr('解除绑定', 'Unbind')}
                </button>
              )}
            </div>
          </div>

          {vaultRoles.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {vaultRoles.map((vr) => {
                const active = vaultRoleVal === vr.role && Boolean(vaultBlk);
                return (
                  <button
                    key={`${vr.integration}:${vr.role}`}
                    type="button"
                    disabled={readOnly}
                    onClick={() => commit(setTaskVault(document, tPath, vr.role, { env: vaultEnvVal }))}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] transition ${
                      active
                        ? 'border-indigo-500 bg-indigo-50 text-indigo-800 font-semibold dark:bg-indigo-500/20 dark:text-indigo-200'
                        : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
                    }`}
                  >
                    <span className="font-mono">{vr.role}</span>
                    <Badge tone={vr.status === 'applied' ? 'green' : 'amber'}>
                      {vr.status === 'applied' ? tr('已应用', 'Applied') : tr('草稿', 'Draft')}
                    </Badge>
                  </button>
                );
              })}
            </div>
          )}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] items-center">
            <input
              ref={vaultRoleInputRef}
              aria-label={tr('自定义 Vault Role 名称', 'Custom Vault Role name')}
              disabled={readOnly}
              value={vaultRoleVal}
              placeholder={vaultIntegrations.length === 0 ? tr('未建联动，或直接填写 Role 名', 'No integration yet, or enter role name') : tr('选择上方 Role 或手动输入', 'Pick a Role above or enter manually')}
              onChange={(e) => {
                const v = e.target.value;
                if (!v) setShowVaultWizardInline(false);
                commit(setTaskVault(document, tPath, v ? v : null, { env: vaultEnvVal }));
              }}
              className="rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
            />
            {vaultBlk && (
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer px-1">
                <input
                  type="checkbox"
                  disabled={readOnly}
                  checked={vaultEnvVal}
                  onChange={(e) => commit(setTaskVault(document, tPath, vaultRoleVal || 'default', { env: e.target.checked }))}
                />
                <span>{tr('向容器暴露 VAULT_TOKEN (env)', 'Expose VAULT_TOKEN env var')}</span>
              </label>
            )}
          </div>
        </div>

        {/* Inline quick Vault Secret wizard */}
        {showVaultWizardInline && !readOnly && vaultBlk && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3.5 space-y-3 dark:border-indigo-500/30 dark:bg-indigo-950/25">
            <div className="font-semibold text-indigo-950 dark:text-indigo-100">
              {tr(`为任务「${taskName}」一键生成密钥模板（已绑定身份：${vaultRoleVal || 'default'}）`, `Generate secret template for task "${taskName}" (Bound role: ${vaultRoleVal || 'default'})`)}
            </div>
            <Input
              label={tr('Secret 路径（自动补全 /data/）', 'Secret Path (auto /data/)')}
              value={vaultHelper.secretPath}
              onChange={(e) => setVaultHelper((prev) => ({ ...prev, secretPath: e.target.value }))}
              placeholder={tr('例：secret/apps/postgres', 'e.g. secret/apps/postgres')}
            />
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <Select
                label={tr('注入方式', 'Injection Mode')}
                size="sm"
                value={vaultHelper.mode}
                onChange={(e) => setVaultHelper((prev) => ({ ...prev, mode: e.target.value as 'env' | 'file' }))}
              >
                <option value="env">{tr('注入为环境变量 (env = true)', 'Environment variables (env = true)')}</option>
                <option value="file">{tr('渲染为 0600 密码文件 (/secrets/xxx)', '0600 secret file (/secrets/xxx)')}</option>
              </Select>
              <Input
                label={vaultHelper.mode === 'file' ? tr('提取字段名（留空输出 JSON）', 'Secret key (blank = full JSON)') : tr('提取字段名（逗号分隔，留空全量）', 'Secret keys (comma-separated, blank = all)')}
                value={vaultHelper.keys}
                onChange={(e) => setVaultHelper((prev) => ({ ...prev, keys: e.target.value }))}
                placeholder={vaultHelper.mode === 'file' ? tr('例：password', 'e.g. password') : tr('例：username, password', 'e.g. username, password')}
              />
            </div>
            {vaultHelper.mode === 'file' && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <Input
                  label={tr('容器内密码文件名（/secrets/ 下）', 'Secret filename in container (/secrets/)')}
                  value={vaultHelper.fileName}
                  onChange={(e) => setVaultHelper((prev) => ({ ...prev, fileName: e.target.value }))}
                />
                <Input
                  label={tr('指向该文件的环境变量名', 'Env var pointing to file')}
                  value={vaultHelper.envVarName}
                  onChange={(e) => setVaultHelper((prev) => ({ ...prev, envVarName: e.target.value }))}
                />
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-300">
                {tr('模板路径：', 'Template path: ')}<code className="font-mono">{parseKVPath(vaultHelper.secretPath, 'secret', locale).templatePath || 'secret/data/apps/demo'}</code>
              </span>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  const parsed = parseKVPath(vaultHelper.secretPath, 'secret', locale);
                  const keys = vaultHelper.keys
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean);
                  const templateData = buildTemplateData(parsed.templatePath, keys, vaultHelper.mode);
                  commit(
                    applyVaultToTask(document, tPath, {
                      role: vaultRoleVal || 'default',
                      templateData,
                      mode: vaultHelper.mode,
                      fileName: vaultHelper.fileName,
                      envVarName: vaultHelper.envVarName,
                      vaultEnv: vaultEnvVal,
                    }),
                  );
                  setShowVaultWizardInline(false);
                  toast.success(tr(`已为任务 ${taskName} 生成 Vault 模板`, `Generated Vault template for task ${taskName}`));
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{tr('插入到当前任务', 'Insert into Task')}</span>
              </Button>
            </div>
          </div>
        )}

        {/* Template cards */}
        <TaskTemplatesEditor
          key={tPath.join('.')}
          document={document}
          taskPath={tPath}
          readOnly={readOnly}
          onChange={commit}
          onEditTree={jumpToTreePath}
        />
      </SectionBox>

      {/* 4. Volume Mounts (always visible so users can easily discover and attach group volumes) */}
      <SectionBox
        hidden={taskSection !== 'storage'}
        icon={<Database className="h-4 w-4" />}
        title={tr(`持久化卷挂载 (volume_mount · ${volumeMounts.length})`, `Volume Mounts (volume_mount · ${volumeMounts.length})`)}
        description={tr('将任务组中声明的 volume（host / csi）挂载到容器指定目录', 'Mount group-declared volumes (host / csi) into the task container')}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => selectInForm(gPath, 'storage')}>
              {tr('管理任务组卷', 'Manage Group Volumes')}
            </Button>
            {!readOnly && (
              <Button
                size="sm"
                onClick={() => setQuickAdd({
                  form: {
                    kind: 'volume',
                    volumes: groupVolumes.map((volume) => volume.label),
                  },
                  path: tPath,
                  groupPath: gPath,
                })}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{groupVolumes.length > 0 ? tr('挂载卷', 'Mount Volume') : tr('声明并挂载卷', 'Declare and Mount Volume')}</span>
              </Button>
            )}
          </div>
        }
      >
        {volumeMounts.length === 0 ? (
          <div className="text-[11px] text-slate-400">
            {groupVolumes.length > 0
              ? tr(`所属任务组已声明 ${groupVolumes.length} 个卷（${groupVolumes.map((v) => v.label).join(', ')}），点击右上角「挂载卷」即可挂载进容器。`, `Parent group declares ${groupVolumes.length} volume(s) (${groupVolumes.map((v) => v.label).join(', ')}). Click "Mount Volume" to attach.`)
              : tr('暂未挂载持久卷。可选择已有的 Host Volume 或 CSI 卷并填写容器挂载路径。', 'Select an existing Host Volume or CSI volume and enter the container mount path.')}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="hidden sm:grid sm:grid-cols-[1fr_1.4fr_auto_auto] gap-2 px-2 text-[11px] text-slate-500">
              <span>{tr('引用卷名 (volume)', 'Volume (volume)')}</span>
              <span>{tr('容器内挂载目录 (destination)', 'Mount Path (destination)')}</span>
              <span>{tr('权限', 'Access')}</span>
              <span className="w-7" />
            </div>
            {volumeMounts.map((vm) => {
              const vRef = parseLiteralString(getAttrExpr(document, vm.path, 'volume')) || '';
              const vDest = parseLiteralString(getAttrExpr(document, vm.path, 'destination')) || '';
              const vRo = parseLiteralBool(getAttrExpr(document, vm.path, 'read_only')) ?? false;
              return (
                <div
                  key={vm.path.join('.')}
                  className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.4fr_auto_auto] items-center rounded-lg border border-slate-200/80 bg-slate-50/50 p-2 dark:border-slate-800 dark:bg-slate-950/30"
                >
                  {groupVolumes.length > 0 ? (
                    <Select
                      aria-label={tr('选择任务组存储卷', 'Select group volume')}
                      size="sm"
                      disabled={readOnly}
                      value={vRef}
                      onChange={(e) => commit(setAttrExpr(document, vm.path, 'volume', JSON.stringify(e.target.value)))}
                    >
                      {Array.from(new Set([...groupVolumes.map((g) => g.label), ...(vRef ? [vRef] : [])])).map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <input
                      aria-label={tr('引用卷名称', 'Volume name')}
                      disabled={readOnly}
                      value={vRef}
                      placeholder={tr('例：data', 'e.g. data')}
                      onChange={(e) => commit(setAttrExpr(document, vm.path, 'volume', JSON.stringify(e.target.value)))}
                      className="min-w-0 rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                    />
                  )}
                  <input
                    aria-label={tr('容器挂载路径', 'Container mount destination')}
                    disabled={readOnly}
                    value={vDest}
                    placeholder={tr('例：/var/lib/data', 'e.g. /var/lib/data')}
                    onChange={(e) => commit(setAttrExpr(document, vm.path, 'destination', JSON.stringify(e.target.value)))}
                    className="min-w-0 rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                  <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 px-1 whitespace-nowrap">
                    <input
                      type="checkbox"
                      disabled={readOnly}
                      checked={vRo}
                      onChange={(e) => commit(setAttrExpr(document, vm.path, 'read_only', e.target.checked ? 'true' : 'false'))}
                    />
                    {tr('只读', 'Read-only')}
                  </label>
                  {!readOnly && (
                    <button
                      type="button"
                      aria-label={tr('删除卷挂载', 'Delete volume mount')}
                      onClick={() => commit(removeNodeAtPath(document, vm.path))}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </SectionBox>

      {/* 5. Task-level Service registration */}
      <SectionBox
        hidden={taskSection !== 'network'}
        icon={<Shield className="h-4 w-4" />}
        title={tr(`任务级服务注册 (service · ${taskServices.length})`, `Task Services (service · ${taskServices.length})`)}
        description={tr('通常推荐在任务组中注册服务；如需绑定单个 Task 生命周期，也可直接在此配置', 'Prefer registering services at Group level; configure here to tie to a single Task')}
        actions={
          <>
            <Button size="sm" variant="ghost" onClick={() => selectInForm(gPath, 'network')}>
              {tr('管理任务组服务', 'Manage Group Services')}
            </Button>
            {!readOnly && (
              <Button
                size="sm"
                onClick={() => openServiceForm(tPath, gPath, taskName || 'my-service')}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{tr('注册任务级服务', 'Register Task Service')}</span>
              </Button>
            )}
          </>
        }
      >
        {renderServiceCards(taskServices, groupPorts, tr('未配置任务级 service 块。', 'No task-level service blocks configured.'))}
      </SectionBox>

      {driver === 'docker' && (
        <SectionBox hidden={taskSection !== 'advanced'} icon={<SlidersHorizontal className="h-4 w-4" />} title={tr('容器高级选项', 'Advanced Container Options')}>
          <div className="border-t border-slate-100 pt-2 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setShowDockerAdv((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-indigo-600 dark:text-slate-400"
            >
              {showDockerAdv ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              <span>
                {tr('容器启动命令与高级选项（entrypoint / command / args / force_pull', 'Container Command & Advanced Options (entrypoint / command / args / force_pull')}
                {dockerEntrypoint.length || dockerCommand || dockerArgs.length || dockerForcePull || dockerPrivileged
                  ? tr(' · 已配置', ' · Configured')
                  : ''}
                {tr('）', ')')}
              </span>
            </button>
            {showDockerAdv && (
              <div className="mt-3 space-y-3 rounded-xl border border-slate-200/80 bg-slate-50/50 p-3 dark:border-slate-800 dark:bg-slate-950/30">
                <StringListEditor
                  label={tr('入口点 (entrypoint)', 'Entrypoint (entrypoint)')}
                  placeholder={tr('例：/bin/sh', 'e.g. /bin/sh')}
                  items={dockerEntrypoint}
                  disabled={readOnly}
                  onChange={(next) =>
                    commit(setTaskConfigAttr(document, tPath, 'entrypoint', next.length ? JSON.stringify(next) : null))
                  }
                />
                <Input
                  label={tr('覆盖命令 (command，可选)', 'Command override (command, optional)')}
                  disabled={readOnly}
                  value={dockerCommand}
                  placeholder={tr('默认：镜像内置', 'Default: image entrypoint')}
                  onChange={(e) =>
                    commit(setTaskConfigAttr(document, tPath, 'command', e.target.value ? JSON.stringify(e.target.value) : null))
                  }
                />
                <StringListEditor
                  label={tr('启动参数 (args)', 'Arguments (args)')}
                  placeholder={tr('例：--port 8080', 'e.g. --port 8080')}
                  items={dockerArgs}
                  disabled={readOnly}
                  onChange={(next) =>
                    commit(setTaskConfigAttr(document, tPath, 'args', next.length ? JSON.stringify(next) : null))
                  }
                />
                <div className="flex flex-wrap gap-4 pt-1">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={readOnly}
                      checked={dockerForcePull}
                      onChange={(e) =>
                        commit(setTaskConfigAttr(document, tPath, 'force_pull', e.target.checked ? 'true' : null))
                      }
                    />
                    <span>{tr('每次强制拉取镜像 (force_pull)', 'Always pull image (force_pull)')}</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={readOnly}
                      checked={dockerPrivileged}
                      onChange={(e) =>
                        commit(setTaskConfigAttr(document, tPath, 'privileged', e.target.checked ? 'true' : null))
                      }
                    />
                    <span>{tr('特权容器模式 (privileged)', 'Privileged mode (privileged)')}</span>
                  </label>
                </div>
              </div>
            )}
          </div>
        </SectionBox>
      )}

      {driver === 'docker' && (
        <DockerMountsSection
          hidden={taskSection !== 'storage'}
          document={document}
          taskPath={tPath}
          readOnly={readOnly}
          options={options}
          onChange={commit}
          onEditTree={jumpToTreePath}
        />
      )}
      {driver === 'docker' && (
        <SectionBox
          hidden={taskSection !== 'advanced'}
          icon={<FileCode2 className="h-4 w-4" />}
          title={tr('容器日志 (logging)', 'Container Logging (logging)')}
          description={tr('新建 Docker 任务默认使用 json-file，保留 2 份日志，每份上限 1m。', 'New Docker tasks use json-file with 2 log files, up to 1m each.')}
          actions={!rawDockerLogging && (
            <Switch
              label={tr('启用容器日志配置', 'Enable Container Logging Configuration')}
              checked={Boolean(dockerLogging)}
              disabled={readOnly}
              onChange={(enabled) => commit(setTaskDockerLogging(document, tPath, enabled ? {} : null))}
            />
          )}
        >
          {rawDockerLogging ? (
            <ValueEditor
              node={rawDockerLogging}
              field={{ name: 'logging', kind: 'expression' }}
              choices={[]}
              disabled={readOnly}
              onChange={(value) => commit(setTaskConfigAttr(document, tPath, 'logging', value))}
            />
          ) : dockerLogging ? (
            <div className="space-y-3">
              <ValueEditor
                node={loggingType || { kind: 'attribute', name: 'type', expression: '""', leading: '\n' }}
                field={{ name: loggingType?.name || 'type', kind: 'string' }}
                choices={['json-file', 'local', 'journald', 'syslog', 'none']}
                disabled={readOnly}
                onChange={(value) => commit(setTaskDockerLogging(document, tPath, { type: value }))}
              />
              {rawLoggingConfig ? (
                <ValueEditor
                  node={rawLoggingConfig}
                  field={{ name: 'config', kind: 'expression' }}
                  choices={[]}
                  disabled={readOnly}
                  onChange={(value) => commit(setAttrExpr(document, dockerLogging.path, 'config', value))}
                />
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {(['max-file', 'max-size'] as const).map((name) => (
                    <ValueEditor
                      key={name}
                      node={getAttrNode(loggingConfig?.node.body, name) || { kind: 'attribute', name, expression: '""', leading: '\n' }}
                      field={{ name, kind: 'string' }}
                      choices={[]}
                      disabled={readOnly}
                      onChange={(value) => commit(setTaskDockerLogging(document, tPath, name === 'max-file' ? { maxFile: value } : { maxSize: value }))}
                    />
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <span>{tr('max-file / max-size 用于 json-file、local 驱动；其他日志参数可在结构树编辑。', 'max-file / max-size apply to json-file and local; edit other options in the AST tree.')}</span>
                <Button size="sm" variant="ghost" onClick={() => jumpToTreePath(dockerLogging.path)}>
                  {tr('编辑完整日志配置', 'Edit Full Logging Configuration')}
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-500">{tr('未设置任务级日志配置，使用 Nomad Client / Docker 默认配置。', 'No task logging override; uses the Nomad Client / Docker defaults.')}</p>
          )}
        </SectionBox>
      )}

      {driver === 'docker' && (
        <DockerMountsSection
          hidden={taskSection !== 'storage'}
          document={document}
          taskPath={tPath}
          readOnly={readOnly}
          options={options}
          onChange={commit}
          onEditTree={jumpToTreePath}
        />
      )}
      {taskSection === 'advanced' && driver !== 'docker' && !unhandled.length && (
        <p className="text-xs text-slate-500">{tr('这个任务的驱动没有额外的表单设置。', 'This task driver has no additional form settings.')}</p>
      )}

      {taskSection === 'advanced' && unhandled.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-300">
          <span>{tr('已无损保留其他任务块：', 'Preserved extra task blocks:')}</span>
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
