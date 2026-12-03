import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type TextareaHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { Annotation, Compartment, EditorState, Prec, RangeSetBuilder } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  drawSelection,
  highlightActiveLine,
  keymap,
  lineNumbers,
  placeholder as editorPlaceholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentLess } from '@codemirror/commands';
import { Vim, getCM, vim } from '@replit/codemirror-vim';
import { HelpCircle, Keyboard } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { editorIndentation, indentTextarea, insertEditorTab, loadEditorTabMode, saveEditorTabMode, subscribeEditorTabMode, type EditorTabMode } from '../lib/editorIndentation';
import {
  loadVimPreference,
  resolvePhysicalKeyForVim,
  resolveVimMode,
  saveVimPreference,
  subscribeVimPreference,
  VIM_CHEATSHEET,
  vimModeBadgeMeta,
  type VimModeState,
} from '../lib/vimMode';
import { Badge } from './UI';

const vimSaveHandlers = new WeakMap<EditorView, () => void>();
const externalValueChange = Annotation.define<boolean>();
let vimExRegistered = false;

function ensureVimExCommands() {
  if (vimExRegistered) return;
  vimExRegistered = true;
  Vim.defineEx('write', 'w', (cm) => {
    const view = cm.cm6;
    const handler = view ? vimSaveHandlers.get(view) : undefined;
    if (handler) handler();
  });
}

const visualLineDeco = Decoration.line({ class: 'cm-vim-visual-line' });

