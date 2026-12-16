import { ipcMain, type WebContents } from 'electron';
import type { FullTextHit } from '../shared/fulltext.ts';
import { spaceOfTab } from '../shared/model.ts';
import type { TabId } from '../shared/types.ts';
import type { Controller } from './controller.ts';
import { worker } from './worker.ts';

/** pages settle (late content, client-side rendering) before their text is read */
const CAPTURE_DELAY = 1_500;
/** a world of its own, so the page's scripts can neither see nor tamper with the read */
const CAPTURE_WORLD = 1717;
const CAPTURE_SCRIPT = `(() => {
  const b = document.body;
  if (!b || document.contentType !== 'text/html') return null;
  return { title: document.title, text: (b.innerText || '').slice(0, 40000) };
})()`;

/**
 * Local full-text search of pages read ("c " in the command bar). The text of each
 * page is read once it has loaded and handed to the utility process, which keeps the
 * index on this computer only (fulltext.json in the profile). Pages of private
 * (locked) spaces are never read, the same rule as history; removing a page from
 * history or clearing history removes it here too.
 */
export class FullText {
  private readonly c: Controller;
  private readonly timers = new Map<TabId, NodeJS.Timeout>();
  private readonly last = new Map<TabId, string>();

  constructor(c: Controller) {
    this.c = c;
  }

  init(): void {
    ipcMain.handle('content', async (_e, raw: unknown): Promise<FullTextHit[]> => {
      const q = raw && typeof raw === 'object' ? (raw as { query?: unknown; limit?: unknown }) : {};
      const query = typeof q.query === 'string' ? q.query.slice(0, 200) : '';
      const limit = typeof q.limit === 'number' ? Math.min(100, Math.max(1, q.limit)) : 20;
      if (!this.enabled || query.trim().length < 2 || !worker.available) return [];
      try {
        return await worker.call('index.search', { query, limit }, 5_000);
      } catch {
        return [];
      }
    });
  }

  private get enabled(): boolean {
    return this.c.state.settings.pageSearch !== false;
  }

  /** A tab finished loading: read its text a moment later, once per address. */
  loaded(id: TabId, wc: WebContents): void {
    if (!this.enabled) return;
    const url = wc.getURL();
    if (!/^https?:/i.test(url) || this.last.get(id) === url) return;
    clearTimeout(this.timers.get(id));
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        void this.capture(id, wc, url);
      }, CAPTURE_DELAY),
    );
  }

  /** The tab is gone: forget its pending read. */
  closed(id: TabId): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.last.delete(id);
  }

  forget(url: string): void {
    if (worker.available) worker.post('index.remove', { urls: [url] });
  }

  clear(): void {
    if (worker.available) worker.post('index.clear', {});
  }

  /** on quit: save what the worker has not saved yet (never starts it just for this) */
  flush(): void {
    if (worker.running) worker.post('index.flush', {});
  }

  private async capture(id: TabId, wc: WebContents, url: string): Promise<void> {
    if (wc.isDestroyed() || wc.getURL() !== url || !worker.available) return;
    const tab = this.c.state.tabs[id];
    if (!tab || spaceOfTab(this.c.state, tab).lock) return;
    try {
      const got = (await wc.executeJavaScriptInIsolatedWorld(CAPTURE_WORLD, [{ code: CAPTURE_SCRIPT }])) as { title?: unknown; text?: unknown } | null;
      if (!got || typeof got.text !== 'string' || got.text.trim().length < 80) return;
      // the space may have been locked while the script ran
      const now = this.c.state.tabs[id];
      if (!now || spaceOfTab(this.c.state, now).lock) return;
      this.last.set(id, url);
      worker.post('index.put', { url, title: typeof got.title === 'string' ? got.title : '', text: got.text, at: Date.now() });
    } catch {
      /* navigated away, crashed or closed meanwhile */
    }
  }
}
