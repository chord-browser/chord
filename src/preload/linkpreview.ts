// Link previews in pages: hold Shift over a link and a card tells what is behind it
// (see src/main/preview.ts). The card lives in a closed shadow root, so the page's
// styles cannot reach it and its scripts cannot read it.

interface Card {
  url: string;
  finalUrl: string;
  title: string;
  description: string;
  site: string;
  image: string;
  kind: string;
  error?: string;
  canSummarize: boolean;
}

type Invoke = (channel: string, ...args: unknown[]) => Promise<unknown>;

const WIDTH = 340;
const DELAY = 220;

const CSS = `
:host { all: initial; }
.card { position: fixed; z-index: 2147483647; width: ${WIDTH}px; box-sizing: border-box; border-radius: 12px; overflow: hidden;
  font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; color: #1d1d1f; background: #fff;
  box-shadow: 0 12px 40px rgba(0,0,0,.22), 0 0 0 1px rgba(0,0,0,.08); pointer-events: none; opacity: 0; transform: translateY(4px);
  transition: opacity .12s ease, transform .12s ease; }
.card.on { opacity: 1; transform: none; }
.img { display: block; width: 100%; height: 150px; object-fit: cover; background: #eee; }
.body { padding: 10px 12px 12px; }
.site { font-size: 11px; color: #6e6e73; text-transform: uppercase; letter-spacing: .04em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.title { margin-top: 2px; font-weight: 600; font-size: 14px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.desc { margin-top: 4px; color: #424245; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.sum { margin-top: 8px; padding-top: 8px; border-top: 1px solid rgba(0,0,0,.08); color: #1d1d1f; }
.sum::before { content: "✦ "; color: #8e6cf0; }
.muted { color: #8e8e93; }
.url { margin-top: 6px; font-size: 11px; color: #8e8e93; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
@media (prefers-color-scheme: dark) {
  .card { color: #f5f5f7; background: #2c2c2e; box-shadow: 0 12px 40px rgba(0,0,0,.5), 0 0 0 1px rgba(255,255,255,.1); }
  .img { background: #3a3a3c; } .site, .url, .muted { color: #98989d; } .desc { color: #d1d1d6; } .sum { color: #f5f5f7; border-top-color: rgba(255,255,255,.1); }
}`;

export function installLinkPreviews(invoke: Invoke): void {
  let host: HTMLElement | null = null;
  let root: ShadowRoot | null = null;
  let link: HTMLAnchorElement | null = null;
  let shown = '';
  let timer = 0;
  let shift = false;
  let seq = 0;

  const linkOf = (t: EventTarget | null): HTMLAnchorElement | null => {
    const el = t instanceof Element ? t.closest('a[href]') : null;
    return el instanceof HTMLAnchorElement && /^https?:/i.test(el.href) ? el : null;
  };

  const hide = () => {
    window.clearTimeout(timer);
    seq++;
    shown = '';
    root?.querySelector('.card')?.classList.remove('on');
  };

  const el = (tag: string, cls: string, text?: string) => {
    const e = document.createElement(tag);
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  const place = (card: HTMLElement, a: HTMLAnchorElement) => {
    const r = a.getBoundingClientRect();
    const h = card.offsetHeight || 120;
    const below = r.bottom + 8 + h < window.innerHeight || r.top - 8 - h < 0;
    card.style.top = `${below ? r.bottom + 8 : r.top - 8 - h}px`;
    card.style.left = `${Math.max(8, Math.min(window.innerWidth - WIDTH - 8, r.left))}px`;
  };

  const render = (a: HTMLAnchorElement, c: Card | null, state: 'loading' | 'ready') => {
    if (!host) {
      host = document.createElement('chord-link-preview');
      root = host.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = CSS;
      root.append(style);
    }
    if (!host.isConnected) document.documentElement.append(host);
    root!.querySelector('.card')?.remove();
    const card = el('div', 'card');
    if (c?.image) {
      const img = document.createElement('img');
      img.className = 'img';
      img.referrerPolicy = 'no-referrer';
      img.src = c.image;
      img.onerror = () => {
        img.remove();
        if (link) place(card, link);
      };
      img.onload = () => link && place(card, link);
      card.append(img);
    }
    const body = el('div', 'body');
    let shownHost = '';
    try {
      shownHost = new URL(c?.finalUrl || a.href).hostname.replace(/^www\./, '');
    } catch {
      /* none */
    }
    body.append(el('div', 'site', c?.site || shownHost));
    body.append(el('div', 'title', c ? c.title : a.textContent?.trim() || shownHost));
    if (state === 'loading') body.append(el('div', 'desc muted', 'Looking…'));
    else if (c?.error) body.append(el('div', 'desc muted', c.error));
    else if (c?.description) body.append(el('div', 'desc', c.description));
    if (c?.canSummarize) body.append(el('div', 'sum muted', 'Summarizing…'));
    if (c && c.finalUrl !== a.href) body.append(el('div', 'url', `→ ${c.finalUrl}`));
    card.append(body);
    root!.append(card);
    place(card, a);
    requestAnimationFrame(() => card.classList.add('on'));
    return card;
  };

  const show = (a: HTMLAnchorElement) => {
    const url = a.href;
    if (shown === url) return;
    shown = url;
    const mine = ++seq;
    window.clearTimeout(timer);
    timer = window.setTimeout(async () => {
      if (mine !== seq) return;
      render(a, null, 'loading');
      const c = (await invoke('link:preview', url).catch(() => null)) as Card | null;
      if (mine !== seq) return;
      if (!c) return hide(); // previews are off
      const card = render(a, c, 'ready');
      if (!c.canSummarize) return;
      const text = (await invoke('link:summary', url).catch(() => '')) as string;
      if (mine !== seq) return;
      const sum = card.querySelector('.sum');
      if (!sum) return;
      if (text) {
        sum.textContent = text;
        sum.classList.remove('muted');
      } else sum.remove();
      place(card, a);
    }, DELAY);
  };

  document.addEventListener(
    'mouseover',
    (e) => {
      const a = linkOf(e.target);
      if (a === link) return;
      link = a;
      if (!a) return hide();
      if (e.shiftKey) show(a);
      else if (shown) hide();
    },
    { capture: true, passive: true },
  );
  window.addEventListener(
    'keydown',
    (e) => {
      const typing = (() => {
        const f = document.activeElement as HTMLElement | null;
        return !!f && (f.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(f.tagName));
      })();
      if (e.key === 'Shift' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !typing) {
        shift = true;
        if (link && link.isConnected) show(link);
      } else if (e.key === 'Escape') hide();
      else if (shift) hide(); // Shift was for typing a capital, not for a preview
    },
    true,
  );
  window.addEventListener('keyup', (e) => e.key === 'Shift' && (shift = false), true);
  for (const ev of ['scroll', 'mousedown', 'blur', 'pagehide']) window.addEventListener(ev, hide, { capture: true, passive: true });
}
