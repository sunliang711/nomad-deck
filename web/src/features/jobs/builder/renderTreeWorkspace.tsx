import React from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Copy, GripVertical, Plus, Trash2 } from 'lucide-react';
import { bodyAt, canInsert, contextAt, createBlock, defaultExpression, duplicateBlock, editDocument, moveNode, nodeAt, nodeTitle, ruleAt, type AttributeRule, type HCLDocument, type HCLNode, type NodePath } from '../../../lib/hclBuilder';
import { Button, Input, Select } from '../../../components/ui';
import { LABELS, LABELS_EN, ENUM_VALUES, samePath } from './builderConstants';
import { ValueEditor } from './ValueEditors';
import type { ReactNode } from 'react';
import { type BuilderContext } from './builderContext';

/** Tree workspace that edits the full HCL structure (advanced mode). Called inline by the builder, not rendered as a component. */
export function renderTreeWorkspace(b: BuilderContext): ReactNode {
  const { document, schema, selected, setSelected, collapsed, setCollapsed, setError, filter, setFilter, adding, setAdding, customName, setCustomName, customKind, setCustomKind, options, vaultRoles, treePanelRef, commit, source, readOnly, isEn, tr } = b;
  const node = nodeAt(document, selected);
  const isBody = !selected.length || node?.kind === 'block';
  const parent = selected.slice(0, -1);
  const bodyPath = isBody ? selected : parent;
  const body = bodyAt(document, bodyPath);
  const rule = ruleAt(document, bodyPath, schema);
  const context = contextAt(document, bodyPath, schema);
  const siblingRule =
    selected.length && node ? ruleAt(document, parent, schema).blocks.find((item) => item.name === node.name) : undefined;

  const changeExpression = (path: NodePath, expression: string) =>
    commit(
      editDocument(document, (draft) => {
        nodeAt(draft, path)!.expression = expression;
      }),
    );

  const removeNode = (path: NodePath) =>
    commit(
      editDocument(document, (draft) => {
        bodyAt(draft, path.slice(0, -1)).nodes.splice(path[path.length - 1], 1);
      }),
      path.slice(0, -1),
    );

  const reorder = (offset: number) => {
    const index = selected[selected.length - 1];
    commit(
      editDocument(document, (draft) => {
        const siblings = bodyAt(draft, parent).nodes;
        [siblings[index], siblings[index + offset]] = [siblings[index + offset], siblings[index]];
      }),
      [...parent, index + offset],
    );
  };

  const fieldChoices = (name: string): string[] => {
    if (context === 'Vault' && name === 'role') return vaultRoles.map((r) => r.role);
    if (name === 'driver') return Array.from(new Set([...options.drivers, 'docker', 'exec', 'raw_exec', 'java', 'qemu']));
    if (name === 'namespace') return options.namespaces;
    if (name === 'node_pool') return options.node_pools;
    if (name === 'datacenters') return options.datacenters;
    if (context === 'VolumeRequest' && name === 'source') return Object.keys(options.host_volumes);
    if (['port', 'ports', 'volume'].includes(name)) {
      for (let length = bodyPath.length; length > 0; length--) {
        const path = bodyPath.slice(0, length);
        if (contextAt(document, path, schema) !== 'TaskGroup') continue;
        const group = bodyAt(document, path);
        if (name === 'volume') {
          return group.nodes.filter((item) => item.kind === 'block' && item.name === 'volume').map((item) => item.labels?.[0] || '');
        }
        return group.nodes
          .filter((item) => item.kind === 'block' && item.name === 'network')
          .flatMap(
            (item) =>
              item.body?.nodes
                .filter((port) => port.kind === 'block' && port.name === 'port')
                .map((port) => port.labels?.[0] || '') || [],
          );
      }
    }
    return ENUM_VALUES[`${context}.${name}`] || [];
  };

  const addElement = () => {
    const [kind, name] = adding.split(':');
    let next: HCLNode;
    if (kind === 'block') {
      const block = rule.blocks.find((item) => item.name === name);
      if (!block) return;
      next = createBlock(document, bodyPath, block, schema);
    } else {
      const field = rule.attributes.find((item) => item.name === name);
      if (!field) return;
      const expression =
        context === 'Variable' && name === 'type'
          ? 'string'
          : context === 'Job' && name === 'type'
            ? '"service"'
            : defaultExpression(field);
      next = { kind: 'attribute', name, expression, leading: '\n' };
    }
    if (!canInsert(document, bodyPath, next, schema)) return;
    commit(
      editDocument(document, (draft) => {
        bodyAt(draft, bodyPath).nodes.push(next);
      }),
      next.kind === 'attribute' ? bodyPath : [...bodyPath, body.nodes.length],
    );
  };

  const addCustom = () => {
    const name = customName.trim();
    if (!name) return;
    const kind = rule.map_kind ? 'attribute' : customKind;
    if (kind === 'attribute' && body.nodes.some((item) => item.kind === 'attribute' && item.name === name)) {
      setError(tr('当前属性已经存在', 'Attribute already exists'));
      return;
    }
    const next: HCLNode =
      kind === 'attribute'
        ? { kind: 'attribute', name, expression: '""', leading: '\n' }
        : { kind: 'block', name, labels: [], body: { nodes: [], trailing: '\n' }, leading: '\n' };
    if (
      (rule.attributes.some((field) => field.name === name) || rule.blocks.some((block) => block.name === name)) &&
      !canInsert(document, bodyPath, next, schema)
    ) {
      setError(tr('当前层级不能再添加该元素，请使用可添加元素列表', 'Cannot add this element at this level; use the available elements selector'));
      return;
    }
    commit(
      editDocument(document, (draft) => bodyAt(draft, bodyPath).nodes.push(next)),
      kind === 'attribute' ? bodyPath : [...bodyPath, body.nodes.length],
    );
    setCustomName('');
  };

  const outline = (tree: HCLDocument, path: NodePath): React.ReactNode =>
    tree.nodes.map((item, index) => {
      const here = [...path, index];
      const key = here.join('.');
      const folded = collapsed.has(key);
      const picked = samePath(here, selected);
      return (
        <div key={key} role="treeitem" aria-label={nodeTitle(item)} aria-selected={picked} aria-expanded={item.body ? !folded : undefined}>
          <div
            draggable={!readOnly}
            onDragStart={(e) => {
              e.stopPropagation();
              e.dataTransfer.setData('application/x-nomad-hcl-node', JSON.stringify(here));
            }}
            onDragOver={(e) => {
              if (item.body && !readOnly) e.preventDefault();
            }}
            onDrop={(e) => {
              if (!item.body || readOnly) return;
              e.preventDefault();
              e.stopPropagation();
              try {
                const src: unknown = JSON.parse(e.dataTransfer.getData('application/x-nomad-hcl-node'));
                if (!Array.isArray(src) || src.length > 32 || !src.every((part) => Number.isInteger(part) && part >= 0)) {
                  throw new Error(tr('无效的拖动元素', 'Invalid dragged node'));
                }
                const next = moveNode(document, src, here, schema);
                commit(next.document, next.path);
              } catch (ex: any) {
                setError(ex.message || tr('无法移动到此层级', 'Cannot move node into this level'));
              }
            }}
            className={`flex items-center gap-1 rounded py-1 pr-1 ${
              picked
                ? 'bg-indigo-100 text-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-100'
                : 'hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {item.body ? (
              <button
                aria-label={`${folded ? tr('展开', 'Expand') : tr('折叠', 'Collapse')} ${nodeTitle(item)}`}
                onClick={() =>
                  setCollapsed((prev) => {
                    const next = new Set(prev);
                    if (folded) next.delete(key);
                    else next.add(key);
                    return next;
                  })
                }
                className="shrink-0 p-0.5"
              >
                {folded ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            ) : (
              <span className="w-4 text-center text-[10px] text-slate-400">＝</span>
            )}
            <button
              aria-label={tr(`编辑 ${nodeTitle(item)}`, `Edit ${nodeTitle(item)}`)}
              onClick={() => setSelected(here)}
              className="min-w-0 flex-1 truncate text-left font-mono text-xs"
            >
              {nodeTitle(item)}
            </button>
            {!readOnly && <GripVertical className="h-3 w-3 shrink-0 text-slate-400" />}
          </div>
          {item.body && !folded && (
            <div role="group" className="ml-3 border-l border-slate-200 pl-2 dark:border-slate-700">
              {outline(item.body, here)}
            </div>
          )}
        </div>
      );
    });

  const attributes = body.nodes.map((item, index) => ({ item, path: [...bodyPath, index] })).filter(({ item }) => item.kind === 'attribute');
  const children = body.nodes.map((item, index) => ({ item, path: [...bodyPath, index] })).filter(({ item }) => item.kind === 'block');
  const visibleAttributes = node?.kind === 'attribute' ? attributes.filter(({ path }) => samePath(path, selected)) : attributes;

  return (
    <div className="grid gap-3 lg:grid-cols-[230px_minmax(0,1fr)]">
      <div className="max-h-[640px] overflow-auto rounded-xl border border-slate-200 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900">
        <button
          onClick={() => setSelected([])}
          className={`mb-2 w-full rounded-lg px-2 py-1.5 text-left font-semibold ${
            selected.length ? 'hover:bg-slate-100 dark:hover:bg-slate-800' : 'bg-indigo-100 text-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-100'
          }`}
        >
          {tr('HCL 文档根节点', 'HCL Document Root')}
        </button>
        <div role="tree" aria-label={tr('Job 结构树', 'Job AST Tree')}>
          {outline(document, [])}
        </div>
      </div>
      <div ref={treePanelRef} tabIndex={-1} className="max-h-[640px] space-y-4 overflow-auto rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
          <div className="min-w-0">
            <div className="flex flex-wrap gap-1 text-[11px] text-slate-500">
              <button onClick={() => setSelected([])}>{tr('文档', 'Document')}</button>
              {selected.map((_, i) => (
                <button key={i} onClick={() => setSelected(selected.slice(0, i + 1))}>
                  › {nodeTitle(nodeAt(document, selected.slice(0, i + 1))!)}
                </button>
              ))}
            </div>
            <h3 className="mt-1 break-words font-mono font-semibold">{node ? nodeTitle(node) : tr('HCL 文档', 'HCL Document')}</h3>
          </div>
          {node && (
            <div className="flex gap-1">
              <Button size="sm" aria-label={tr('上移当前元素', 'Move up')} disabled={readOnly || selected[selected.length - 1] === 0} onClick={() => reorder(-1)}>
                <ArrowUp className="h-3 w-3" />
              </Button>
              <Button
                size="sm"
                aria-label={tr('下移当前元素', 'Move down')}
                disabled={readOnly || selected[selected.length - 1] === bodyAt(document, parent).nodes.length - 1}
                onClick={() => reorder(1)}
              >
                <ArrowDown className="h-3 w-3" />
              </Button>
              <Button
                size="sm"
                aria-label={tr('复制当前块', 'Duplicate block')}
                disabled={readOnly || node.kind !== 'block' || !siblingRule || siblingRule.max === 1}
                onClick={() => {
                  try {
                    const next = duplicateBlock(document, selected, schema);
                    commit(next.document, next.path);
                  } catch (ex: any) {
                    setError(ex.message);
                  }
                }}
              >
                <Copy className="h-3 w-3" />
              </Button>
              <Button size="sm" aria-label={tr('删除当前元素', 'Delete element')} variant="danger-outline" disabled={readOnly} onClick={() => removeNode(selected)}>
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          )}
        </div>

        {node?.kind === 'block' &&
          (node.labels || []).map((label, i) => (
            <Input
              key={i}
              label={(isEn ? LABELS_EN[node.name] : LABELS[node.name]) || tr(`名称标签 ${i + 1}`, `Label ${i + 1}`)}
              disabled={readOnly}
              value={label}
              onChange={(e) =>
                commit(
                  editDocument(document, (draft) => {
                    nodeAt(draft, selected)!.labels![i] = e.target.value;
                  }),
                )
              }
            />
          ))}

        {visibleAttributes.map(({ item, path }) => {
          const field =
            rule.attributes.find((entry) => entry.name === item.name) ||
            ({ name: item.name, kind: rule.map_kind || 'expression' } as AttributeRule);
          return (
            <div key={path.join('.')} className="relative space-y-2 rounded-lg border border-slate-200 p-3 pr-12 dark:border-slate-700">
              {rule.map_kind && (
                <Input
                  label={tr('键名', 'Key')}
                  disabled={readOnly}
                  value={item.name}
                  onChange={(e) =>
                    commit(
                      editDocument(document, (draft) => {
                        nodeAt(draft, path)!.name = e.target.value;
                      }),
                    )
                  }
                />
              )}
              <ValueEditor
                node={item}
                field={field}
                choices={fieldChoices(item.name)}
                disabled={readOnly}
                onChange={(value) => changeExpression(path, value)}
              />
              <button
                aria-label={tr(`删除属性 ${item.name}`, `Delete attribute ${item.name}`)}
                disabled={readOnly}
                onClick={() => removeNode(path)}
                className="absolute right-2 top-3 rounded p-1 text-slate-400 hover:text-rose-500 disabled:opacity-30"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}

        {isBody && (
          <>
            {children.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-semibold">{tr('子块', 'Child Blocks')}</div>
                {children.map(({ item, path }) => (
                  <button
                    key={path.join('.')}
                    onClick={() => setSelected(path)}
                    className="flex w-full items-center justify-between rounded-lg border border-slate-200 p-2 text-left font-mono hover:border-indigo-400 dark:border-slate-700"
                  >
                    <span>{nodeTitle(item)}</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                ))}
              </div>
            )}
            {!readOnly && (
              <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-700">
                <div className="font-semibold">{tr('添加 Nomad Schema 元素', 'Add Nomad Schema Element')}</div>
                {(rule.attributes.length > 0 || rule.blocks.length > 0) && (
                  <>
                    <Input aria-label={tr('搜索可添加元素', 'Search elements')} placeholder={tr('搜索属性或块，例如 resources / lifecycle', 'Search attribute or block, e.g. resources / lifecycle')} value={filter} onChange={(e) => setFilter(e.target.value)} />
                    <div className="flex items-end gap-2">
                      <div className="min-w-0 flex-1">
                        <Select label={tr('可添加元素', 'Available Elements')} size="sm" value={adding} onChange={(e) => setAdding(e.target.value)}>
                          <option value="">{tr('选择元素', 'Select element')}</option>
                          <optgroup label={tr('属性（每个名称仅一份）', 'Attributes (unique)')}>
                            {rule.attributes
                              .filter((item) => item.name.includes(filter))
                              .map((field) => {
                                const exists = body.nodes.some((item) => item.kind === 'attribute' && item.name === field.name);
                                return (
                                  <option key={field.name} value={`attribute:${field.name}`} disabled={exists}>
                                    {field.name}
                                    {field.required ? ' *' : ''}
                                    {exists ? tr(' · 已添加', ' · Added') : ` · ${field.kind}`}
                                  </option>
                                );
                              })}
                          </optgroup>
                          <optgroup label={tr('子块', 'Child Blocks')}>
                            {rule.blocks
                              .filter((item) => item.name.includes(filter))
                              .map((block) => {
                                const count = body.nodes.filter((item) => item.kind === 'block' && item.name === block.name).length;
                                const full =
                                  body.nodes.some((item) => item.kind === 'attribute' && item.name === block.name) ||
                                  (block.max > 0 && count >= block.max);
                                return (
                                  <option key={block.name} value={`block:${block.name}`} disabled={full}>
                                    {block.name} · {block.max === 1 ? tr('单个', 'single') : tr('可重复', 'repeatable')}
                                    {full ? tr(' · 已添加', ' · Added') : ''}
                                  </option>
                                );
                              })}
                          </optgroup>
                        </Select>
                      </div>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={
                          !adding ||
                          Boolean(
                            adding.startsWith('attribute:') &&
                              body.nodes.some((item) => item.kind === 'attribute' && `attribute:${item.name}` === adding),
                          )
                        }
                        onClick={addElement}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {tr('添加元素', 'Add Element')}
                      </Button>
                    </div>
                  </>
                )}
                {rule.map_kind ? (
                  <div className="space-y-2 rounded-lg bg-slate-50 p-2.5 dark:bg-slate-950">
                    <Input label={rule.map_kind === 'string' ? tr('新键名', 'New Key') : tr('新字段名称', 'New Field Name')} value={customName} onChange={(e) => setCustomName(e.target.value)} />
                    <Button size="sm" disabled={!customName.trim()} onClick={addCustom}>
                      <Plus className="h-3 w-3" />
                      {rule.map_kind === 'string' ? tr('添加键值', 'Add Entry') : tr('添加字段', 'Add Field')}
                    </Button>
                  </div>
                ) : (
                  <details className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-950">
                    <summary className="cursor-pointer text-slate-500">{tr('原生扩展（自定义插件或新版本字段）', 'Custom Extension (plugin or newer schema field)')}</summary>
                    <div className="mt-2 space-y-2">
                      <Input label={tr('元素名称', 'Element Name')} value={customName} onChange={(e) => setCustomName(e.target.value)} />
                      <Select label={tr('原生元素类型', 'Element Type')} size="sm" value={customKind} onChange={(e) => setCustomKind(e.target.value as 'attribute' | 'block')}>
                        <option value="attribute">{tr('属性', 'Attribute')}</option>
                        <option value="block">{tr('子块', 'Block')}</option>
                      </Select>
                      <Button size="sm" disabled={!customName.trim()} onClick={addCustom}>
                        {tr('添加原生元素', 'Add Raw Element')}
                      </Button>
                    </div>
                  </details>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );

}
