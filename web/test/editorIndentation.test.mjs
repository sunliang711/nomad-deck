import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Compartment, EditorSelection, EditorState } from '@codemirror/state';
import { history, indentLess, undo } from '@codemirror/commands';
import { EDITOR_TAB_STORAGE_KEY, editorIndentation, indentTextarea, insertEditorTab, loadEditorTabMode, saveEditorTabMode, subscribeEditorTabMode } from '../src/lib/editorIndentation.ts';

function editor(doc, mode, selection = EditorSelection.cursor(0), extensions = []) {
  let state = EditorState.create({ doc, selection, extensions: [...extensions, editorIndentation(mode)] });
  return { get state() { return state; }, dispatch(transaction) { state = transaction.state; } };
}

test('Tab 在光标处插入真实制表符或两个空格，不改动原有内容', () => {
  for (const [mode, unit] of [['tab', '\t'], ['spaces-2', '  ']]) {
    const target = editor('ab\n  cd', mode, EditorSelection.cursor(1));
    assert.equal(insertEditorTab(target), true);
    assert.equal(target.state.doc.toString(), `a${unit}b\n  cd`);
    assert.equal(target.state.selection.main.head, 1 + unit.length);
    const native = indentTextarea('ab\n  cd', 1, 1, mode, false);
    assert.deepEqual(native, { value: target.state.doc.toString(), start: 1 + unit.length, end: 1 + unit.length });
  }
});

test('多行选区整体缩进与反向缩进，选区终点所在的下一行不受影响', () => {
  for (const mode of ['tab', 'spaces-2']) {
    const target = editor('a\nb\nc', mode, EditorSelection.single(0, 4));
    insertEditorTab(target);
    assert.equal(target.state.doc.toString(), mode === 'tab' ? '\ta\n\tb\nc' : '  a\n  b\nc');
    indentLess(target);
    assert.equal(target.state.doc.toString(), 'a\nb\nc');
    assert.equal(target.state.selection.main.from, 0);
    assert.equal(target.state.selection.main.to, 4);
    assert.equal(indentTextarea('  a\n  b\nc', 0, 8, 'spaces-2', true).value, 'a\nb\nc');
  }
});

test('支持多光标插入和撤销，只读编辑器保持原样', () => {
  const target = editor('a\nb', 'spaces-2', EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(2)]), [EditorState.allowMultipleSelections.of(true), history()]);
  insertEditorTab(target);
  assert.equal(target.state.doc.toString(), '  a\n  b');
  assert.equal(undo(target), true);
  assert.equal(target.state.doc.toString(), 'a\nb');
  const readOnly = editor('original', 'tab', EditorSelection.cursor(0), [EditorState.readOnly.of(true)]);
  assert.equal(insertEditorTab(readOnly), false);
  assert.equal(readOnly.state.doc.toString(), 'original');
});

test('改变缩进偏好保留原文、光标与撤销历史', () => {
  const compartment = new Compartment();
  const target = editor('a', 'spaces-2', EditorSelection.cursor(1), [compartment.of(editorIndentation('spaces-2')), history()]);
  insertEditorTab(target);
  const before = target.state.doc.toString();
  target.dispatch(target.state.update({ effects: compartment.reconfigure(editorIndentation('tab')) }));
  assert.equal(target.state.doc.toString(), before);
  assert.equal(target.state.selection.main.head, 3);
  insertEditorTab(target);
  assert.equal(target.state.doc.toString(), 'a  \t');
  assert.equal(undo(target), true);
  assert.equal(target.state.doc.toString(), before);
  assert.equal(undo(target), true);
  assert.equal(target.state.doc.toString(), 'a');
});

test('偏好持久化、跨编辑器同步，清理订阅后不再通知', () => {
  const previousWindow = globalThis.window;
  const storage = new Map();
  globalThis.window = Object.assign(new EventTarget(), {
    localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
  });
  try {
    assert.equal(loadEditorTabMode(), 'spaces-2');
    const changes = [];
    const unsubscribe = subscribeEditorTabMode((mode) => changes.push(mode));
    saveEditorTabMode('tab');
    assert.equal(storage.get(EDITOR_TAB_STORAGE_KEY), 'tab');
    assert.equal(loadEditorTabMode(), 'tab');
    assert.deepEqual(changes, ['tab']);
    storage.set(EDITOR_TAB_STORAGE_KEY, 'spaces-2');
    window.dispatchEvent(Object.assign(new Event('storage'), { key: EDITOR_TAB_STORAGE_KEY }));
    assert.deepEqual(changes, ['tab', 'spaces-2']);
    unsubscribe();
    saveEditorTabMode('tab');
    assert.deepEqual(changes, ['tab', 'spaces-2']);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('存储不可用时使用默认缩进，仍同步当前页面', () => {
  const previousWindow = globalThis.window;
  globalThis.window = Object.assign(new EventTarget(), { localStorage: { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } } });
  try {
    assert.equal(loadEditorTabMode(), 'spaces-2');
    const changes = [];
    const unsubscribe = subscribeEditorTabMode((mode) => changes.push(mode));
    saveEditorTabMode('tab');
    assert.deepEqual(changes, ['tab']);
    unsubscribe();
  } finally {
    globalThis.window = previousWindow;
  }
});
