import { useState } from 'react';
import { ChevronDown, ChevronRight, HardDrive, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import type { BuilderOptions } from '../../../api/jobs.ts';
import { nodeAt, type HCLDocument, type NodePath } from '../../../lib/hclBuilder';
import {
  addTaskDockerMount,
  findChildBlock,
  getAttrExpr,
  getAttrNode,
  listTaskDockerMounts,
  parseLiteralBool,
  parseLiteralString,
  removeNodeAtPath,
  setAttrExpr,
  setTaskDockerMountType,
  setTaskDockerMountVolumeOptions,
} from '../../../lib/hclVisualModel';
import { useI18n } from '../../../lib/i18n';
import { Button, Input, Select } from '../../../components/ui';
import { SectionBox } from './SectionBox';

export function DockerMountsSection({
  hidden,
  document,
  taskPath,
  readOnly,
  options,
  onChange,
  onEditTree,
}: {
  hidden: boolean;
  document: HCLDocument;
  taskPath: NodePath;
  readOnly: boolean;
  options: BuilderOptions;
  onChange: (next: HCLDocument) => void;
  onEditTree: (path: NodePath) => void;
}) {
  const { tr } = useI18n();
  const [expandedOpts, setExpandedOpts] = useState<Record<string, boolean>>({});

  const taskNode = nodeAt(document, taskPath);
  const cfgBlk = findChildBlock(document, taskPath, 'config');
  const rawDockerConfig = !cfgBlk && Boolean(getAttrNode(taskNode?.body, 'config'));
  const rawMountsAttr = getAttrNode(cfgBlk?.node.body, 'mounts');
  const mounts = listTaskDockerMounts(document, taskPath);

  const needsDockerVolumes = mounts.some((m) => {
    const typeVal = parseLiteralString(getAttrExpr(document, m.path, 'type'));
    if (typeVal === 'tmpfs') return false;
    if (typeVal === 'bind') {
      const src = parseLiteralString(getAttrExpr(document, m.path, 'source')) || '';
      return src.trim().startsWith('/');
    }
    return true;
  });

  const targetCounts = new Map<string, number>();
  for (const m of mounts) {
    const t = (parseLiteralString(getAttrExpr(document, m.path, 'target')) || '').trim().replace(/\/+$/, '') || '/';
    if (parseLiteralString(getAttrExpr(document, m.path, 'target'))?.trim()) {
      targetCounts.set(t, (targetCounts.get(t) || 0) + 1);
    }
  }

  const dockerVolNodes = options.docker_volumes_nodes;
  const showVolumesDisabledTip =
    needsDockerVolumes &&
    options.drivers.includes('docker') &&
    dockerVolNodes !== undefined &&
    dockerVolNodes.length === 0;

  return (
    <SectionBox
      hidden={hidden}
      icon={<HardDrive className="h-4 w-4" />}
      title={tr(`Docker 命名卷与挂载 (mount · ${mounts.length})`, `Docker Named Volumes & Mounts (mount · ${mounts.length})`)}
      description={tr(
        '挂载由 Docker 引擎管理的命名卷（type = "volume"，首次启动时自动创建）及 bind / tmpfs 挂载',
        'Mount Docker-managed named volumes (type = "volume", auto-created on first start) or bind / tmpfs mounts',
      )}
      actions={
        !readOnly &&
        !rawDockerConfig &&
        !rawMountsAttr && (
          <Button
            size="sm"
            onClick={() => onChange(addTaskDockerMount(document, taskPath, { type: 'volume' }))}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{tr('添加命名卷', 'Add Named Volume')}</span>
          </Button>
        )
      }
    >
      {rawDockerConfig ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
          <span>{tr('当前 config 使用原生 HCL 表达式，已无损保留。', 'Current config uses a raw HCL expression and is preserved.')}</span>
          <Button size="sm" onClick={() => onEditTree(taskPath)}>
            {tr('在结构树编辑', 'Edit in AST Tree')}
          </Button>
        </div>
      ) : rawMountsAttr ? (
        <div className="space-y-2 text-xs text-slate-500">
          <p>{tr('当前 mounts 使用属性表达式，已无损保留。请在结构树中编辑。', 'The mounts attribute expression is preserved. Edit it in the AST Tree.')}</p>
          <pre className="whitespace-pre-wrap break-all font-mono">{rawMountsAttr.expression}</pre>
          <Button size="sm" variant="ghost" onClick={() => onEditTree(cfgBlk!.path)}>
            {tr('在结构树编辑原生表达式', 'Edit raw expression in AST Tree')}
          </Button>
        </div>
      ) : (
        <>
          {showVolumesDisabledTip && (
            <div className="rounded-lg border border-amber-200/80 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              {tr(
                '当前集群可用节点尚未开启「Docker 允许卷挂载」，启动 Job 前请在「Nomad 集群 → 集群配置 → Client 默认配置」（或节点插件配置）中开启。',
                'Docker volume mounts are not enabled on eligible Client nodes. Enable "Allow Docker Volumes" in Cluster Config or Node Plugin Config before running.',
              )}
            </div>
          )}
          {needsDockerVolumes && dockerVolNodes && dockerVolNodes.length > 0 && (
            <div className="text-[11px] text-emerald-700 dark:text-emerald-300">
              {tr(
                `已开启 Docker 卷挂载的节点：${dockerVolNodes.join('、')}`,
                `Docker volume mounts enabled on: ${dockerVolNodes.join(', ')}`,
              )}
            </div>
          )}

          {mounts.length === 0 ? (
            <div className="text-[11px] text-slate-400">
              {tr(
                '暂未配置 Docker 命名卷或 mount 块。点击右上角「添加命名卷」即可挂载 Docker 命名卷。',
                'No Docker named volumes or mount blocks configured. Click "Add Named Volume" to mount one.',
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="hidden sm:grid sm:grid-cols-[140px_1fr_1.3fr_auto_auto] gap-2 px-2 text-[11px] text-slate-500">
                <span>{tr('类型 (type)', 'Type (type)')}</span>
                <span>{tr('卷名 / 来源 (source)', 'Volume / Source (source)')}</span>
                <span>{tr('容器内挂载目录 (target)', 'Target Path (target)')}</span>
                <span>{tr('权限', 'Access')}</span>
                <span className="w-14" />
              </div>

              {mounts.map((m) => {
                const key = m.path.join('.');
                const typeExpr = getAttrExpr(document, m.path, 'type');
                const typeLit = parseLiteralString(typeExpr);
                const typeEditable = typeExpr === undefined || typeLit !== undefined;
                const effectiveType = typeLit ?? 'volume';
                const isKnownType = effectiveType === 'volume' || effectiveType === 'bind' || effectiveType === 'tmpfs';

                const sourceExpr = getAttrExpr(document, m.path, 'source');
                const sourceLit = parseLiteralString(sourceExpr);
                const sourceEditable = sourceExpr === undefined || sourceLit !== undefined;

                const targetExpr = getAttrExpr(document, m.path, 'target');
                const targetLit = parseLiteralString(targetExpr);
                const targetEditable = targetExpr === undefined || targetLit !== undefined;

                const readonlyExpr = getAttrExpr(document, m.path, 'readonly');
                const readonlyLit = parseLiteralBool(readonlyExpr);
                const readonlyEditable = readonlyExpr === undefined || readonlyLit !== undefined;

                const volOptsBlk = findChildBlock(document, m.path, 'volume_options');
                const noCopyExpr = volOptsBlk ? getAttrExpr(document, volOptsBlk.path, 'no_copy') : undefined;
                const noCopyLit = parseLiteralBool(noCopyExpr);
                const noCopyEditable = noCopyExpr === undefined || noCopyLit !== undefined;
                const drvCfgBlk = volOptsBlk ? findChildBlock(document, volOptsBlk.path, 'driver_config') : null;
                const drvNameExpr = drvCfgBlk ? getAttrExpr(document, drvCfgBlk.path, 'name') : undefined;
                const drvNameLit = parseLiteralString(drvNameExpr);
                const drvNameEditable = drvNameExpr === undefined || drvNameLit !== undefined;
                const hasExtraOpts = Boolean(
                  (volOptsBlk &&
                    (getAttrNode(volOptsBlk.node.body, 'labels') ||
                      (drvCfgBlk && getAttrNode(drvCfgBlk.node.body, 'options')))) ||
                    findChildBlock(document, m.path, 'bind_options') ||
                    findChildBlock(document, m.path, 'tmpfs_options'),
                );

                const showOpts = expandedOpts[key] ?? Boolean(volOptsBlk);
                const trimmedSource = (sourceLit ?? '').trim();
                const trimmedTarget = (targetLit ?? '').trim();
                const normTarget = trimmedTarget.replace(/\/+$/, '') || '/';
                const duplicateTarget = Boolean(trimmedTarget) && (targetCounts.get(normTarget) || 0) > 1;

                return (
                  <div
                    key={key}
                    className="space-y-2 rounded-lg border border-slate-200/80 bg-slate-50/50 p-2 dark:border-slate-800 dark:bg-slate-950/30"
                  >
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-[140px_1fr_1.3fr_auto_auto] items-center">
                      {typeEditable ? (
                        <Select
                          aria-label={tr('挂载类型', 'Mount type')}
                          size="sm"
                          disabled={readOnly}
                          value={effectiveType}
                          onChange={(e) => {
                            const nextType = e.target.value;
                            if (nextType === 'volume' || nextType === 'bind' || nextType === 'tmpfs') {
                              onChange(setTaskDockerMountType(document, m.path, nextType));
                            } else {
                              onChange(setAttrExpr(document, m.path, 'type', JSON.stringify(nextType)));
                            }
                          }}
                        >
                          <option value="volume">{tr('命名卷 (volume)', 'volume')}</option>
                          <option value="bind">{tr('目录绑定 (bind)', 'bind')}</option>
                          <option value="tmpfs">{tr('内存盘 (tmpfs)', 'tmpfs')}</option>
                          {!isKnownType && <option value={effectiveType}>{effectiveType}</option>}
                        </Select>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onEditTree(m.path)}
                          className="truncate rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-left font-mono text-[11px] text-amber-800 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
                          title={tr('原生 HCL 表达式，点击在结构树编辑', 'Raw HCL expression; edit in AST Tree')}
                        >
                          {typeExpr}
                        </button>
                      )}

                      {effectiveType === 'tmpfs' ? (
                        <div className="rounded-lg border border-dashed border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-400 dark:border-slate-800">
                          {tr('tmpfs 无需来源', 'No source for tmpfs')}
                        </div>
                      ) : sourceEditable ? (
                        <input
                          aria-label={tr('Docker 卷名或来源路径', 'Docker volume name or source')}
                          disabled={readOnly}
                          value={sourceLit ?? ''}
                          placeholder={
                            effectiveType === 'volume'
                              ? tr('例：pgdata', 'e.g. pgdata')
                              : tr('例：/var/lib/data', 'e.g. /var/lib/data')
                          }
                          onChange={(e) => onChange(setAttrExpr(document, m.path, 'source', JSON.stringify(e.target.value)))}
                          className="min-w-0 rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => onEditTree(m.path)}
                          className="truncate rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-left font-mono text-[11px] text-amber-800 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
                          title={tr('原生 HCL 表达式，点击在结构树编辑', 'Raw HCL expression; edit in AST Tree')}
                        >
                          {sourceExpr}
                        </button>
                      )}

                      {targetEditable ? (
                        <input
                          aria-label={tr('容器挂载路径', 'Container mount target')}
                          disabled={readOnly}
                          value={targetLit ?? ''}
                          placeholder={
                            effectiveType === 'tmpfs'
                              ? tr('例：/tmp', 'e.g. /tmp')
                              : tr('例：/var/lib/postgresql/data', 'e.g. /var/lib/postgresql/data')
                          }
                          onChange={(e) => onChange(setAttrExpr(document, m.path, 'target', JSON.stringify(e.target.value)))}
                          className="min-w-0 rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => onEditTree(m.path)}
                          className="truncate rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-left font-mono text-[11px] text-amber-800 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
                          title={tr('原生 HCL 表达式，点击在结构树编辑', 'Raw HCL expression; edit in AST Tree')}
                        >
                          {targetExpr}
                        </button>
                      )}

                      {readonlyEditable ? (
                        <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 px-1 whitespace-nowrap">
                          <input
                            type="checkbox"
                            disabled={readOnly}
                            checked={readonlyLit ?? false}
                            onChange={(e) => onChange(setAttrExpr(document, m.path, 'readonly', e.target.checked ? 'true' : 'false'))}
                          />
                          {tr('只读', 'Read-only')}
                        </label>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onEditTree(m.path)}
                          className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] text-amber-800 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
                        >
                          {readonlyExpr}
                        </button>
                      )}

                      <div className="flex items-center justify-end gap-1">
                        {effectiveType === 'volume' && (
                          <button
                            type="button"
                            aria-label={tr('展开卷选项', 'Toggle volume options')}
                            title={tr('卷选项 (volume_options)', 'Volume options (volume_options)')}
                            onClick={() => setExpandedOpts((prev) => ({ ...prev, [key]: !showOpts }))}
                            className={`inline-flex items-center gap-0.5 rounded-lg p-1.5 text-[11px] transition ${
                              showOpts || volOptsBlk
                                ? 'bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300'
                                : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800'
                            }`}
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                            {showOpts ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                          </button>
                        )}
                        {!readOnly && (
                          <button
                            type="button"
                            aria-label={tr('删除 Docker 挂载', 'Delete Docker mount')}
                            onClick={() => onChange(removeNodeAtPath(document, m.path))}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {effectiveType === 'volume' && sourceEditable && !trimmedSource && (
                      <div className="px-1 text-[11px] text-amber-700 dark:text-amber-300">
                        {tr('请填写 Docker 命名卷名称 (source)；留空时 Docker 会创建匿名卷。', 'Enter a Docker named volume name (source); leaving it blank creates an anonymous volume.')}
                      </div>
                    )}
                    {effectiveType === 'bind' && sourceEditable && !trimmedSource && (
                      <div className="px-1 text-[11px] text-amber-700 dark:text-amber-300">
                        {tr('请填写宿主机目录或任务内目录路径 (source)。', 'Enter a host or task-local path (source).')}
                      </div>
                    )}
                    {targetEditable && !trimmedTarget.startsWith('/') && (
                      <div className="px-1 text-[11px] text-amber-700 dark:text-amber-300">
                        {tr('容器挂载路径 (target) 须以 / 开头。', 'Container mount target must begin with /.')}
                      </div>
                    )}
                    {duplicateTarget && (
                      <div className="px-1 text-[11px] text-amber-700 dark:text-amber-300">
                        {tr(`存在多个挂载指向相同容器路径 ${trimmedTarget}，请检查是否重复。`, `Multiple mounts point to ${trimmedTarget}; check for duplicates.`)}
                      </div>
                    )}

                    {effectiveType === 'volume' && showOpts && (
                      <div className="space-y-2 border-t border-slate-200/70 pt-2 dark:border-slate-800">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 items-center">
                          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
                            {noCopyEditable ? (
                              <input
                                type="checkbox"
                                disabled={readOnly}
                                checked={noCopyLit ?? false}
                                onChange={(e) =>
                                  onChange(setTaskDockerMountVolumeOptions(document, m.path, { noCopy: e.target.checked }))
                                }
                              />
                            ) : (
                              <span className="font-mono text-[11px] text-amber-700">{noCopyExpr}</span>
                            )}
                            <span>{tr('不从镜像复制初始数据 (no_copy)', 'Do not copy image data (no_copy)')}</span>
                          </label>
                          {drvNameEditable ? (
                            <Input
                              label={tr('卷驱动名称 (driver_config.name，可选)', 'Volume Driver (driver_config.name, optional)')}
                              disabled={readOnly}
                              value={drvNameLit ?? ''}
                              placeholder={tr('默认：local', 'Default: local')}
                              className="font-mono"
                              onChange={(e) =>
                                onChange(setTaskDockerMountVolumeOptions(document, m.path, { driverName: e.target.value }))
                              }
                            />
                          ) : (
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-mono text-amber-700 dark:text-amber-300">{drvNameExpr}</span>
                              <Button size="sm" variant="ghost" onClick={() => onEditTree(drvCfgBlk!.path)}>
                                {tr('结构树编辑', 'AST Tree')}
                              </Button>
                            </div>
                          )}
                        </div>
                        {hasExtraOpts && (
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                            <span>{tr('该 mount 还包含 labels / options 等附加选项，已无损保留。', 'Additional mount options (labels / driver options) are preserved.')}</span>
                            <Button size="sm" variant="ghost" onClick={() => onEditTree(volOptsBlk?.path || m.path)}>
                              {tr('在结构树编辑', 'Edit in AST Tree')}
                            </Button>
                          </div>
                        )}
                      </div>
                    )}

                    {effectiveType !== 'volume' && hasExtraOpts && (
                      <div className="flex items-center justify-between gap-2 border-t border-slate-200/70 pt-2 text-[11px] text-slate-500 dark:border-slate-800">
                        <span>{tr('包含高级挂载选项（bind_options / tmpfs_options），已无损保留。', 'Contains bind_options or tmpfs_options, preserved losslessly.')}</span>
                        <Button size="sm" variant="ghost" onClick={() => onEditTree(m.path)}>
                          {tr('在结构树编辑', 'Edit in AST Tree')}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </SectionBox>
  );
}
