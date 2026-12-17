import { net, type Session } from 'electron';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CLAUDE_NEW_CHAT, claudeChats, folderTitle, isLocalServer, isTunnel, parseVscodeQuery, pickClaudeOrg, vscodeUrl } from '../shared/livesources.ts';
import { configureSession, partitionFor } from './session.ts';
import type { LiveItem, LiveSource, TabGroup } from '../shared/types.ts';
import { LIVE_KINDS } from '../shared/types.ts';
import { fetchFeed } from './feeds.ts';
import type { Controller } from './controller.ts';

/**
 * Live folders: subspaces Chord fills from a source and keeps current. GitHub
 * folders use the token from Settings → Sync (any token with repo and
 * notifications scope); feeds and bookmark tags need nothing.
 */

const REFRESH_MS = 10 * 60_000;
const DEFAULT_LIMIT = 20;

export class LiveManager {
  private readonly c: Controller;
  private timer: NodeJS.Timeout | null = null;
  private busy = new Set<string>();

  constructor(c: Controller) {
    this.c = c;
  }

  init(): void {
    this.timer = setInterval(() => void this.refreshAll(), REFRESH_MS);
    this.timer.unref();
    setTimeout(() => void this.refreshAll(), 20_000).unref();
  }

  private groups(): { group: TabGroup; spaceId: string }[] {
    const out: { group: TabGroup; spaceId: string }[] = [];
    for (const sp of this.c.state.spaces) for (const g of sp.groups ?? []) if (g.live && !(sp.lock && sp.locked)) out.push({ group: g, spaceId: sp.id });
    return out;
  }

