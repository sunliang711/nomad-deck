import { Boxes, Check, ChevronRight, Layers, Plus, RefreshCw, Settings2, Shield, SlidersHorizontal, Trash2 } from 'lucide-react';
import { nodeAt, type NodePath } from '../../../lib/hclBuilder';
import { addJobConstraint, addReadyGroup, findChildBlock, getAttrExpr, listChildBlocks, listGroupPorts, listUnhandledBlocks, parseLiteralBool, parseLiteralNumber, parseLiteralString, parseLiteralStringList, removeNodeAtPath, setAttrExpr, setBlockLabel, setJobPeriodic, setJobUpdateStrategy } from '../../../lib/hclVisualModel';
import { Badge, Button, Input, Select, Switch } from '../../../components/ui';
import { JOB_TYPES, CRON_PRESETS, JOB_HANDLED_BLOCKS } from './builderConstants';
import { SectionBox } from './SectionBox';
import type { ReactNode } from 'react';
import { type BuilderContext } from './builderContext';

/** Form for the job block. Called inline by the builder, not rendered as a component. */
export function renderJobForm(b: BuilderContext, jPath: NodePath): ReactNode {
  const { document, selected, filter, customDcInput, setCustomDcInput, options, commit, groups, readOnly, isEn, tr, jumpToTreePath, selectInForm } = b;
  const jobNode = nodeAt(document, jPath)!;
  const jobName = jobNode.labels?.[0] || '';
  const jobType = parseLiteralString(getAttrExpr(document, jPath, 'type')) || 'service';
  const dcs = parseLiteralStringList(getAttrExpr(document, jPath, 'datacenters')) || [];
  const dcExprRaw = getAttrExpr(document, jPath, 'datacenters');
  const dcIsDynamic = Boolean(dcExprRaw && parseLiteralStringList(dcExprRaw) === undefined);
  const nsVal = parseLiteralString(getAttrExpr(document, jPath, 'namespace')) || '';
  const poolVal = parseLiteralString(getAttrExpr(document, jPath, 'node_pool')) || '';
  const priorityVal = parseLiteralNumber(getAttrExpr(document, jPath, 'priority'));
  const allKnownDcs = Array.from(new Set([...(options.datacenters.length ? options.datacenters : ['dc1']), ...dcs]));

  const updateBlk = findChildBlock(document, jPath, 'update');
  const periodicBlk = findChildBlock(document, jPath, 'periodic');
  const constraints = listChildBlocks(document, jPath, 'constraint');
  const unhandled = listUnhandledBlocks(document, jPath, JOB_HANDLED_BLOCKS);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          <span className="rounded-lg bg-indigo-50 p-1.5 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
            <Layers className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {tr('Job：', 'Job: ')}{jobName || tr('未命名任务', 'Unnamed Job')}
            </div>
            <div className="text-[11px] text-slate-500">{tr('定义工作负载全局名称、调度类型、数据中心与发布策略', 'Define job name, workload type, datacenters, and rollout strategy')}</div>
          </div>
        </div>
        {!readOnly && (
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              const res = addReadyGroup(document, jPath);
              commit(res.document, res.path);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{tr('添加任务组', 'Add Group')}</span>
          </Button>
        )}
      </div>

      <SectionBox icon={<Settings2 className="h-4 w-4" />} title={tr('基础身份与调度范围', 'Identity & Scheduling Scope')}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label={tr('Job 名称', 'Job Name')}
            disabled={readOnly}
            value={jobName}
            placeholder={tr('例：web-api', 'e.g. web-api')}
            onChange={(e) => commit(setBlockLabel(document, jPath, e.target.value))}
          />
          <Input
            label={tr('调度优先级 (1 - 100，默认 50)', 'Priority (1-100, default 50)')}
            type="number"
            min={1}
            max={100}
            disabled={readOnly}
            value={priorityVal !== undefined ? String(priorityVal) : ''}
            placeholder={tr('默认：50', 'Default: 50')}
            onChange={(e) => {
              const v = e.target.value.trim();
              const n = Number(v);
              commit(setAttrExpr(document, jPath, 'priority', v && Number.isFinite(n) ? String(Math.min(100, Math.max(1, Math.round(n)))) : null));
            }}
          />
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-slate-700 dark:text-slate-300">{tr('工作负载类型', 'Workload Type')}</div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {JOB_TYPES.map((t) => {
              const active = jobType === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  disabled={readOnly}
                  onClick={() => commit(setAttrExpr(document, jPath, 'type', JSON.stringify(t.id)))}
                  className={`rounded-xl border p-2.5 text-left transition ${
                    active
                      ? 'border-indigo-500 bg-indigo-50/70 ring-1 ring-indigo-500/20 dark:border-indigo-400 dark:bg-indigo-500/15'
                      : 'border-slate-200 bg-slate-50/50 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/30 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">{isEn ? t.titleEn : t.title}</span>
                    <span className="font-mono text-[10px] text-slate-400">{t.id}</span>
                  </div>
                  <p className="mt-1 text-[11px] leading-4 text-slate-500 dark:text-slate-400">{isEn ? t.descEn : t.desc}</p>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">{tr('目标数据中心 (Datacenters)', 'Target Datacenters')}</span>
            {dcIsDynamic && (
              <button
                type="button"
                onClick={() => jumpToTreePath(jPath)}
                className="text-[11px] text-indigo-600 hover:underline dark:text-indigo-400"
              >
                {tr('当前使用动态表达式，点此在结构树编辑', 'Using dynamic expression; click to edit in AST tree')}
              </button>
            )}
          </div>
          {!dcIsDynamic && (
            <div className="flex flex-wrap items-center gap-1.5">
              {allKnownDcs.map((dc) => {
                const active = dcs.includes(dc);
                return (
                  <button
                    key={dc}
                    type="button"
                    disabled={readOnly}
                    onClick={() => {
                      const next = active ? dcs.filter((item) => item !== dc) : [...dcs, dc];
                      commit(setAttrExpr(document, jPath, 'datacenters', JSON.stringify(next.length ? next : ['dc1'])));
                    }}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-mono text-xs transition ${
                      active
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                    }`}
                  >
                    {active && <Check className="h-3 w-3" />}
                    <span>{dc}</span>
                  </button>
                );
              })}
              {!readOnly && (
                <div className="flex items-center gap-1">
                  <input
                    value={customDcInput}
                    onChange={(e) => setCustomDcInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && customDcInput.trim()) {
                        e.preventDefault();
                        const val = customDcInput.trim();
                        const next = Array.from(new Set([...dcs, val]));
                        commit(setAttrExpr(document, jPath, 'datacenters', JSON.stringify(next)));
                        setCustomDcInput('');
                      }
                    }}
                    placeholder={tr('新增 DC 按回车', 'Add DC + Enter')}
                    className="w-28 rounded-lg border border-dashed border-slate-300 bg-white px-2 py-1 font-mono text-[11px] focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select
            label={tr('命名空间 (可选，留空跟随页面所选)', 'Namespace (optional, defaults to page selection)')}
            size="sm"
            disabled={readOnly}
            value={nsVal}
            onChange={(e) => commit(setAttrExpr(document, jPath, 'namespace', e.target.value ? JSON.stringify(e.target.value) : null))}
          >
            <option value="">{tr('跟随提交时所选 Namespace', 'Follow selected Namespace')}</option>
            {Array.from(new Set(['default', ...options.namespaces, ...(nsVal ? [nsVal] : [])])).map((ns) => (
              <option key={ns} value={ns}>
                {ns}
              </option>
            ))}
          </Select>
          <Select
            label={tr('节点资源池 Node Pool (可选)', 'Node Pool (optional)')}
            size="sm"
            disabled={readOnly}
            value={poolVal}
            onChange={(e) => commit(setAttrExpr(document, jPath, 'node_pool', e.target.value ? JSON.stringify(e.target.value) : null))}
          >
            <option value="">{tr('默认资源池 (default)', 'Default pool (default)')}</option>
            {Array.from(new Set([...options.node_pools, ...(poolVal ? [poolVal] : [])])).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </Select>
        </div>
      </SectionBox>

      <SectionBox
        icon={<Boxes className="h-4 w-4" />}
        title={tr(`包含的任务组 (${groups.length})`, `Task Groups (${groups.length})`)}
        description={tr('点击任意任务组即可配置副本数、端口映射与具体运行容器', 'Click a group to configure count, ports, and tasks')}
        actions={
          !readOnly && (
            <Button
              size="sm"
              onClick={() => {
                const res = addReadyGroup(document, jPath);
                commit(res.document, res.path);
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('新增任务组', 'Add Group')}</span>
            </Button>
          )
        }
      >
        {groups.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-200 py-5 text-center text-slate-400 dark:border-slate-800">
            {tr('当前 Job 尚无任务组，请点击上方「新增任务组」', 'No task groups yet; click "Add Group" above')}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {groups.map((grp) => {
              const count = parseLiteralNumber(getAttrExpr(document, grp.path, 'count')) ?? 1;
              const grpTasks = listChildBlocks(document, grp.path, 'task');
              const grpPorts = listGroupPorts(document, grp.path);
              return (
                <button
                  key={grp.path.join('.')}
                  type="button"
                  onClick={() => selectInForm(grp.path)}
                  className="flex flex-col gap-1.5 rounded-xl border border-slate-200 bg-slate-50/50 p-3 text-left transition hover:border-indigo-400 hover:bg-indigo-50/30 dark:border-slate-800 dark:bg-slate-950/40 dark:hover:border-indigo-500/50"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{grp.label || 'unnamed'}</span>
                    <div className="flex items-center gap-1">
                      <Badge tone="blue">×{count}</Badge>
                      <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px] text-slate-500">
                    <span>{tr(`${grpTasks.length} 个任务`, `${grpTasks.length} task(s)`)}</span>
                    {grpPorts.length > 0 && (
                      <span>{tr('· 端口：', '· Ports: ')}{grpPorts.map((p) => p.label + (p.staticPort ? `:${p.staticPort}` : '')).join(', ')}</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </SectionBox>

      <SectionBox
        icon={<RefreshCw className="h-4 w-4" />}
        title={tr('滚动更新策略 (update)', 'Rolling Update Strategy (update)')}
        description={tr('控制发版时每次替换几个实例，异常时自动回滚到上一健康版本', 'Controls parallel replacements during deploy and auto-revert on failure')}
        actions={
          <Switch
            label={tr('启用滚动更新策略', 'Enable update strategy')}
            disabled={readOnly}
            checked={Boolean(updateBlk)}
            onChange={(checked) => commit(setJobUpdateStrategy(document, jPath, checked))}
          />
        }
      >
        {updateBlk && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Input
              label={tr('最大并行替换 (max_parallel)', 'Max Parallel (max_parallel)')}
              type="number"
              min={1}
              disabled={readOnly}
              value={String(parseLiteralNumber(getAttrExpr(document, updateBlk.path, 'max_parallel')) ?? 1)}
              onChange={(e) =>
                commit(setJobUpdateStrategy(document, jPath, true, { maxParallel: Number(e.target.value) || 1 }))
              }
            />
            <Input
              label={tr('健康观察期 (min_healthy_time)', 'Min Healthy Time (min_healthy_time)')}
              disabled={readOnly}
              value={parseLiteralString(getAttrExpr(document, updateBlk.path, 'min_healthy_time')) || '10s'}
              onChange={(e) =>
                commit(setJobUpdateStrategy(document, jPath, true, { minHealthyTime: e.target.value }))
              }
            />
            <Input
              label={tr('健康超时 (healthy_deadline)', 'Healthy Deadline (healthy_deadline)')}
              disabled={readOnly}
              value={parseLiteralString(getAttrExpr(document, updateBlk.path, 'healthy_deadline')) || '3m'}
              onChange={(e) =>
                commit(setJobUpdateStrategy(document, jPath, true, { healthyDeadline: e.target.value }))
              }
            />
            <label className="sm:col-span-3 flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={parseLiteralBool(getAttrExpr(document, updateBlk.path, 'auto_revert')) ?? true}
                onChange={(e) => commit(setJobUpdateStrategy(document, jPath, true, { autoRevert: e.target.checked }))}
              />
              <span>{tr('发布失败时自动回滚至上一稳定版本 (auto_revert)', 'Auto-revert to previous stable version on failure (auto_revert)')}</span>
            </label>
          </div>
        )}
      </SectionBox>

      <SectionBox
        icon={<SlidersHorizontal className="h-4 w-4" />}
        title={tr('定时周期调度 (periodic)', 'Periodic Schedule (periodic)')}
        description={tr('适用于 batch 类型任务，按 Cron 定时自动拉起运行', 'For batch jobs; automatically triggers runs on a Cron schedule')}
        actions={
          <Switch
            label={tr('启用定时周期调度', 'Enable periodic schedule')}
            disabled={readOnly}
            checked={Boolean(periodicBlk)}
            onChange={(checked) => commit(setJobPeriodic(document, jPath, checked))}
          />
        }
      >
        {periodicBlk && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-500">{tr('常用周期：', 'Presets:')}</span>
              {CRON_PRESETS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  disabled={readOnly}
                  onClick={() => commit(setJobPeriodic(document, jPath, true, { cron: p.value }))}
                  className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-600 hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                >
                  {isEn ? p.labelEn : p.label} ({p.value})
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input
                label={tr('Cron 表达式', 'Cron Expression')}
                disabled={readOnly}
                value={parseLiteralString(getAttrExpr(document, periodicBlk.path, 'cron')) || ''}
                placeholder={tr('例：0 * * * *', 'e.g. 0 * * * *')}
                onChange={(e) => commit(setJobPeriodic(document, jPath, true, { cron: e.target.value }))}
              />
              <Input
                label={tr('时区 (time_zone，可选)', 'Time Zone (time_zone, optional)')}
                disabled={readOnly}
                value={parseLiteralString(getAttrExpr(document, periodicBlk.path, 'time_zone')) || ''}
                placeholder={tr('例：Asia/Shanghai', 'e.g. Asia/Shanghai')}
                onChange={(e) => commit(setJobPeriodic(document, jPath, true, { timeZone: e.target.value }))}
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={parseLiteralBool(getAttrExpr(document, periodicBlk.path, 'prohibit_overlap')) ?? true}
                onChange={(e) => commit(setJobPeriodic(document, jPath, true, { prohibitOverlap: e.target.checked }))}
              />
              <span>{tr('上一次尚未结束时跳过本次触发 (prohibit_overlap)', 'Skip trigger if previous run is still active (prohibit_overlap)')}</span>
            </label>
          </div>
        )}
      </SectionBox>

      <SectionBox
        icon={<Shield className="h-4 w-4" />}
        title={tr(`节点调度约束 (${constraints.length})`, `Placement Constraints (${constraints.length})`)}
        description={tr('限定任务只调度到满足特定系统、架构或节点标签的主机', 'Restrict placement to hosts matching OS, arch, or node attributes')}
        actions={
          !readOnly && (
            <Button size="sm" onClick={() => commit(addJobConstraint(document, jPath))}>
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('添加约束', 'Add Constraint')}</span>
            </Button>
          )
        }
      >
        {constraints.length === 0 ? (
          <div className="text-[11px] text-slate-400">{tr('未设置额外约束，将调度到任意可用 Client 节点。', 'No extra constraints; schedules onto any eligible Client node.')}</div>
        ) : (
          <div className="space-y-2">
            {constraints.map((c) => {
              const attr = parseLiteralString(getAttrExpr(document, c.path, 'attribute')) || '';
              const op = parseLiteralString(getAttrExpr(document, c.path, 'operator')) || '=';
              const val = parseLiteralString(getAttrExpr(document, c.path, 'value')) || '';
              return (
                <div key={c.path.join('.')} className="grid grid-cols-1 gap-2 sm:grid-cols-[1.4fr_110px_1fr_auto] items-center rounded-lg border border-slate-200/80 bg-slate-50/50 p-2 dark:border-slate-800 dark:bg-slate-950/30">
                  <input
                    aria-label={tr('约束属性', 'Constraint attribute')}
                    disabled={readOnly}
                    value={attr}
                    placeholder={tr('例：${attr.kernel.name}', 'e.g. ${attr.kernel.name}')}
                    onChange={(e) => commit(setAttrExpr(document, c.path, 'attribute', JSON.stringify(e.target.value)))}
                    className="rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                  <Select
                    aria-label={tr('约束运算符', 'Constraint operator')}
                    size="sm"
                    disabled={readOnly}
                    value={op}
                    onChange={(e) => commit(setAttrExpr(document, c.path, 'operator', JSON.stringify(e.target.value)))}
                  >
                    {['=', '!=', 'regexp', 'set_contains', 'distinct_hosts', 'distinct_property'].map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </Select>
                  <input
                    aria-label={tr('约束目标值', 'Constraint value')}
                    disabled={readOnly}
                    value={val}
                    placeholder={tr('例：linux', 'e.g. linux')}
                    onChange={(e) => commit(setAttrExpr(document, c.path, 'value', JSON.stringify(e.target.value)))}
                    className="rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                  {!readOnly && (
                    <button
                      type="button"
                      aria-label={tr('删除约束', 'Delete constraint')}
                      onClick={() => commit(removeNodeAtPath(document, c.path))}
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

      {unhandled.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-300">
          <span>{tr('已无损保留其他 HCL 块：', 'Preserved extra HCL blocks:')}</span>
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
