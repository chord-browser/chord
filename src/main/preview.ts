import { ipcMain, type Session } from 'electron';
import { kindOf, parsePreview, PREVIEW_MAX_BYTES, SUMMARY_SYSTEM, summaryPrompt, type LinkPreviewData } from '../shared/preview.ts';
import { recordMainError } from './diagnostics.ts';
import type { Controller } from './controller.ts';

const CACHE = 120;
const FETCH_TIMEOUT = 8_000;
const SUMMARY_TIMEOUT = 30_000;

/** What the page's card gets: the preview without the page text. */
export type PreviewCard = Omit<LinkPreviewData, 'text'> & { canSummarize: boolean };

/**
 * Link previews (hold Shift over a link). The page is fetched without cookies or other
 * credentials, so a preview never acts as you on the site (a "log out" or "delete" link
 * stays harmless) and nothing personal is in what it shows. With Settings → Link
 * previews on "with a summary", the start of its text goes to the AI model of Settings →
 * AI for two sentences about it; nothing goes anywhere otherwise.
 */
export class LinkPreviews {
  private readonly c: Controller;
  private readonly cache = new Map<string, Promise<LinkPreviewData>>();
  private readonly summaries = new Map<string, Promise<string>>();

  constructor(c: Controller) {
    this.c = c;
  }

  init(): void {
    ipcMain.handle('link:preview', (event, url: unknown) => {
      if (this.mode === 'off' || !this.fromPage(event.sender) || !isWeb(url)) return null;
      return this.preview(url, event.sender.session).then((p) => this.card(p));
    });
    ipcMain.handle('link:summary', async (event, url: unknown) => {
      if (this.mode !== 'summary' || !this.fromPage(event.sender) || !isWeb(url) || !this.c.ai.configured()) return '';
      try {
        return await this.summary(url, event.sender.session);
      } catch (err) {
        return `(no summary: ${err instanceof Error ? err.message : String(err)})`.slice(0, 200);
      }
    });
  }

  private get mode(): 'off' | 'card' | 'summary' {
    return this.c.state.settings.linkPreview ?? 'card';
  }

  /** Only pages in tabs, Little windows and Peek ask; never a Chord page. */
  private fromPage(wc: Electron.WebContents): boolean {
    return Boolean(this.c.tabs.tabIdOf(wc)) || this.c.little.owns(wc) || this.c.peek.owns(wc);
  }

  private card(p: LinkPreviewData): PreviewCard {
    const { text: _text, ...rest } = p;
    return { ...rest, canSummarize: this.mode === 'summary' && this.c.ai.configured() && p.kind === 'page' && !p.error };
  }

  preview(url: string, session: Session): Promise<LinkPreviewData> {
    let p = this.cache.get(url);
    if (!p) {
      p = fetchPreview(url, session);
      this.cache.set(url, p);
      if (this.cache.size > CACHE) this.cache.delete(this.cache.keys().next().value!);
      // a failure is not worth keeping for long: try again on the next hover after a minute
      void p.then((r) => r.error && setTimeout(() => this.cache.get(url) === p && this.cache.delete(url), 60_000).unref());
    }
    return p;
  }

  private summary(url: string, session: Session): Promise<string> {
    let s = this.summaries.get(url);
    if (!s) {
      s = this.preview(url, session).then(async (p) => {
        if (p.error || p.kind !== 'page' || !(p.text || p.description)) return '';
        return this.c.ai.ask(SUMMARY_SYSTEM, summaryPrompt(p), AbortSignal.timeout(SUMMARY_TIMEOUT), 200);
      });
      this.summaries.set(url, s);
      if (this.summaries.size > CACHE) this.summaries.delete(this.summaries.keys().next().value!);
      s.catch(() => this.summaries.delete(url));
    }
    return s;
  }
}

function isWeb(url: unknown): url is string {
  return typeof url === 'string' && url.length < 4000 && /^https?:\/\//i.test(url);
}

async function fetchPreview(url: string, session: Session): Promise<LinkPreviewData> {
  const fallback = (error: string, finalUrl = url): LinkPreviewData => {
    let host = '';
    try {
      host = new URL(finalUrl).hostname.replace(/^www\./, '');
    } catch {
      /* none */
    }
    return { url, finalUrl, title: host, description: '', site: host, image: '', kind: 'page', error };
  };
  try {
    const res = await session.fetch(url, {
      credentials: 'omit',
      redirect: 'follow',
      headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    });
    const finalUrl = res.url || url;
    if (!res.ok) return fallback(`The site answered ${res.status}`, finalUrl);
    const kind = kindOf(res.headers.get('content-type') ?? '');
    if (kind !== 'page') {
      void res.body?.cancel();
      const p = fallback('', finalUrl);
      const size = Number(res.headers.get('content-length')) || 0;
      return { ...p, kind, error: undefined, description: size ? `${kind} · ${(size / 1_048_576).toFixed(size > 10_485_760 ? 0 : 1)} MB` : kind, title: decodeURIComponent(new URL(finalUrl).pathname.split('/').pop() || p.title) };
    }
    const html = await readCapped(res, PREVIEW_MAX_BYTES);
    return parsePreview(url, finalUrl, html);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/abort|timeout/i.test(msg)) recordMainError('link preview', err);
    return fallback(/abort|timeout/i.test(msg) ? 'The site took too long' : 'Could not reach the site');
  }
}

/** The body as text, up to max bytes (enough for the head and the start of the article). */
async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < max) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    size += value.length;
  }
  void reader.cancel().catch(() => {});
  const buf = Buffer.concat(chunks).subarray(0, max);
  const charset = /charset=([\w-]+)/i.exec(res.headers.get('content-type') ?? '')?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 4096).toString('latin1'))?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset.toLowerCase()).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}