// 为 Visual Line（V）模式补齐整行高亮（包含空行与单行选中）。
const vimVisualLinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet = Decoration.none;

    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }

    update(update: ViewUpdate) {
      this.decorations = this.build(update.view);
    }

    build(view: EditorView): DecorationSet {
      const cm = getCM(view) as any;
      const vimState = cm?.state?.vim;
      if (!vimState?.visualMode || !vimState.visualLine || !vimState.sel) {
        return Decoration.none;
      }
      const doc = view.state.doc;
      const startLine = Math.max(1, Math.min(vimState.sel.anchor.line, vimState.sel.head.line) + 1);
      const endLine = Math.min(doc.lines, Math.max(vimState.sel.anchor.line, vimState.sel.head.line) + 1);
      const builder = new RangeSetBuilder<Decoration>();
      for (let lineNo = startLine; lineNo <= endLine; lineNo++) {
        const from = doc.line(lineNo).from;
        builder.add(from, from, visualLineDeco);
      }
      return builder.finish();
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// 在 Normal / Visual 模式下，若中文输入法把按键吞成 Process / 组合态（例如 Shift+V），
// 直接按物理键位转交 Vim 处理，避免无法触发 V 或组合提交后二次切换退出 Visual Line。
const vimImeNormalModeExtension = Prec.highest([
  EditorView.domEventHandlers({
    keydown(event, view) {
      const cm = getCM(view) as any;
      const vimState = cm?.state?.vim;
      const vimPlugin = cm?.state?.vimPlugin;
      if (!vimState || !vimPlugin || vimState.insertMode || cm.state.dialog) return false;
      if (event.metaKey) return false;
      const isImeEvent = event.key === 'Process' || event.key === 'Unidentified' || event.isComposing;
      if (!isImeEvent) return false;
      const resolvedKey = resolvePhysicalKeyForVim(event.code, event.shiftKey);
      if (!resolvedKey) return false;
      vimPlugin.useNextTextInput = false;
      const syntheticEvent = {
        key: resolvedKey,
        code: event.code,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        preventDefault: () => event.preventDefault(),
        stopPropagation: () => event.stopPropagation(),
      };
      event.preventDefault();
      event.stopPropagation();
      vimPlugin.handleKey(syntheticEvent, view);
      return true;
    },
  }),
  EditorView.inputHandler.of((view) => {
    const cm = getCM(view) as any;
    const vimState = cm?.state?.vim;
    const vimPlugin = cm?.state?.vimPlugin;
    if (vimState && !vimState.insertMode && !cm.state.dialog && !cm.curOp?.isVimOp && !vimPlugin?.useNextTextInput) {
      // 阻止已被物理键位拦截的残留 IME 文本写入文档或二次触发 Vim 按键。
      return true;
    }
    return false;
  }),
]);

function buildVimExtensions(enabled: boolean) {
  return enabled ? [
    // Visual Block needs a separate selection or insertion cursor on each row.
    EditorState.allowMultipleSelections.of(true),
    vimImeNormalModeExtension,
    vim({ status: true }),
    vimVisualLinePlugin,
  ] : [];
}

function VimShortcutHelp() {
  const { tr, locale } = useI18n();
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const open = position !== null;

  const show = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const margin = 8;
    const width = Math.min(640, window.innerWidth - margin * 2);
    const above = rect.top - margin;
    const below = window.innerHeight - rect.bottom - margin;
    const opensUp = below < 340 && above > below;
    setPosition({
      width,
      left: Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin)),
      top: opensUp ? rect.top : rect.bottom,
      maxHeight: Math.min(440, opensUp ? above : below),
      transform: opensUp ? 'translateY(-100%)' : undefined,
    });
  };

  useEffect(() => {
    if (!open) return;
    const close = () => setPosition(null);
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(triggerRef.current)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.target === triggerRef.current) event.stopPropagation();
      close();
    };
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  return (
    <div onMouseEnter={show} onMouseLeave={() => setPosition(null)}>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onFocus={show}
        onBlur={() => setPosition(null)}
        onClick={show}
        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800"
      >
        <HelpCircle className="h-3.5 w-3.5" />
        <span>{tr('Vim 快捷键', 'Vim Shortcuts')}</span>
      </button>
      {position && createPortal(
        <div
          id={panelId}
          role="region"
          aria-label={tr('Vim 快捷键速查', 'Vim shortcut reference')}
          style={position}
          className="fixed z-[100] grid grid-cols-1 gap-3 overflow-y-auto overscroll-contain rounded-lg border border-slate-200/80 bg-white p-3 text-[11px] shadow-lg sm:grid-cols-2 dark:border-slate-800 dark:bg-slate-950"
        >
          {VIM_CHEATSHEET.map((group) => (
            <div key={group.titleEn} className="space-y-1.5">
              <div className="font-semibold text-slate-700 dark:text-slate-200">
                {locale === 'en' ? group.titleEn : group.titleZh}
              </div>
              <ul className="space-y-1">
                {group.items.map((item) => (
                  <li key={item.keys} className="flex items-start gap-2 text-slate-600 dark:text-slate-400">
                    <code className="shrink-0 rounded bg-slate-100 px-1 py-0.5 font-mono text-[10px] text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                      {item.keys}
                    </code>
                    <span className="leading-4">{locale === 'en' ? item.descEn : item.descZh}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}

export function CodeEditor({
  value,
  onChange,
  readOnly = false,
  height = '340px',
  label,
  textarea,
  allowVim = !readOnly && !textarea?.disabled,
  vimMode,
  onVimModeChange,
  onVimSave,
}: {
  value: string;
  onChange?: (val: string) => void;
  readOnly?: boolean;
  height?: string;
  label?: string;
  textarea?: Pick<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id' | 'rows' | 'required' | 'disabled' | 'placeholder' | 'spellCheck' | 'className'>;
  allowVim?: boolean;
  vimMode?: boolean;
  onVimModeChange?: (mode: VimModeState) => void;
  onVimSave?: () => void;
}) {
  const { tr } = useI18n();
  const resolvedLabel = label ?? tr('代码编辑器', 'Code editor');
  const [internalVimEnabled, setInternalVimEnabled] = useState<boolean>(() => (allowVim ? loadVimPreference() : false));
  const [internalVimState, setInternalVimState] = useState<VimModeState>('normal');
  const [tabMode, setTabMode] = useState<EditorTabMode>(loadEditorTabMode);

  useEffect(() => subscribeEditorTabMode(setTabMode), []);

  useEffect(() => {
    if (!allowVim) return;
    setInternalVimEnabled(loadVimPreference());
    return subscribeVimPreference((enabled) => {
      setInternalVimEnabled(enabled);
    });
  }, [allowVim]);

  const effectiveVimMode = allowVim && (vimMode ?? internalVimEnabled);
  const useNativeTextarea = Boolean(textarea && !effectiveVimMode);
  const { id, rows, required, placeholder, spellCheck } = textarea ?? {};
  const editorHeight = rows ? `calc(${rows} * 1.5em + 48px)` : height;
  const wrapLines = Boolean(textarea);

  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const focusOnVimToggle = useRef(false);
  const vimCompartmentRef = useRef(new Compartment());
  const indentationCompartmentRef = useRef(new Compartment());
  const tabModeRef = useRef(tabMode);
  tabModeRef.current = tabMode;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onVimModeChangeRef = useRef(onVimModeChange);
  onVimModeChangeRef.current = onVimModeChange;
  const onVimSaveRef = useRef(onVimSave);
  onVimSaveRef.current = onVimSave;
  const vimModeRef = useRef(effectiveVimMode);
  vimModeRef.current = effectiveVimMode;
  const appliedVimRef = useRef<boolean | null>(null);
  const { theme } = useTheme();

  useEffect(() => {
    if (!hostRef.current) return;
    ensureVimExCommands();
    const isDark = theme === 'dark';
    const editorTheme = EditorView.theme(
      {
        '&': {
          height: editorHeight,
          fontSize: '13px',
          backgroundColor: isDark ? '#020617' : '#f8faff',
          color: isDark ? '#e2e8f0' : '#0f172a',
          borderRadius: '0.75rem',
          border: isDark ? '1px solid #1e293b' : '1px solid #dce3ee',
          overflow: 'hidden',
        },
        '.cm-scroller': {
          overflow: 'auto',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        },
        '.cm-content': {
          padding: '10px 0',
        },
        '.cm-gutters': {
          backgroundColor: isDark ? '#0b1222' : '#f1f5f9',
          color: '#64748b',
          borderRight: isDark ? '1px solid #1e293b' : '1px solid #e2e8f0',
          paddingRight: '4px',
        },
        '.cm-activeLine': {
          backgroundColor: isDark ? 'rgba(99, 102, 241, 0.08)' : 'rgba(99, 102, 241, 0.06)',
        },
        '.cm-vim-visual-line': {
          backgroundColor: isDark ? 'rgba(99, 102, 241, 0.34) !important' : 'rgba(99, 102, 241, 0.22) !important',
        },
        '.cm-selectionBackground': {
          backgroundColor: isDark ? 'rgba(99, 102, 241, 0.35) !important' : 'rgba(99, 102, 241, 0.22) !important',
        },
        '&.cm-focused .cm-selectionBackground': {
          backgroundColor: isDark ? 'rgba(99, 102, 241, 0.42) !important' : 'rgba(99, 102, 241, 0.28) !important',
        },
        '.cm-fat-cursor': {
          backgroundColor: isDark ? 'rgba(129, 140, 248, 0.78) !important' : 'rgba(79, 70, 229, 0.75) !important',
          color: '#ffffff !important',
        },
        '&:not(.cm-focused) .cm-fat-cursor': {
          backgroundColor: 'transparent !important',
          outline: isDark ? '1px solid rgba(129, 140, 248, 0.75)' : '1px solid rgba(79, 70, 229, 0.7)',
          color: 'inherit !important',
        },
        '.cm-vim-panel': {
          padding: '4px 10px',
          fontSize: '12px',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          backgroundColor: isDark ? '#0f172a' : '#f1f5f9',
          color: isDark ? '#cbd5e1' : '#334155',
          borderTop: isDark ? '1px solid #1e293b' : '1px solid #dce3ee',
          alignItems: 'center',
          gap: '6px',
        },
        '.cm-vim-panel input': {
          color: isDark ? '#f8fafc' : '#0f172a',
          fontFamily: 'inherit',
          fontSize: '12px',
          flex: '1',
        },
        '.cm-searchMatch': {
          backgroundColor: isDark ? 'rgba(250, 204, 21, 0.28)' : 'rgba(250, 204, 21, 0.45)',
          borderRadius: '2px',
        },
        '.cm-searchMatch-selected': {
          backgroundColor: isDark ? 'rgba(251, 146, 60, 0.5)' : 'rgba(251, 146, 60, 0.55)',
        },
      },
      { dark: isDark },
    );

    const state = EditorState.create({
      doc: value,
      extensions: [
        indentationCompartmentRef.current.of(editorIndentation(tabModeRef.current)),
        // 编辑区优先处理 Tab，避免弹窗焦点管理或 Vim 默认映射抢走缩进。
        Prec.highest(EditorView.domEventHandlers({
          keydown(event, view) {
            if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey || view.state.readOnly
              || !view.contentDOM.contains(event.target as Node)) return false;
            const vimState = (getCM(view) as any)?.state?.vim;
            if (vimState && !vimState.insertMode && !vimState.visualMode) return false;
            event.preventDefault();
            event.stopPropagation();
            return (event.shiftKey ? indentLess : insertEditorTab)(view);
          },
        })),
        vimCompartmentRef.current.of(buildVimExtensions(vimModeRef.current)),
        lineNumbers(),
        drawSelection(),
        highlightActiveLine(),
        history(),
        keymap.of([{ key: 'Tab', run: (view) => !view.state.readOnly, shift: (view) => !view.state.readOnly }, ...defaultKeymap, ...historyKeymap]),
        editorTheme,
        ...(wrapLines ? [EditorView.lineWrapping] : []),
        ...(placeholder ? [editorPlaceholder(placeholder)] : []),
        EditorState.readOnly.of(readOnly),
        EditorView.contentAttributes.of({
          'aria-label': resolvedLabel,
          ...(!readOnly ? { 'data-editor-input': '' } : {}),
          ...(id ? { id } : {}),
          ...(required ? { 'aria-required': 'true' } : {}),
          ...(spellCheck !== undefined ? { spellcheck: String(spellCheck) } : {}),
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !update.transactions.some((tr) => tr.annotation(externalValueChange))) {
            onChangeRef.current?.(update.state.doc.toString());
          }
        }),
      ],
    });
    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    appliedVimRef.current = vimModeRef.current;
    vimSaveHandlers.set(view, () => onVimSaveRef.current?.());

    return () => {
      vimSaveHandlers.delete(view);
      appliedVimRef.current = null;
      view.destroy();
      viewRef.current = null;
    };
  }, [readOnly, editorHeight, theme, resolvedLabel, useNativeTextarea, wrapLines, id, required, placeholder, spellCheck]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: indentationCompartmentRef.current.reconfigure(editorIndentation(tabMode)) });
  }, [tabMode]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (appliedVimRef.current !== effectiveVimMode) {
      view.dispatch({
        effects: vimCompartmentRef.current.reconfigure(buildVimExtensions(effectiveVimMode)),
      });
      appliedVimRef.current = effectiveVimMode;
    }
    if (effectiveVimMode && focusOnVimToggle.current) {
      focusOnVimToggle.current = false;
      view.focus();
    }
    const notify = (mode: VimModeState) => {
      setInternalVimState(mode);
      onVimModeChangeRef.current?.(mode);
    };
    if (!effectiveVimMode) {
      notify('normal');
      return;
    }
    const cm = getCM(view);
    if (!cm) return;
    const handleModeChange = (event: { mode?: string; subMode?: string }) => {
      notify(resolveVimMode(event.mode, event.subMode));
    };
    cm.on('vim-mode-change', handleModeChange);
    notify(resolveVimMode(cm.state?.vim?.mode));
    return () => {
      cm.off('vim-mode-change', handleModeChange);
    };
  }, [effectiveVimMode, readOnly, editorHeight, theme, resolvedLabel, useNativeTextarea, wrapLines, id, required, placeholder, spellCheck]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur !== value) {
      view.dispatch({
        changes: { from: 0, to: cur.length, insert: value },
        annotations: externalValueChange.of(true),
      });
    }
  }, [value]);

  const onTextareaKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey || readOnly || textarea?.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    const input = event.currentTarget;
    const next = indentTextarea(input.value, input.selectionStart, input.selectionEnd, tabMode, event.shiftKey);
    onChange?.(next.value);
    input.value = next.value;
    input.setSelectionRange(next.start, next.end);
  };

  const editor = useNativeTextarea ? (
    <textarea {...textarea} data-editor-input={!readOnly && !textarea?.disabled ? '' : undefined} aria-label={resolvedLabel} readOnly={readOnly} value={value} onChange={(event) => onChange?.(event.target.value)} onKeyDown={onTextareaKeyDown} />
  ) : (
    <div ref={hostRef} className="w-full" data-vim-editor={effectiveVimMode ? '' : undefined} />
  );

  if (!allowVim) return editor;

  const modeMeta = vimModeBadgeMeta(internalVimState);

  return (
    <div className="w-full space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/80 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900/60">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={effectiveVimMode}
            onClick={() => {
              const next = !effectiveVimMode;
              focusOnVimToggle.current = next;
              setInternalVimEnabled(next);
              saveVimPreference(next);
            }}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
              effectiveVimMode
                ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-700 dark:border-indigo-400/50 dark:bg-indigo-500/20 dark:text-indigo-200'
                : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:border-slate-600'
            }`}
          >
            <Keyboard className="h-3.5 w-3.5" />
            <span>{tr('Vim 模式', 'Vim Mode')}</span>
            <span className="font-mono text-[10px] opacity-80">{effectiveVimMode ? 'ON' : 'OFF'}</span>
          </button>
          {effectiveVimMode && <Badge tone={modeMeta.tone}>{modeMeta.label}</Badge>}
          <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300" title={tr('所有多行编辑框共享此设置', 'Shared by all multiline editors')}>
            <span>{tr('Tab 缩进', 'Tab indentation')}</span>
            <select
              aria-label={tr('Tab 缩进方式', 'Tab indentation mode')}
              value={tabMode}
              onChange={(event) => saveEditorTabMode(event.target.value as EditorTabMode)}
              className="rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="tab">{tr('Tab 字符', 'Tab character')}</option>
              <option value="spaces-2">{tr('2 个空格', '2 spaces')}</option>
            </select>
          </label>
        </div>
        {effectiveVimMode && <VimShortcutHelp />}
      </div>
      {editor}
    </div>
  );
}
