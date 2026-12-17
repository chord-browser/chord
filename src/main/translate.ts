import { app, net } from 'electron';
import type { TabId } from '../shared/types.ts';
import { batches, cleanTranslate, keepSpacing, languageName, parseTranslation, translateSystem } from '../shared/translate.ts';
import { hostOf } from '../shared/url.ts';
import type { Controller } from './controller.ts';

/** a world of its own, apart from the page's scripts and Chord's other page work */
const WORLD = 1719;
const PARALLEL = 3;
const AI_TIMEOUT = 90_000;
const LT_TIMEOUT = 30_000;

/**
 * In the page (isolated world): window.__chordTr keeps the text nodes taken for
 * translation and their originals, and a small pill in a closed shadow root says how it
 * goes; clicking it, or translating again, puts the originals back.
 */
const PAGE_SETUP = `(() => {
  if (window.__chordTr) return;
  const S = window.__chordTr = { nodes: [], originals: [], done: [], state: 'original', cancel: false, host: null, root: null };
  S.pill = (text, clickable) => {
    if (!text) { if (S.host) S.host.remove(); return; }
    if (!S.host) {
      S.host = document.createElement('chord-translate');
      S.root = S.host.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = ':host{all:initial}.p{position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:360px;padding:8px 14px;border-radius:18px;font:12.5px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;color:#fff;background:rgba(30,30,32,.92);box-shadow:0 6px 24px rgba(0,0,0,.25);cursor:default;user-select:none}.p.c{cursor:pointer}.p.c:hover{background:rgba(50,50,54,.96)}';
      const p = document.createElement('div');
      p.className = 'p';
      p.onclick = () => { if (p.classList.contains('c')) S.restore(); };
      S.root.append(style, p);
    }
    if (!S.host.isConnected) document.documentElement.append(S.host);
    const p = S.root.querySelector('.p');
    p.textContent = text;
    p.classList.toggle('c', Boolean(clickable));
  };
  S.restore = () => {
    S.cancel = true;
    S.nodes.forEach((n, i) => { if (S.done[i] && n.isConnected) n.nodeValue = S.originals[i]; });
    S.nodes = []; S.originals = []; S.done = []; S.state = 'original';
    S.pill(null);
  };
})()`;

const COLLECT = `(() => {
  const S = window.__chordTr;
  if (S.state !== 'original') { S.restore(); return { restored: true }; }
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|CODE|PRE|TEXTAREA|INPUT|SELECT|OPTION|SVG|MATH|KBD|SAMP|VAR|TEMPLATE|IFRAME|CANVAS|CHORD-LINK-PREVIEW|CHORD-TRANSLATE)$/;
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      const t = n.nodeValue;
      if (!t || t.trim().length < 2 || !/\\p{L}/u.test(t)) return NodeFilter.FILTER_REJECT;
      for (let e = n.parentElement; e && e !== document.body; e = e.parentElement) {
        if (SKIP.test(e.tagName.toUpperCase()) || e.isContentEditable || e.getAttribute('translate') === 'no' || e.classList.contains('notranslate')) return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  let total = 0;
  for (let n = walker.nextNode(); n && nodes.length < 5000 && total < 250000; n = walker.nextNode()) { nodes.push(n); total += n.nodeValue.length; }
  // what is on screen goes first, so the reader sees it change right away
  const inView = [];
  const h = window.innerHeight;
  nodes.forEach((n, i) => { const r = n.parentElement && n.parentElement.getBoundingClientRect(); if (r && r.bottom > 0 && r.top < h) inView.push(i); });
  S.nodes = nodes; S.originals = nodes.map((n) => n.nodeValue); S.done = []; S.state = 'translating'; S.cancel = false;
  return { segments: S.originals, inView, lang: (document.documentElement.lang || '').toLowerCase() };
})()`;

const apply = (idx: number[], texts: string[]) => `(() => {
  const S = window.__chordTr;
  if (!S || S.cancel || S.state === 'original') return false;
  const idx = ${JSON.stringify(idx)}, texts = ${JSON.stringify(texts)};
  idx.forEach((i, k) => { const n = S.nodes[i]; if (n && n.isConnected && n.nodeValue === S.originals[i]) { n.nodeValue = texts[k]; S.done[i] = true; } });
  return true;
})()`;

