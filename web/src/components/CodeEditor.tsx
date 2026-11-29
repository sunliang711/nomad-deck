import { useEffect, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { Vim, getCM, vim } from '@replit/codemirror-vim';
import { useI18n } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { resolveVimMode, type VimModeState } from '../lib/vimMode';

const vimSaveHandlers = new WeakMap<EditorView, () => void>();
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

export function CodeEditor({
  value,
  onChange,
  readOnly = false,
  height = '340px',
  label,
  vimMode = false,
  onVimModeChange,
  onVimSave,
}: {
  value: string;
  onChange?: (val: string) => void;
  readOnly?: boolean;
  height?: string;
  label?: string;
  vimMode?: boolean;
  onVimModeChange?: (mode: VimModeState) => void;
  onVimSave?: () => void;
}) {
  const { tr } = useI18n();
  const resolvedLabel = label ?? tr('代码编辑器', 'Code editor');
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const vimCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onVimModeChangeRef = useRef(onVimModeChange);
  onVimModeChangeRef.current = onVimModeChange;
  const onVimSaveRef = useRef(onVimSave);
  onVimSaveRef.current = onVimSave;
  const vimModeRef = useRef(vimMode);
  vimModeRef.current = vimMode;
  const appliedVimRef = useRef<boolean | null>(null);
  const { theme } = useTheme();

  useEffect(() => {
    if (!hostRef.current) return;
    ensureVimExCommands();
    const isDark = theme === 'dark';
    const editorTheme = EditorView.theme(
      {
        '&': {
          height,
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
        vimCompartmentRef.current.of(vimModeRef.current ? vim({ status: true }) : []),
        lineNumbers(),
        drawSelection(),
        highlightActiveLine(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        editorTheme,
        EditorState.readOnly.of(readOnly),
        EditorView.contentAttributes.of({ 'aria-label': resolvedLabel }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && onChangeRef.current) {
            onChangeRef.current(update.state.doc.toString());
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
  }, [readOnly, height, theme, resolvedLabel]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (appliedVimRef.current !== vimMode) {
      view.dispatch({
        effects: vimCompartmentRef.current.reconfigure(vimMode ? vim({ status: true }) : []),
      });
      appliedVimRef.current = vimMode;
      if (vimMode) view.focus();
    }
    if (!vimMode) {
      onVimModeChangeRef.current?.('normal');
      return;
    }
    const cm = getCM(view);
    if (!cm) return;
    const handleModeChange = (event: { mode?: string; subMode?: string }) => {
      onVimModeChangeRef.current?.(resolveVimMode(event.mode, event.subMode));
    };
    cm.on('vim-mode-change', handleModeChange);
    onVimModeChangeRef.current?.(resolveVimMode(cm.state?.vim?.mode));
    return () => {
      cm.off('vim-mode-change', handleModeChange);
    };
  }, [vimMode, readOnly, height, theme, resolvedLabel]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur !== value) {
      view.dispatch({ changes: { from: 0, to: cur.length, insert: value } });
    }
  }, [value]);

  return <div ref={hostRef} className="w-full" />;
}
