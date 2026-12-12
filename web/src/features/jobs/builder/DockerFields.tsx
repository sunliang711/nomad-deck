import { useEffect, useId, useState } from 'react';
import { Search } from 'lucide-react';
import { useI18n } from '../../../lib/i18n';
import { type HCLDocument, type NodePath } from '../../../lib/hclBuilder';
import { getAttrExpr, inspectTaskImage, listTopLevelVariables } from '../../../lib/hclVisualModel';
import { Button, Input, Select } from '../../../components/ui';
import { QUICK_DOCKER_IMAGES, DOCKER_NETWORK_MODES } from './builderConstants';
import { DockerHubImageModal, type DockerHubImageTarget } from './DockerHubImageModal';

export function DockerNetworkModeField({
  mode,
  groupUsesBridge,
  readOnly,
  onChange,
}: {
  mode: string | undefined;
  groupUsesBridge: boolean;
  readOnly: boolean;
  onChange: (mode: string | undefined) => void;
}) {
  const { tr } = useI18n();
  const [draft, setDraft] = useState<{ text: string; mode: string | undefined } | null>(null);
  // Keep the custom input open while typing through a preset or clearing the field.
  if (draft && draft.mode !== mode) setDraft(null);
  const showCustom = draft !== null || (mode !== undefined && !DOCKER_NETWORK_MODES.includes(mode));

  return (
    <>
      <Select
        label={tr('容器网络模式 (config.network_mode)', 'Container Network Mode (config.network_mode)')}
        disabled={readOnly}
        value={showCustom ? 'custom' : mode ?? 'default'}
        onChange={(event) => {
          const next = event.target.value;
          if (next === 'custom') {
            setDraft({ text: '', mode });
          } else {
            setDraft(null);
            onChange(next === 'default' ? undefined : next);
          }
        }}
      >
        <option value="default">{tr('默认（由 Nomad 决定）', 'Default (Nomad-managed)')}</option>
        {DOCKER_NETWORK_MODES.map((preset) => <option key={preset} value={preset}>{preset}</option>)}
        <option value="custom">{tr('自定义', 'Custom')}</option>
      </Select>
      {mode === 'host' && (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          {tr(
            'host 模式下，Docker 会忽略端口映射，应用直接监听宿主机端口。Nomad 的端口声明仍可用于端口预留和服务注册。',
            'In host mode, Docker ignores port mappings and the application listens directly on the host. Nomad port declarations can still be used for port reservations and service registration.',
          )}
        </p>
      )}
      {groupUsesBridge && (
        <p className="text-xs text-slate-500">{tr('任务组使用 bridge。选择「默认」可加入任务组共享网络。', 'Select Default to join the shared network of the bridge-mode task group.')}</p>
      )}
      {showCustom && (
        <Input
          label={tr('自定义 Docker 网络模式', 'Custom Docker Network Mode')}
          placeholder={tr('例：app-network', 'e.g. app-network')}
          className="font-mono"
          disabled={readOnly}
          autoFocus={draft !== null}
          value={draft?.text ?? mode ?? ''}
          onChange={(event) => {
            const text = event.target.value;
            const next = text.trim() || undefined;
            setDraft({ text, mode: next });
            onChange(next);
          }}
          onBlur={() => setDraft(null)}
        />
      )}
    </>
  );
}

