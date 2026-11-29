import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loadVimPreference,
  resolvePhysicalKeyForVim,
  resolveVimMode,
  saveVimPreference,
  VIM_CHEATSHEET,
  VIM_MODE_STORAGE_KEY,
  vimModeBadgeMeta,
} from '../src/lib/vimMode.ts';

test('resolveVimMode maps normal, insert, visual, linewise, blockwise and replace modes', () => {
  assert.equal(resolveVimMode(undefined), 'normal');
  assert.equal(resolveVimMode('normal'), 'normal');
  assert.equal(resolveVimMode('insert'), 'insert');
  assert.equal(resolveVimMode('replace'), 'replace');
  assert.equal(resolveVimMode('visual'), 'visual');
  assert.equal(resolveVimMode('visual', 'linewise'), 'visual-line');
  assert.equal(resolveVimMode('visual', 'blockwise'), 'visual-block');
});

test('vimModeBadgeMeta returns readable labels and tones for every Vim mode', () => {
  assert.deepEqual(vimModeBadgeMeta('normal'), { label: 'NORMAL', tone: 'blue' });
  assert.deepEqual(vimModeBadgeMeta('insert'), { label: 'INSERT', tone: 'green' });
  assert.deepEqual(vimModeBadgeMeta('visual'), { label: 'VISUAL', tone: 'amber' });
  assert.deepEqual(vimModeBadgeMeta('visual-line'), { label: 'VISUAL LINE', tone: 'amber' });
  assert.deepEqual(vimModeBadgeMeta('visual-block'), { label: 'VISUAL BLOCK', tone: 'amber' });
  assert.deepEqual(vimModeBadgeMeta('replace'), { label: 'REPLACE', tone: 'red' });
});

test('loadVimPreference and saveVimPreference persist cleanly to localStorage', () => {
  const store = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, val) => store.set(key, String(val)),
    },
  };
  try {
    assert.equal(loadVimPreference(), false);
    saveVimPreference(true);
    assert.equal(store.get(VIM_MODE_STORAGE_KEY), '1');
    assert.equal(loadVimPreference(), true);
    saveVimPreference(false);
    assert.equal(store.get(VIM_MODE_STORAGE_KEY), '0');
    assert.equal(loadVimPreference(), false);
  } finally {
    globalThis.window = prevWindow;
  }
});

test('VIM_CHEATSHEET documents requested core Vim commands and extended editing motions', () => {
  const allKeys = VIM_CHEATSHEET.flatMap((group) => group.items.map((item) => item.keys)).join(' ');
  for (const token of ['i / I', 'a / A', 'h j k l', 'w / b / e', 'd / dd / dw / D', 'v / V / Ctrl-v', '%', 'u / Ctrl-r / .', ':%s']) {
    assert.ok(allKeys.includes(token), `expected cheatsheet to include ${token}`);
  }
});

test('resolvePhysicalKeyForVim maps IME Process key codes to exact Vim keys including V', () => {
  assert.equal(resolvePhysicalKeyForVim('KeyV', true), 'V');
  assert.equal(resolvePhysicalKeyForVim('KeyV', false), 'v');
  assert.equal(resolvePhysicalKeyForVim('KeyI', false), 'i');
  assert.equal(resolvePhysicalKeyForVim('KeyA', true), 'A');
  assert.equal(resolvePhysicalKeyForVim('Digit5', true), '%');
  assert.equal(resolvePhysicalKeyForVim('Digit4', true), '$');
  assert.equal(resolvePhysicalKeyForVim('Digit0', false), '0');
  assert.equal(resolvePhysicalKeyForVim('Semicolon', true), ':');
  assert.equal(resolvePhysicalKeyForVim('Slash', false), '/');
  assert.equal(resolvePhysicalKeyForVim('Escape', false), 'Escape');
  assert.equal(resolvePhysicalKeyForVim('ShiftLeft', true), null);
});
