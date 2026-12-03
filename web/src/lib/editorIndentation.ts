import { EditorSelection, EditorState, type StateCommand } from '@codemirror/state';
import { indentLess, indentMore } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';

export type EditorTabMode = 'tab' | 'spaces-2';
export const EDITOR_TAB_STORAGE_KEY = 'nd_editor_tab_mode';
const EDITOR_TAB_EVENT = 'nd-editor-tab-change';

export function loadEditorTabMode(): EditorTabMode {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(EDITOR_TAB_STORAGE_KEY) === 'tab' ? 'tab' : 'spaces-2';
  } catch {
    return 'spaces-2';
  }
}

export function saveEditorTabMode(mode: EditorTabMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(EDITOR_TAB_STORAGE_KEY, mode);
  } catch {
    // 浏览器禁止存储时仍同步当前页面的编辑器。
  }
  window.dispatchEvent(new CustomEvent(EDITOR_TAB_EVENT, { detail: mode }));
}

export function subscribeEditorTabMode(listener: (mode: EditorTabMode) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onEvent = (event: Event) => {
    const mode = (event as CustomEvent).detail;
    if (mode === 'tab' || mode === 'spaces-2') listener(mode);
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === EDITOR_TAB_STORAGE_KEY || event.key === null) listener(loadEditorTabMode());
  };
  window.addEventListener(EDITOR_TAB_EVENT, onEvent);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(EDITOR_TAB_EVENT, onEvent);
    window.removeEventListener('storage', onStorage);
  };
}

export function editorIndentation(mode: EditorTabMode) {
  return indentUnit.of(mode === 'tab' ? '\t' : '  ');
}

// 有选区时整体缩进；空选区只在光标处插入所选单位，保留已有文本。
export const insertEditorTab: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  if (state.selection.ranges.some((range) => !range.empty)) return indentMore({ state, dispatch });
  dispatch(state.update(state.replaceSelection(state.facet(indentUnit)), { scrollIntoView: true, userEvent: 'input.indent' }));
  return true;
};

// 普通 textarea 与 CodeMirror 共用缩进规则和选区计算。
export function indentTextarea(value: string, start: number, end: number, mode: EditorTabMode, outdent: boolean) {
  let state = EditorState.create({ doc: value, selection: EditorSelection.single(start, end), extensions: [editorIndentation(mode)] });
  (outdent ? indentLess : insertEditorTab)({ state, dispatch: (transaction) => { state = transaction.state; } });
  return { value: state.doc.toString(), start: state.selection.main.from, end: state.selection.main.to };
}