  /**
   * A page was opened in a space: a chat claude.ai has just started (its address is new
   * to the space's Claude folders) brings those folders up to date a few seconds later.
   */
  visited(url: string, spaceId: string): void {
    if (!/^https:\/\/claude\.ai\/chat\/[0-9a-f-]{36}/i.test(url)) return;
    const sp = this.c.state.spaces.find((s) => s.id === spaceId);
    for (const g of sp?.groups ?? []) {
      if (g.live?.kind !== 'claude-chats') continue;
      const known = Object.values(this.c.state.tabs).some((t) => t.groupId === g.id && (t.homeUrl ?? t.url) === url.split(/[?#]/)[0]);
      if (!known) setTimeout(() => void this.refresh(g.id), 4_000).unref();
    }
  }

  async refreshAll(): Promise<void> {
    for (const { group } of this.groups()) await this.refresh(group.id);
  }

  async refresh(groupId: string): Promise<void> {
    const entry = this.groups().find((g) => g.group.id === groupId);
    const live = entry?.group.live;
    if (!live || this.busy.has(groupId)) return;
    this.busy.add(groupId);
    try {
      const space = this.c.state.spaces.find((sp) => sp.id === entry!.spaceId);
      const items = await this.fetch(live, configureSession(partitionFor(space?.profile)), entry!.spaceId);
      this.c.apply({ type: 'group.liveSync', id: groupId, items: items.slice(0, live.limit ?? DEFAULT_LIMIT), at: Date.now() });
    } catch (err) {
      this.c.apply({ type: 'group.liveSync', id: groupId, items: [], at: Date.now(), error: err instanceof Error ? err.message : String(err) });
    } finally {
      this.busy.delete(groupId);
    }
  }

  private async fetch(live: LiveSource, ses: Session, spaceId: string): Promise<LiveItem[]> {
    switch (live.kind) {
      case 'claude-chats':
        return [CLAUDE_NEW_CHAT, ...claudeChats(await this.claude(ses, spaceId), live.query)];
      case 'vscode':
        return this.vscode(live.query);
      case 'github-review':
        return this.githubSearch('is:pr is:open review-requested:@me archived:false');
      case 'github-prs':
        return this.githubSearch('is:pr is:open author:@me archived:false');
      case 'github-issues':
        return this.githubSearch('is:issue is:open assignee:@me archived:false');
      case 'github-search':
        return this.githubSearch(live.query);
      case 'github-notifications':
        return this.githubNotifications();
      case 'feed': {
        const { items } = await fetchFeed(live.query);
        return items.map((it) => ({ url: it.url, title: it.title }));
      }
      case 'bookmarks': {
        const tag = live.query.trim().toLowerCase().replace(/^#/, '');
        return this.c.state.bookmarks
          .filter((b) => !b.deletedAt && b.tags.some((t) => t.toLowerCase() === tag))
          .sort((a, b) => b.addedAt - a.addedAt)
          .map((b) => ({ url: b.url, title: b.title }));
      }
    }
  }

  /**
   * claude.ai's own list of chats, read with the space's cookies (the same request the
   * claude.ai page makes). When the site wants a real page to answer (its bot check),
   * a claude.ai tab open in the space asks instead.
   */
  private async claude(ses: Session, spaceId: string): Promise<unknown> {
    const signIn = 'Sign in to claude.ai in a tab of this space, then refresh the folder.';
    const lastActive = (await ses.cookies.get({ url: 'https://claude.ai', name: 'lastActiveOrg' }).catch(() => []))[0]?.value ?? '';
    const get = async (path: string): Promise<unknown> => {
      const res = await ses.fetch(`https://claude.ai${path}`, { credentials: 'include', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
      if (res.status === 401) throw new Error(signIn);
      if (!res.ok) throw Object.assign(new Error(`claude.ai answered ${res.status}.`), { status: res.status });
      return res.json();
    };
    const viaTab = async (path: string): Promise<unknown> => {
      const sp = this.c.state.spaces.find((s) => s.id === spaceId);
      const ids = sp ? [...sp.pinned, ...sp.today] : [];
      const tab = ids.map((id) => this.c.state.tabs[id]).find((t) => t?.awake && /^https:\/\/claude\.ai\//.test(t.url));
      const wc = tab ? this.c.tabs.get(tab.id)?.webContents : undefined;
      if (!wc || wc.isDestroyed()) throw new Error(`claude.ai did not let Chord list the chats. Open claude.ai in a tab of this space and refresh the folder.`);
      return wc.executeJavaScriptInIsolatedWorld(1720, [{ code: `fetch(${JSON.stringify(path)}, { credentials: 'include', headers: { Accept: 'application/json' } }).then((r) => (r.ok ? r.json() : Promise.reject(new Error('claude.ai answered ' + r.status))))` }]);
    };
    const either = (path: string) => get(path).catch((err: Error & { status?: number }) => (err.status === 403 || err.status === 429 ? viaTab(path) : Promise.reject(err)));
    if (!(await ses.cookies.get({ url: 'https://claude.ai' }).catch(() => [])).length) throw new Error(signIn);
    const org = pickClaudeOrg(await either('/api/organizations'), lastActive);
    if (!org) throw new Error(signIn);
    return either(`/api/organizations/${org}/chat_conversations?limit=100`);
  }

  /** Folders of a VS Code server as tabs; "…/*" is listed here when the server is this computer. */
  private async vscode(query: string): Promise<LiveItem[]> {
    const q = parseVscodeQuery(query);
    if (!q) throw new Error('Start with the server address, e.g. http://localhost:8080 ~/src/chord');
    const folders = [...q.folders];
    for (const dir of q.expand) {
      if (!isLocalServer(q.base)) throw new Error(`Chord can list ${dir}/* only when the server runs on this computer; name the folders one by one instead.`);
      const abs = dir.replace(/^~(?=\/|$)/, homedir());
      const entries = await readdir(abs, { withFileTypes: true }).catch(() => {
        throw new Error(`Cannot read ${dir} on this computer.`);
      });
      const dirs = await Promise.all(
        entries
          .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
          .map(async (e) => ({ path: `${dir.replace(/\/+$/, '')}/${e.name}`, at: (await stat(join(abs, e.name)).catch(() => null))?.mtimeMs ?? 0 })),
      );
      folders.push(...dirs.sort((a, b) => b.at - a.at).map((d) => d.path));
    }
    // code-server and its kind want an absolute path: ~ is this computer's home when the server is here
    const resolve = (f: string) => (isLocalServer(q.base) && !isTunnel(q.base) ? f.replace(/^~(?=\/|$)/, homedir()) : f);
    if (!folders.length) return [{ url: q.base, title: 'VS Code' }];
    return folders.map((f) => ({ url: vscodeUrl(q.base, resolve(f)), title: folderTitle(f) }));
  }

  private headers(): Record<string, string> {
    const token = this.c.sync.githubToken();
    const h: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': 'Chord', 'X-GitHub-Api-Version': '2022-11-28' };
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }

  private async githubSearch(q: string): Promise<LiveItem[]> {
    if (/@me\b/.test(q) && !this.c.sync.githubToken()) throw new Error('Sign in to GitHub in Settings → Sync first.');
    const res = await net.fetch(`https://api.github.com/search/issues?per_page=50&sort=updated&q=${encodeURIComponent(q)}`, { headers: this.headers(), signal: AbortSignal.timeout(20_000) });
    if (res.status === 401) throw new Error('GitHub rejected the token. Sign in again in Settings → Sync.');
    if (res.status === 403 || res.status === 429) throw new Error('GitHub rate limit reached; it will try again later.');
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    const data = (await res.json()) as { items?: { html_url?: string; title?: string; number?: number; repository_url?: string }[] };
    return (data.items ?? []).filter((it) => typeof it.html_url === 'string').map((it) => ({ url: it.html_url as string, title: `${it.title ?? ''}${it.repository_url ? ` · ${it.repository_url.replace(/^.*\/repos\//, '')}#${it.number ?? ''}` : ''}` }));
  }

  private async githubNotifications(): Promise<LiveItem[]> {
    if (!this.c.sync.githubToken()) throw new Error('Sign in to GitHub in Settings → Sync first.');
    const res = await net.fetch('https://api.github.com/notifications?per_page=50', { headers: this.headers(), signal: AbortSignal.timeout(20_000) });
    if (res.status === 401) throw new Error('GitHub rejected the token. Sign in again in Settings → Sync.');
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    const data = (await res.json()) as { subject?: { title?: string; url?: string | null; type?: string }; repository?: { full_name?: string; html_url?: string } }[];
    const out: LiveItem[] = [];
    for (const n of data) {
      const repo = n.repository?.full_name ?? '';
      const api = n.subject?.url ?? '';
      // api.github.com/repos/o/r/pulls/12 → github.com/o/r/pull/12
      const m = /\/repos\/([^/]+\/[^/]+)\/(pulls|issues|commits|releases)\/([^/]+)$/.exec(api);
      const url = m ? `https://github.com/${m[1]}/${m[2] === 'pulls' ? 'pull' : m[2] === 'commits' ? 'commit' : m[2] === 'releases' ? 'releases/tag' : 'issues'}/${m[3]}` : n.repository?.html_url ?? '';
      if (!url) continue;
      out.push({ url, title: `${n.subject?.title ?? n.subject?.type ?? 'Notification'}${repo ? ` · ${repo}` : ''}` });
    }
    return out;
  }
}

export function liveLabel(live: LiveSource): string {
  const k = LIVE_KINDS[live.kind];
  return k.needsQuery ? `${k.label.replace(/…$/, '')}: ${live.query}` : k.label;
}