const pill = (text: string | null, clickable = false, state?: string) =>
  `(() => { const S = window.__chordTr; if (!S) return; ${state ? `S.state = ${JSON.stringify(state)};` : ''} S.pill(${JSON.stringify(text)}, ${clickable}); })()`;

export class Translator {
  private readonly c: Controller;

  constructor(c: Controller) {
    this.c = c;
  }

  private get settings() {
    return cleanTranslate(this.c.state.settings.translate);
  }

  target(): string {
    return this.settings.target || app.getLocale().slice(0, 2).toLowerCase() || 'en';
  }

  /** Translate the tab's page, or put its original text back if it is translated. */
  async toggle(tabId: TabId | undefined): Promise<void> {
    const wc = tabId ? this.c.tabs.get(tabId)?.webContents : undefined;
    if (!wc || wc.isDestroyed() || !/^https?:|^file:/i.test(wc.getURL())) return;
    const run = (code: string) => wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]);
    await run(PAGE_SETUP);
    const page = (await run(COLLECT)) as { restored?: boolean; segments?: string[]; inView?: number[]; lang?: string };
    if (page.restored || !page.segments) return;
    const target = this.target();
    const name = languageName(target);
    const done = (text: string, clickable = false) => run(pill(text, clickable, clickable ? 'translated' : 'original')).catch(() => {});
    if (!page.segments.length) return void done('Nothing to translate on this page');
    if (page.lang && page.lang.split('-')[0] === target) return void done(`This page is already in ${name}`);
    const { engine, server } = this.settings;
    if (engine === 'ai' && !this.c.ai.configured()) return void done('Set up a model in Settings → AI to translate');
    if (engine === 'libretranslate' && !server) return void done('Add a LibreTranslate server in Settings → General');

    // the visible text first, then the rest in page order
    const order = [...new Set([...(page.inView ?? []), ...page.segments.map((_, i) => i)])];
    const groups = batches(order.map((i) => page.segments![i])).map((g) => g.map((k) => order[k]));
    let finished = 0;
    let failed = 0;
    let stopped = false;
    await run(pill(`Translating into ${name}…`));
    const next = async (): Promise<void> => {
      while (!stopped) {
        const group = groups.shift();
        if (!group) return;
        const originals = group.map((i) => page.segments![i]);
        try {
          const out = await this.translate(originals, target);
          const ok = await run(apply(group, out.map((t, k) => keepSpacing(originals[k], t))));
          if (!ok) stopped = true; // the original was asked for, or the page went away
        } catch (err) {
          failed++;
          if (failed === 1) console.warn('translate:', err instanceof Error ? err.message : err);
        }
        finished++;
        if (!stopped) await run(pill(`Translating into ${name}… ${Math.round(((finished) / (finished + groups.length)) * 100)}%`)).catch(() => (stopped = true));
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, next));
    if (stopped) return;
    if (failed === finished) return void done(`Could not translate: ${engine === 'ai' ? 'the model did not answer' : `${hostOf(server) || server} did not answer`}`);
    await done(`${failed ? 'Partly translated' : 'Translated'} into ${name} · click for the original`, true);
  }

  private async translate(texts: string[], target: string): Promise<string[]> {
    const { engine, server } = this.settings;
    if (engine === 'libretranslate') {
      const res = await net.fetch(`${server}/translate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: texts, source: 'auto', target, format: 'text' }),
        signal: AbortSignal.timeout(LT_TIMEOUT),
      });
      if (!res.ok) throw new Error(`LibreTranslate answered ${res.status}`);
      const data = (await res.json()) as { translatedText?: unknown };
      const out = data.translatedText;
      if (!Array.isArray(out) || out.length !== texts.length) throw new Error('LibreTranslate gave an unexpected answer');
      return out.map((t, i) => (typeof t === 'string' ? t : texts[i]));
    }
    const answer = await this.c.ai.ask(translateSystem(target), JSON.stringify(texts), AbortSignal.timeout(AI_TIMEOUT), 8000);
    const out = parseTranslation(answer, texts.length);
    if (!out) throw new Error('the model answered in an unexpected shape');
    return out;
  }
}
