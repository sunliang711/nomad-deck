import { useState, type ReactNode } from 'react';
import { Copy, Search, SlidersHorizontal, Trash2 } from 'lucide-react';
import { duplicateBlock, nodeAt, type NodePath } from '../../../lib/hclBuilder';
import { defaultExprForVariableType, findJobPath, getAttrExpr, isVariableUsedAsDockerImage, parseLiteralBool, parseLiteralNumber, parseLiteralString, removeNodeAtPath, setAttrExpr, setBlockLabel, VARIABLE_TYPE_PRESETS } from '../../../lib/hclVisualModel';
import { Button, Input, Select } from '../../../components/ui';
import { useI18n } from '../../../lib/i18n';
import { DraftNumberInput } from './ValueEditors';
import { DockerHubImageModal } from './DockerHubImageModal';
import { SectionBox } from './SectionBox';
import { type BuilderContext } from './builderContext';

function VariableStringDefaultInput({
  value,
  readOnly,
  allowDockerHub,
  onChange,
}: {
  value: string;
  readOnly: boolean;
  allowDockerHub: boolean;
  onChange: (nextValue: string) => void;
}) {
  const { tr } = useI18n();
  const [hubOpen, setHubOpen] = useState(false);

  if (!allowDockerHub) {
    return (
      <Input
        label={tr('默认字符串值', 'Default String')}
        disabled={readOnly}
        value={value}
        placeholder={tr('默认：""', 'Default: ""')}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Input
            label={tr('默认字符串值', 'Default String')}
            disabled={readOnly}
            value={value}
            placeholder={tr('默认：""', 'Default: ""')}
            onChange={(e) => onChange(e.target.value)}
          />
        </div>
        {!readOnly && (
          <Button size="sm" onClick={() => setHubOpen(true)} className="mb-0.5">
            <Search className="h-3.5 w-3.5" />
            <span>{tr('浏览 Docker Hub', 'Browse Docker Hub')}</span>
          </Button>
        )}
      </div>
      <DockerHubImageModal
        open={hubOpen}
        target={{ kind: 'literal', currentImage: value }}
        onClose={() => setHubOpen(false)}
        onUseLiteral={(image) => onChange(image)}
      />
    </div>
  );
}

/** Form for a top-level variable block. Called inline by the builder, not rendered as a component. */
export function renderVariableForm(b: BuilderContext, vPath: NodePath): ReactNode {
  const { document, schema, setError, filter, commit, variables, readOnly, tr, jumpToTreePath } = b;
  const varNode = nodeAt(document, vPath);
  if (!varNode) return null;
  const varName = varNode.labels?.[0] || '';
  const typeExpr = getAttrExpr(document, vPath, 'type');
  const trimmedType = (typeExpr || '').trim();
  const isPresetType = trimmedType === '' || (VARIABLE_TYPE_PRESETS as readonly string[]).includes(trimmedType);
  const defaultExpr = getAttrExpr(document, vPath, 'default');
  const hasDefault = defaultExpr !== undefined;
  const descExpr = getAttrExpr(document, vPath, 'description');
  const descVal = parseLiteralString(descExpr);
  const descIsDynamic = Boolean(descExpr !== undefined && descVal === undefined);
  const dupVarCount = variables.filter((v) => v.label === varName).length;
  const invalidVarName = !varName.trim() || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(varName.trim());
  const varHasHyphen = /^[A-Za-z_][A-Za-z0-9_-]*$/.test(varName) && varName.includes('-');
  const unhandledNodes = (varNode.body?.nodes || []).filter(
    (n) => !(n.kind === 'attribute' && (n.name === 'type' || n.name === 'default' || n.name === 'description')),
  );

  const boolDefault = parseLiteralBool(defaultExpr);
  const numDefault = parseLiteralNumber(defaultExpr);
  const strDefault = parseLiteralString(defaultExpr);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          <span className="rounded-lg bg-violet-50 p-1.5 text-violet-600 dark:bg-violet-500/15 dark:text-violet-300">
            <SlidersHorizontal className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {tr('输入变量：', 'Variable: ')}{varName || tr('未命名变量', 'Unnamed Variable')}
            </div>
            <div className="text-[11px] text-slate-500 font-mono truncate">
              {varHasHyphen
                ? `var[${JSON.stringify(varName)}]`
                : `var.${varName || '<name>'}`}
            </div>
          </div>
        </div>
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              title={tr('复制当前变量', 'Duplicate variable')}
              onClick={() => {
                try {
                  const next = duplicateBlock(document, vPath, schema);
                  commit(next.document, next.path);
                } catch (ex: any) {
                  setError(ex.message);
                }
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              <span>{tr('复制', 'Duplicate')}</span>
            </Button>
            <Button
              size="sm"
              variant="danger-outline"
              onClick={() => {
                const nextDoc = removeNodeAtPath(document, vPath);
                commit(nextDoc, findJobPath(nextDoc) || []);
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{tr('删除', 'Delete')}</span>
            </Button>
          </div>
        )}
      </div>

      <SectionBox icon={<SlidersHorizontal className="h-4 w-4" />} title={tr('变量声明 (variable)', 'Variable Declaration (variable)')}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Input
              label={tr('变量名称', 'Variable Name')}
              disabled={readOnly}
              value={varName}
              placeholder={tr('例：image_tag', 'e.g. image_tag')}
              onChange={(e) => commit(setBlockLabel(document, vPath, e.target.value))}
            />
            {dupVarCount > 1 ? (
              <p className="text-[11px] text-rose-600 dark:text-rose-400">
                {tr('变量名称重复，同文档内必须唯一', 'Duplicate variable name; must be unique in the document')}
              </p>
            ) : invalidVarName ? (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                {tr('需以字母或下划线开头，仅支持字母、数字、下划线或连字符', 'Must start with a letter or underscore; only letters, digits, _ or - allowed')}
              </p>
            ) : varHasHyphen ? (
              <p className="text-[11px] text-slate-500">
                {tr(`含连字符时在表达式中需写成 var["${varName}"]，建议用下划线`, `Contains hyphen — reference as var["${varName}"]; underscores recommended`)}
              </p>
            ) : (
              <p className="text-[11px] text-slate-400">
                {tr(`可在任务配置中通过 var.${varName} 引用（需用表达式或模板插值）`, `Reference in HCL expressions as var.${varName}`)}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Select
              label={tr('变量类型 (type)', 'Type Constraint (type)')}
              size="sm"
              disabled={readOnly}
              value={isPresetType ? trimmedType : '__custom__'}
              onChange={(e) => {
                const nextType = e.target.value;
                if (nextType === '') {
                  commit(setAttrExpr(document, vPath, 'type', null));
                } else if (nextType === '__custom__') {
                  if (isPresetType) commit(setAttrExpr(document, vPath, 'type', 'object({})'));
                } else {
                  commit(setAttrExpr(document, vPath, 'type', nextType));
                }
              }}
            >
              <option value="">{tr('未指定（默认推断 / any）', 'Unspecified (inferred / any)')}</option>
              {VARIABLE_TYPE_PRESETS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
              <option value="__custom__">{tr('自定义 HCL 类型表达式', 'Custom HCL type expression')}</option>
            </Select>
            {!isPresetType && (
              <Input
                label={tr('自定义类型表达式', 'Custom Type Expression')}
                disabled={readOnly}
                value={typeExpr || ''}
                placeholder={tr('例：object({ host = string, port = number })', 'e.g. object({ host = string, port = number })')}
                onChange={(e) => commit(setAttrExpr(document, vPath, 'type', e.target.value.trim() ? e.target.value : null))}
              />
            )}
          </div>
        </div>

        <div className="space-y-2 rounded-lg border border-slate-200/80 bg-slate-50/50 p-3 dark:border-slate-800 dark:bg-slate-950/30">
          <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              disabled={readOnly}
              checked={hasDefault}
              onChange={(e) =>
                commit(
                  setAttrExpr(
                    document,
                    vPath,
                    'default',
                    e.target.checked ? defaultExprForVariableType(trimmedType) : null,
                  ),
                )
              }
            />
            <span>{tr('提供默认值 (default)', 'Provide default value (default)')}</span>
            <span className="text-[11px] font-normal text-slate-400">
              {tr('不勾选则部署时必须传入该变量', 'Unchecked makes this variable required at plan/submit time')}
            </span>
          </label>

          {hasDefault && (
            trimmedType === 'bool' && boolDefault !== undefined ? (
              <Select
                label={tr('默认布尔值', 'Default Boolean')}
                size="sm"
                disabled={readOnly}
                value={boolDefault ? 'true' : 'false'}
                onChange={(e) => commit(setAttrExpr(document, vPath, 'default', e.target.value))}
              >
                <option value="true">true</option>
                <option value="false">false</option>
              </Select>
            ) : trimmedType === 'number' && numDefault !== undefined ? (
              <DraftNumberInput
                label={tr('默认数值', 'Default Number')}
                disabled={readOnly}
                value={numDefault}
                onCommit={(parsed) => commit(setAttrExpr(document, vPath, 'default', String(parsed)))}
              />
            ) : (!trimmedType || trimmedType === 'string' || trimmedType === 'any') && strDefault !== undefined ? (
              <VariableStringDefaultInput
                value={strDefault}
                readOnly={readOnly}
                allowDockerHub={isVariableUsedAsDockerImage(document, varName) || /(^|_)image$/i.test(varName)}
                onChange={(nextValue) => commit(setAttrExpr(document, vPath, 'default', JSON.stringify(nextValue)))}
              />
            ) : (
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {tr('默认值 HCL 表达式', 'Default HCL Expression')}
                  </span>
                  <button
                    type="button"
                    onClick={() => jumpToTreePath(vPath)}
                    className="text-[11px] text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    {tr('在结构树编辑', 'Edit in AST Tree')}
                  </button>
                </div>
                <input
                  type="text"
                  disabled={readOnly}
                  value={defaultExpr}
                  placeholder={defaultExprForVariableType(trimmedType)}
                  onChange={(e) => commit(setAttrExpr(document, vPath, 'default', e.target.value))}
                  className="w-full rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <p className="text-[11px] text-slate-400">
                  {tr('使用原生 HCL 表达式语法，例如 ["a", "b"]、{ env = "prod" } 或 123', 'Uses native HCL expression syntax, e.g. ["a", "b"], { env = "prod" }, or 123')}
                </p>
              </div>
            )
          )}
        </div>

        {descIsDynamic ? (
          <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-800">
            <span className="text-slate-500">{tr('说明 (description) 当前使用动态表达式', 'Description uses a dynamic HCL expression')}</span>
            <button
              type="button"
              onClick={() => jumpToTreePath(vPath)}
              className="text-[11px] text-indigo-600 hover:underline dark:text-indigo-400"
            >
              {tr('结构树查看', 'Open AST Tree')}
            </button>
          </div>
        ) : (
          <Input
            label={tr('变量说明 (description，可选)', 'Description (optional)')}
            disabled={readOnly}
            value={descVal ?? ''}
            placeholder={tr('例：容器镜像版本标签', 'e.g. Container image version tag')}
            onChange={(e) => commit(setAttrExpr(document, vPath, 'description', e.target.value ? JSON.stringify(e.target.value) : null))}
          />
        )}

        {unhandledNodes.length > 0 && (
          <div className="flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
            <span>
              {tr(
                `该变量还包含 ${unhandledNodes.length} 个扩展属性/块（如 validation）`,
                `Contains ${unhandledNodes.length} additional attribute(s)/block(s) (e.g. validation)`,
              )}
            </span>
            <button
              type="button"
              onClick={() => jumpToTreePath(vPath)}
              className="font-medium underline"
            >
              {tr('在结构树编辑', 'Edit in AST Tree')}
            </button>
          </div>
        )}
      </SectionBox>
    </div>
  );

}
