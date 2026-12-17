/**
 * Keyboard shortcuts you can change. Every shortcut in Chord's menus has a stable id;
 * settings.shortcuts maps ids to an Electron accelerator ("CmdOrCtrl+Shift+T"), or to ""
 * for no shortcut at all. Ids not listed keep their default.
 */

export interface ShortcutInfo {
  id: string;
  /** "View › Reload" */
  label: string;
  default: string;
  /** what is in effect: the override, or the default */
  current: string;
}

const MODIFIERS = ['CmdOrCtrl', 'Command', 'Cmd', 'Control', 'Ctrl', 'Alt', 'Option', 'AltGr', 'Shift', 'Super', 'Meta'];
const NAMED = ['Plus', 'Space', 'Tab', 'Backspace', 'Delete', 'Insert', 'Return', 'Enter', 'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown', 'Escape', 'Esc'];
const KEY = /^([A-Z0-9]|F([1-9]|1[0-9]|2[0-4])|[-=[\];',./\\`]|Plus)$/;

/** A well-formed accelerator with at least one modifier (function keys may go without). */
export function isAccelerator(v: string): boolean {
  if (typeof v !== 'string' || v.length > 60) return false;
  const parts = v.split('+');
  // "CmdOrCtrl+Plus" style only: a literal "+" key cannot be told apart
  const key = parts.pop() ?? '';
  if (!(KEY.test(key) || NAMED.includes(key))) return false;
  if (new Set(parts).size !== parts.length || !parts.every((p) => MODIFIERS.includes(p))) return false;
  return parts.length > 0 || /^F\d+$/.test(key);
}

/** Overrides from a settings file: known shape only. */
export function cleanShortcuts(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>).slice(0, 200)) {
    if (!/^[\w.-]{1,80}$/.test(id) || typeof v !== 'string') continue;
    if (v === '' || isAccelerator(v)) out[id] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** A stable id from the menu path: "view.reload", "tabs.tab-3". */
export function shortcutId(menu: string, label: string): string {
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/…/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
  return `${slug(menu)}.${slug(label)}`.slice(0, 80);
}

const CODE_KEYS: Record<string, string> = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Esc', Enter: 'Enter', NumpadEnter: 'Enter', Space: 'Space', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Backquote: '`', NumpadAdd: 'Plus', NumpadSubtract: '-' };

/**
 * The accelerator for a key press (an Electron before-input-event input), or null while
 * only modifiers are down or the press would not make a usable shortcut. The key comes
 * from its physical position (code), so a shortcut means the same key on every layout.
 * ⌘ on macOS and Ctrl elsewhere become CmdOrCtrl, so the setting travels between them.
 */
export function acceleratorFromInput(input: { key: string; code: string; shift: boolean; control: boolean; alt: boolean; meta: boolean }, mac: boolean): string | null {
  let key = '';
  const c = input.code;
  if (/^Key[A-Z]$/.test(c)) key = c.slice(3);
  else if (/^(Digit|Numpad)[0-9]$/.test(c)) key = c.slice(-1);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(c)) key = c;
  else if (CODE_KEYS[c]) key = CODE_KEYS[c];
  if (!key) return null;
  const mods: string[] = [];
  if (mac ? input.meta : input.control) mods.push('CmdOrCtrl');
  if (mac && input.control) mods.push('Control');
  if (!mac && input.meta) mods.push('Super');
  if (input.alt) mods.push('Alt');
  if (input.shift) mods.push('Shift');
  const acc = [...mods, key].join('+');
  return isAccelerator(acc) ? acc : null;
}

/** How a shortcut reads: ⌘⇧T on macOS, Ctrl+Shift+T elsewhere. */
export function acceleratorLabel(acc: string, mac: boolean): string {
  if (!acc) return '';
  const parts = acc.split('+');
  const key = parts.pop()!;
  const keyName: Record<string, string> = { Plus: '+', Left: '←', Right: '→', Up: '↑', Down: '↓', Esc: 'Esc', Escape: 'Esc', Return: '↩', Enter: '↩', Backspace: '⌫', Delete: '⌦', Space: 'Space', Tab: 'Tab' };
  const k = keyName[key] ?? key;
  if (mac) {
    const sym: Record<string, string> = { CmdOrCtrl: '⌘', Command: '⌘', Cmd: '⌘', Control: '⌃', Ctrl: '⌃', Alt: '⌥', Option: '⌥', Shift: '⇧', Super: '⌘', Meta: '⌘' };
    const order = ['⌃', '⌥', '⇧', '⌘'];
    return [...parts.map((p) => sym[p] ?? p)].sort((a, b) => order.indexOf(a) - order.indexOf(b)).join('') + k;
  }
  const name: Record<string, string> = { CmdOrCtrl: 'Ctrl', Command: 'Ctrl', Cmd: 'Ctrl', Control: 'Ctrl', Option: 'Alt', Super: 'Win', Meta: 'Win' };
  return [...parts.map((p) => name[p] ?? p), k].join('+');
}

/** Same key combination, whatever the spelling (CmdOrCtrl and Ctrl are one on Windows). */
export function sameShortcut(a: string, b: string, mac: boolean): boolean {
  return Boolean(a) && Boolean(b) && acceleratorLabel(a, mac) === acceleratorLabel(b, mac);
}
