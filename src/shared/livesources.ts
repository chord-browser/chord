import type { LiveItem } from './types.ts';

/**
 * Sources for the live folders that make a tab of each item of a service: Claude chats
 * and VS Code server folders (see main/live.ts for the fetching).
 */

// ---- Claude (claude.ai) ----

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The organisation whose chats to show: the one claude.ai last used (its lastActiveOrg
 * cookie) if it is among them, otherwise the first that can chat.
 */
export function pickClaudeOrg(raw: unknown, lastActive = ''): string | null {
  if (!Array.isArray(raw)) return null;
  const orgs = raw.filter((o): o is { uuid: string; capabilities?: unknown } => typeof o?.uuid === 'string' && UUID.test(o.uuid));
  if (lastActive && orgs.some((o) => o.uuid === lastActive)) return lastActive;
  const chat = orgs.find((o) => Array.isArray(o.capabilities) && o.capabilities.includes('chat'));
  return (chat ?? orgs[0])?.uuid ?? null;
}

/** The fixed tab at the top of a Claude folder. */
export const CLAUDE_NEW_CHAT = { url: 'https://claude.ai/new', title: 'New chat', starter: true } as const;

/** Chats as tabs: starred first, then the most recently updated; "Untitled chat" for those without a name. */
export function claudeChats(raw: unknown, filter = ''): LiveItem[] {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { data?: unknown })?.data) ? (raw as { data: unknown[] }).data : [];
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  return list
    .filter((c): c is { uuid: string; name?: string; updated_at?: string; is_starred?: boolean } => typeof c?.uuid === 'string' && UUID.test(c.uuid))
    .map((c) => ({ c, at: Date.parse(c.updated_at ?? '') || 0, title: (typeof c.name === 'string' && c.name.trim()) || 'Untitled chat' }))
    .filter((x) => words.every((w) => x.title.toLowerCase().includes(w)))
    .sort((a, b) => Number(Boolean(b.c.is_starred)) - Number(Boolean(a.c.is_starred)) || b.at - a.at)
    .map((x) => ({ url: `https://claude.ai/chat/${x.c.uuid}`, title: `${x.c.is_starred ? '★ ' : ''}${x.title}` }));
}

// ---- VS Code server ----

/**
 * A VS Code live folder's query: the server's address, then the folders to open, comma
 * separated. Works with what code-server, openvscode-server and `code serve-web` share
 * (…/?folder=/path) and with Remote Tunnels (https://vscode.dev/tunnel/<machine>, the
 * path appended). A folder ending in /* stands for every folder inside it, which Chord
 * can list only when the server runs on this computer.
 *
 *   http://localhost:8080 ~/src/chord, ~/src/openbin
 *   http://localhost:8000 ~/src/*
 *   https://vscode.dev/tunnel/desk /srv/marc/chord
 */
export interface VscodeQuery {
  base: string;
  folders: string[];
  /** the folders ending in /*, without it */
  expand: string[];
}

export function parseVscodeQuery(q: string): VscodeQuery | null {
  const m = /^\s*(https?:\/\/\S+)\s*(.*)$/i.exec(q);
  if (!m) return null;
  let base: URL;
  try {
    base = new URL(m[1]);
  } catch {
    return null;
  }
  const parts = m[2]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const out: VscodeQuery = { base: `${base.origin}${base.pathname.replace(/\/+$/, '')}`, folders: [], expand: [] };
  for (const p of parts) {
    if (/\/\*$/.test(p)) out.expand.push(p.replace(/\/\*$/, '') || '/');
    else out.folders.push(p.replace(/\/+$/, '') || '/');
  }
  return out;
}

export function isTunnel(base: string): boolean {
  return /^https:\/\/(insiders\.)?vscode\.dev\/tunnel\/[^/]+$/i.test(base);
}

/** The address that opens a folder on that server. */
export function vscodeUrl(base: string, folder: string): string {
  if (isTunnel(base)) return `${base}/${folder.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`;
  return `${base}/?folder=${encodeURIComponent(folder)}`;
}

export function folderTitle(folder: string): string {
  const name = folder.replace(/\/+$/, '').split('/').pop() || folder;
  return name === '~' ? 'Home' : name;
}

/** Whether a server address is this computer (so its folders can be listed from here). */
export function isLocalServer(base: string): boolean {
  try {
    return /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(new URL(base).hostname);
  } catch {
    return false;
  }
}
