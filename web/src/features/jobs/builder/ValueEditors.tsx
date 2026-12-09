import { useEffect, useId, useState } from 'react';
import { ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useI18n } from '../../../lib/i18n';
import { type AttributeRule, type HCLNode } from '../../../lib/hclBuilder';
import { Button, Input, Select, Switch } from '../../../components/ui';
import { CodeEditor } from '../../../components/CodeEditor';
import { literalValue } from './builderConstants';

export function ValueEditor({
  node,
  field,
  choices,
  disabled,
  onChange,
}: {
  node: HCLNode;
  field: AttributeRule;
  choices: string[];
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { tr } = useI18n();
  const expression = node.expression || '';
  const literal = literalValue(expression, field.kind);
  const [native, setNative] = useState(field.kind === 'expression' || literal === undefined);
  const raw = native || literal === undefined;
  const inputId = useId();
  const listId = `${inputId}-values`;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label className="font-mono font-semibold" htmlFor={inputId}>
          {node.name}
          {field.required ? ' *' : ''}
        </label>
        {field.kind !== 'expression' && (
          <Button size="sm" type="button" disabled={disabled || (raw && literal === undefined)} onClick={() => setNative(!raw)}>
            {raw ? tr('切换为值输入', 'Switch to value input') : tr('使用 HCL 表达式', 'Use HCL expression')}
          </Button>
        )}
      </div>
      {raw ? (
        <div className="space-y-1">
          <CodeEditor
            label={node.name}
            value={expression}
            onChange={onChange}
            textarea={{
              id: inputId,
              rows: node.name === 'data' ? 8 : 3,
              disabled,
              spellCheck: false,
              className: 'w-full rounded-lg border border-slate-300 bg-white p-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950',
            }}
          />
          <div className="text-[11px] text-slate-500">{tr('原生 HCL 表达式，例如 var.cpu、["http"] 或模板 heredoc。', 'Raw HCL expression, e.g. var.cpu, ["http"], or heredoc template.')}</div>
        </div>
      ) : field.kind === 'bool' ? (
        <Select id={inputId} aria-label={node.name} size="sm" disabled={disabled} value={expression} onChange={(e) => onChange(e.target.value)}>
          <option value="true">true</option>
          <option value="false">false</option>
        </Select>
      ) : field.kind === 'list' ? (
        <div className="space-y-1.5">
          {(literal as string[]).map((value, i) => (
            <div key={i} className="flex items-center gap-1">
              <input
                aria-label={tr(`${node.name} 第 ${i + 1} 项`, `${node.name} item ${i + 1}`)}
                list={choices.length ? listId : undefined}
                disabled={disabled}
                value={value}
                onChange={(e) =>
                  onChange(JSON.stringify((literal as string[]).map((item, index) => (index === i ? e.target.value : item))))
                }
                className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <Button
                size="sm"
                aria-label={tr(`上移 ${node.name} 第 ${i + 1} 项`, `Move up ${node.name} item ${i + 1}`)}
                disabled={disabled || i === 0}
                onClick={() => {
                  const next = [...(literal as string[])];
                  [next[i - 1], next[i]] = [next[i], next[i - 1]];
                  onChange(JSON.stringify(next));
                }}
              >
                <ArrowUp className="h-3 w-3" />
              </Button>
              <Button
                size="sm"
                aria-label={tr(`删除 ${node.name} 第 ${i + 1} 项`, `Delete ${node.name} item ${i + 1}`)}
                disabled={disabled}
                onClick={() => onChange(JSON.stringify((literal as string[]).filter((_, index) => index !== i)))}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          ))}
          <Button size="sm" disabled={disabled} onClick={() => onChange(JSON.stringify([...(literal as string[]), '']))}>
            <Plus className="h-3 w-3" />
            {tr(`添加 ${node.name} 项`, `Add ${node.name} item`)}
          </Button>
        </div>
      ) : node.name === 'data' ? (
        <CodeEditor
          label={node.name}
          value={String(literal)}
          onChange={(value) => onChange(JSON.stringify(value))}
          textarea={{
            id: inputId,
            rows: 8,
            disabled,
            spellCheck: false,
            className: 'w-full rounded-lg border border-slate-300 bg-white p-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950',
          }}
        />
      ) : (
        <input
          id={inputId}
          aria-label={node.name}
          type={field.kind === 'number' ? 'number' : 'text'}
          list={choices.length ? listId : undefined}
          disabled={disabled}
          value={String(literal)}
          onChange={(e) => onChange(field.kind === 'number' ? e.target.value : JSON.stringify(e.target.value))}
          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
        />
      )}
      {choices.length > 0 && <datalist id={listId}>{choices.map((value) => <option key={value} value={value} />)}</datalist>}
    </div>
  );
}

export function StringListEditor({
  label,
  hint,
  items,
  placeholder,
  disabled,
  onChange,
  onRemove,
}: {
  label: string;
  hint?: string;
  items: string[];
  placeholder?: string;
  disabled: boolean;
  onChange: (next: string[]) => void;
  onRemove?: (index: number) => void;
}) {
  const { tr } = useI18n();
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">{label}</span>
        {!disabled && (
          <button
            type="button"
            onClick={() => onChange([...items, ''])}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
          >
            <Plus className="h-3 w-3" />
            {tr('添加一项', 'Add Item')}
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 px-3 py-2 text-[11px] text-slate-400 dark:border-slate-700">
          {hint || tr('暂未配置', 'Not configured')}
        </div>
      ) : (
        <div className="space-y-1.5">
          {items.map((item, idx) => (
            <div key={idx} className="flex items-center gap-1.5">
              <input
                type="text"
                disabled={disabled}
                value={item}
                placeholder={placeholder}
                onChange={(e) => onChange(items.map((v, i) => (i === idx ? e.target.value : v)))}
                className="min-w-0 flex-1 rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              {!disabled && (
                <button
                  type="button"
                  aria-label={tr(`删除第 ${idx + 1} 项`, `Delete item ${idx + 1}`)}
                  onClick={() => onRemove ? onRemove(idx) : onChange(items.filter((_, i) => i !== idx))}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function DraftNumberInput({
  label,
  value,
  disabled,
  onCommit,
}: {
  label: string;
  value: number;
  disabled: boolean;
  onCommit: (next: number) => void;
}) {
  const [draft, setDraft] = useState(() => String(value));
  useEffect(() => {
    setDraft(String(value));
  }, [value]);
  return (
    <Input
      label={label}
      type="number"
      step="any"
      disabled={disabled}
      value={draft}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const trimmed = raw.trim();
        if (!trimmed) return;
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) onCommit(parsed);
      }}
      onBlur={() => {
        const trimmed = draft.trim();
        const parsed = Number(trimmed);
        if (!trimmed || !Number.isFinite(parsed)) setDraft(String(value));
      }}
    />
  );
}