export function DockerImageField({
  doc,
  expression,
  readOnly,
  onChange,
  onOpenVariable,
  onUpdateVariableDefault,
}: {
  doc: HCLDocument;
  expression: string | undefined;
  readOnly: boolean;
  onChange: (nextExpression: string) => void;
  onOpenVariable: (path: NodePath) => void;
  onUpdateVariableDefault?: (variableName: string, nextDefaultExpr: string) => void;
}) {
  const { tr } = useI18n();
  const info = inspectTaskImage(doc, expression);
  const isForcedExpression = expression !== undefined && info.literal === undefined;
  const [expressionMode, setExpressionMode] = useState(isForcedExpression);
  const [hubOpen, setHubOpen] = useState(false);

  useEffect(() => {
    if (isForcedExpression) setExpressionMode(true);
  }, [isForcedExpression]);

  const stringVariables = listTopLevelVariables(doc).filter((item) => {
    if (!item.label) return false;
    const typeExpr = (getAttrExpr(doc, item.path, 'type') || '').trim();
    return !typeExpr || typeExpr === 'string' || typeExpr === 'any';
  });

  const activeMode = expressionMode || isForcedExpression;
  const fieldId = useId();
  const hubTarget: DockerHubImageTarget = !activeMode
    ? { kind: 'literal', currentImage: info.literal }
    : info.variableName
      ? {
          kind: 'variable',
          variableName: info.variableName,
          variableDeclared: Boolean(info.variable),
          currentDefault: info.variableDefault,
        }
      : { kind: 'expression', expression: expression || '' };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={fieldId} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
          {tr('Docker 镜像 (image)', 'Docker Image (image)')}
        </label>
        {!readOnly && (
          <button
            type="button"
            onClick={() => {
              if (activeMode) {
                setExpressionMode(false);
                if (info.literal === undefined) {
                  onChange(JSON.stringify(info.variableDefault ?? ''));
                }
              } else {
                setExpressionMode(true);
              }
            }}
            className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
          >
            {activeMode ? tr('切换为文本输入', 'Switch to literal input') : tr('使用 HCL 表达式', 'Use HCL expression')}
          </button>
        )}
      </div>

      {activeMode ? (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <Input
              id={fieldId}
              data-builder-field="image"
              className="font-mono"
              disabled={readOnly}
              value={expression ?? ''}
              placeholder={tr('例：var.image', 'e.g. var.image')}
              onChange={(e) => onChange(e.target.value)}
            />
          </div>
          {!readOnly && (
            <Button size="sm" onClick={() => setHubOpen(true)} className="mt-0.5">
              <Search className="h-3.5 w-3.5" />
              <span>{tr('浏览 Docker Hub', 'Browse Docker Hub')}</span>
            </Button>
          )}
        </div>
      ) : (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <Input
              id={fieldId}
              data-builder-field="image"
              disabled={readOnly}
              value={info.literal ?? ''}
              placeholder={tr('例：nginx:alpine 或 postgres:17-bookworm', 'e.g. nginx:alpine or postgres:17-bookworm')}
              onChange={(e) => onChange(JSON.stringify(e.target.value))}
            />
          </div>
          {!readOnly && (
            <Button size="sm" onClick={() => setHubOpen(true)} className="mt-0.5">
              <Search className="h-3.5 w-3.5" />
              <span>{tr('浏览 Docker Hub', 'Browse Docker Hub')}</span>
            </Button>
          )}
        </div>
      )}

      {activeMode && info.variableName && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          {info.variable ? (
            <>
              <span className="text-slate-500 dark:text-slate-400">
                {info.variableDefault !== undefined
                  ? tr(`引用变量 var.${info.variableName}（默认值：${info.variableDefault}）`, `References var.${info.variableName} (default: ${info.variableDefault})`)
                  : tr(`引用变量 var.${info.variableName}（无默认值，部署时需传入）`, `References var.${info.variableName} (no default; must be supplied at deploy time)`)}
              </span>
              <button
                type="button"
                onClick={() => onOpenVariable(info.variable!.path)}
                className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
              >
                {tr('查看变量', 'Open variable')}
              </button>
            </>
          ) : (
            <span className="text-amber-600 dark:text-amber-400">
              {tr(`当前引用 var.${info.variableName}，但文档中尚未声明该 variable`, `References var.${info.variableName}, which is not declared in this document yet`)}
            </span>
          )}
        </div>
      )}

      {!readOnly && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-400">{tr('常用镜像：', 'Popular images:')}</span>
            {QUICK_DOCKER_IMAGES.map((img) => (
              <button
                key={img}
                type="button"
                onClick={() => {
                  setExpressionMode(false);
                  onChange(JSON.stringify(img));
                }}
                className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-600 hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              >
                {img}
              </button>
            ))}
          </div>
          {stringVariables.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-400">{tr('引用变量：', 'Variables:')}</span>
              {stringVariables.map((v) => {
                const refExpr = `var.${v.label}`;
                const active = activeMode && expression?.trim() === refExpr;
                return (
                  <button
                    key={v.path.join('.')}
                    type="button"
                    onClick={() => {
                      setExpressionMode(true);
                      onChange(refExpr);
                    }}
                    className={`rounded-md border px-2 py-0.5 font-mono text-[11px] transition ${
                      active
                        ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/20 dark:text-indigo-200'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    {refExpr}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <DockerHubImageModal
        open={hubOpen}
        target={hubTarget}
        onClose={() => setHubOpen(false)}
        onUseLiteral={(image) => {
          setExpressionMode(false);
          onChange(JSON.stringify(image));
        }}
        onUpdateVariableDefault={
          onUpdateVariableDefault
            ? (varName, image) => onUpdateVariableDefault(varName, JSON.stringify(image))
            : undefined
        }
      />
    </div>
  );
}