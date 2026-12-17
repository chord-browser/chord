import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceleratorFromInput, acceleratorLabel, cleanShortcuts, isAccelerator, sameShortcut, shortcutId } from '../src/shared/shortcuts.ts';
import { hydrate } from '../src/shared/model.ts';

const key = (code: string, mods: Partial<{ shift: boolean; control: boolean; alt: boolean; meta: boolean }> = {}) => ({ key: '', code, shift: false, control: false, alt: false, meta: false, ...mods });

test('accelerators are checked', () => {
  for (const ok of ['CmdOrCtrl+T', 'CmdOrCtrl+Shift+T', 'Alt+1', 'Control+Tab', 'CmdOrCtrl+Plus', 'CmdOrCtrl+[', 'F5', 'CmdOrCtrl+Alt+Left']) assert.ok(isAccelerator(ok), ok);
  for (const bad of ['T', 'CmdOrCtrl', 'CmdOrCtrl+Shift+Shift+T', 'Hyper+T', 'CmdOrCtrl+TT', '', 'CmdOrCtrl++']) assert.ok(!isAccelerator(bad), bad);
});

test('overrides keep only well-formed entries; "" means no shortcut', () => {
  assert.deepEqual(cleanShortcuts({ 'file.new-tab': 'CmdOrCtrl+K', 'view.reload': '', 'bad id!': 'CmdOrCtrl+J', 'x.y': 'nope', 'z.w': 3 }), { 'file.new-tab': 'CmdOrCtrl+K', 'view.reload': '' });
  assert.equal(cleanShortcuts([]), undefined);
  const s = hydrate(null, { now: 1, newId: () => 'a' });
  const r = hydrate({ ...s, settings: { ...s.settings, shortcuts: { 'file.new-tab': 'CmdOrCtrl+K', evil: '<script>' } } }, { now: 1, newId: () => 'b' });
  assert.deepEqual(r.settings.shortcuts, { 'file.new-tab': 'CmdOrCtrl+K' });
});

test('ids come from the menu and the label', () => {
  assert.equal(shortcutId('File', 'New Tab…'), 'file.new-tab');
  assert.equal(shortcutId('Tabs', 'Pin / Unpin Tab'), 'tabs.pin-unpin-tab');
});

test('a key press becomes a portable accelerator', () => {
  assert.equal(acceleratorFromInput(key('KeyT', { meta: true, shift: true }), true), 'CmdOrCtrl+Shift+T');
  assert.equal(acceleratorFromInput(key('KeyT', { control: true, shift: true }), false), 'CmdOrCtrl+Shift+T');
  assert.equal(acceleratorFromInput(key('KeyT', { control: true }), true), 'Control+T');
  assert.equal(acceleratorFromInput(key('Digit3', { alt: true }), false), 'Alt+3');
  assert.equal(acceleratorFromInput(key('ArrowLeft', { meta: true, alt: true }), true), 'CmdOrCtrl+Alt+Left');
  assert.equal(acceleratorFromInput(key('F7'), true), 'F7');
  assert.equal(acceleratorFromInput(key('KeyT'), true), null, 'a bare letter is not a shortcut');
  assert.equal(acceleratorFromInput(key('ShiftLeft', { shift: true }), true), null, 'modifiers alone wait for a key');
});

test('shortcuts read the way each system writes them', () => {
  assert.equal(acceleratorLabel('CmdOrCtrl+Shift+T', true), '⇧⌘T');
  assert.equal(acceleratorLabel('CmdOrCtrl+Alt+Left', true), '⌥⌘←');
  assert.equal(acceleratorLabel('CmdOrCtrl+Shift+T', false), 'Ctrl+Shift+T');
  assert.equal(acceleratorLabel('CmdOrCtrl+Plus', false), 'Ctrl++');
  assert.ok(sameShortcut('CmdOrCtrl+T', 'Ctrl+T', false));
  assert.ok(!sameShortcut('CmdOrCtrl+T', 'Ctrl+T', true));
  assert.ok(!sameShortcut('', '', true));
});
