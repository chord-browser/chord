import type { HistoryEntry, RemoteDevice, RemoteTab, State } from './types.ts';

/**
 * Open tabs and history across computers. Every computer connected to sync writes one
 * file, devices/<id>.json, to the private repository: its open tabs (outside
 * password-locked spaces) and, when that is on, its own visits of the last 30 days. The
 * others read it to offer those tabs (palette "d ", Settings → Sync) and to merge the
 * visits into their history, marked with the computer they came from.
 */

export const DEVICE_FORMAT = 'chord-device';
export const MAX_DEVICE_TABS = 400;
export const DEVICE_HISTORY_DAYS = 30;
export const MAX_DEVICE_HISTORY = 2000;
/** computers not heard from in this long are not shown */
export const DEVICE_STALE_MS = 60 * 24 * 3600_000;

export interface DeviceFile {
  format: typeof DEVICE_FORMAT;
  version: 1;
  id: string;
  name: string;
  platform: string;
  updatedAt: number;
  tabs: RemoteTab[];
  history?: { url: string; title: string; at: number }[];
}

const web = (url: string) => /^https?:\/\//i.test(url);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

/** The open tabs worth offering to another computer: web pages, outside locked spaces, once each. */
export function deviceTabs(state: State): RemoteTab[] {
  const spaces = new Map(state.spaces.map((sp) => [sp.id, sp]));
  const seen = new Set<string>();
  const out: RemoteTab[] = [];
  const tabs = Object.values(state.tabs).sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  for (const t of tabs) {
    const sp = t.spaceId ? spaces.get(t.spaceId) : undefined;
    if (t.spaceId && (!sp || sp.lock)) continue; // private spaces never leave the computer
    if (!web(t.url) || t.url.length > 2000 || seen.has(t.url)) continue;
    seen.add(t.url);
    out.push({ url: t.url, title: clip(t.title || t.url, 200), space: t.spaceId ? sp!.name : 'Favorites', kind: t.kind, at: t.lastActiveAt });
    if (out.length >= MAX_DEVICE_TABS) break;
  }
  return out;
}

/** This computer's own recent visits (not those that came from another computer). */
export function deviceHistory(entries: readonly HistoryEntry[], now: number): DeviceFile['history'] {
  const since = now - DEVICE_HISTORY_DAYS * 24 * 3600_000;
  const out: NonNullable<DeviceFile['history']> = [];
  for (const e of entries) {
    if (e.at < since) break; // newest first
    if (e.device || !web(e.url) || e.url.length > 2000) continue;
    out.push({ url: e.url, title: clip(e.title, 200), at: e.at });
    if (out.length >= MAX_DEVICE_HISTORY) break;
  }
  return out;
}

export function deviceFile(id: string, name: string, platform: string, state: State, history: DeviceFile['history'] | null, now: number): DeviceFile {
  return { format: DEVICE_FORMAT, version: 1, id, name: clip(name, 80), platform, updatedAt: now, tabs: deviceTabs(state), ...(history ? { history } : {}) };
}

/** Reads another computer's file; anything malformed is dropped, never trusted. */
export function parseDevice(text: string): DeviceFile | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || raw.format !== DEVICE_FORMAT || typeof raw.id !== 'string' || !/^[\w-]{4,64}$/.test(raw.id)) return null;
  const str = (v: unknown, n: number) => (typeof v === 'string' ? clip(v, n) : '');
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const tabs: RemoteTab[] = [];
  for (const t of Array.isArray(raw.tabs) ? raw.tabs.slice(0, MAX_DEVICE_TABS) : []) {
    const r = t as Record<string, unknown>;
    const url = str(r?.url, 2000);
    if (!web(url)) continue;
    const kind = r.kind === 'favorite' || r.kind === 'pinned' ? r.kind : 'today';
    tabs.push({ url, title: str(r.title, 200) || url, space: str(r.space, 80), kind, at: num(r.at) });
  }
  const file: DeviceFile = { format: DEVICE_FORMAT, version: 1, id: raw.id, name: str(raw.name, 80) || 'Another computer', platform: str(raw.platform, 20), updatedAt: num(raw.updatedAt), tabs };
  if (Array.isArray(raw.history)) {
    file.history = [];
    for (const v of raw.history.slice(0, MAX_DEVICE_HISTORY)) {
      const r = v as Record<string, unknown>;
      const url = str(r?.url, 2000);
      if (web(url) && num(r.at) > 0) file.history.push({ url, title: str(r.title, 200) || url, at: num(r.at) });
    }
  }
  return file;
}

/** What the palette and Settings show: recent computers, newest first, without their history. */
export function remoteDevices(files: Iterable<DeviceFile>, now: number): RemoteDevice[] {
  return [...files]
    .filter((f) => now - f.updatedAt < DEVICE_STALE_MS)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((f) => ({ id: f.id, name: f.name, platform: f.platform, updatedAt: f.updatedAt, tabs: f.tabs }));
}
