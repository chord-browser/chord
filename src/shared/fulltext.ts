/**
 * The local full-text index: the text of pages the user read, searchable from the
 * command bar ("c " scope). Pure and dependency-free: it runs in the utility process
 * (src/worker) and in tests.
 *
 * A plain scan over normalized text rather than an inverted index: a few thousand
 * pages of a few kilobytes each is tens of megabytes, scanned in milliseconds off the
 * main thread, and substring matching works the same in every language.
 */

export interface FullTextDoc {
  url: string;
  title: string;
  text: string;
  /** when the page was last read */
  at: number;
}

export interface FullTextHit {
  url: string;
  title: string;
  at: number;
  /** a piece of the page around the first match */
  snippet: string;
}

export const MAX_DOCS = 4000;
export const MAX_TEXT = 8000;

/** lower case, accents and repeated spaces removed: what queries are compared against */
export function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ');
}

/** Collapses whitespace and cuts a page's text to the size kept in the index. */
export function cleanPageText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}

/** fragments and tracking parameters do not make a different page */
export function indexKey(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|mc_)/i.test(k)) u.searchParams.delete(k);
    return u.href;
  } catch {
    return url;
  }
}

interface Entry extends FullTextDoc {
  norm: string;
  normTitle: string;
}

export class FullTextIndex {
  private readonly docs = new Map<string, Entry>();
  private readonly maxDocs: number;

  constructor(maxDocs = MAX_DOCS) {
    this.maxDocs = maxDocs;
  }

  get size(): number {
    return this.docs.size;
  }

  put(doc: FullTextDoc): void {
    const url = indexKey(doc.url);
    const text = cleanPageText(doc.text);
    if (!text) return;
    this.docs.delete(url); // re-inserted last: the Map keeps reading order
    this.docs.set(url, { url, title: doc.title, text, at: doc.at, norm: normalize(text), normTitle: normalize(doc.title) });
    while (this.docs.size > this.maxDocs) this.docs.delete(this.docs.keys().next().value!);
  }

  remove(url: string): void {
    this.docs.delete(indexKey(url));
  }

  clear(): void {
    this.docs.clear();
  }

  search(query: string, limit = 20): FullTextHit[] {
    const terms = normalize(query).split(' ').filter((t) => t.length > 1);
    if (!terms.length) return [];
    const phrase = terms.join(' ');
    const hits: { e: Entry; score: number; first: number }[] = [];
    for (const e of this.docs.values()) {
      let score = 0;
      let first = -1;
      let all = true;
      for (const t of terms) {
        const inTitle = e.normTitle.includes(t);
        const at = e.norm.indexOf(t);
        if (!inTitle && at < 0) {
          all = false;
          break;
        }
        if (inTitle) score += 3;
        if (at >= 0) {
          score += 1;
          if (first < 0 || at < first) first = at;
        }
      }
      if (!all) continue;
      if (terms.length > 1) {
        const p = e.norm.indexOf(phrase);
        if (p >= 0) {
          score += 4;
          first = p;
        }
      }
      hits.push({ e, score, first });
    }
    hits.sort((a, b) => b.score - a.score || b.e.at - a.e.at);
    return hits.slice(0, limit).map(({ e, first }) => ({ url: e.url, title: e.title, at: e.at, snippet: snippetOf(e.text, first) }));
  }

  toJSON(): FullTextDoc[] {
    return [...this.docs.values()].map(({ url, title, text, at }) => ({ url, title, text, at }));
  }

  load(raw: unknown): void {
    if (!Array.isArray(raw)) return;
    for (const d of raw) {
      if (d && typeof d.url === 'string' && typeof d.text === 'string') {
        this.put({ url: d.url, title: typeof d.title === 'string' ? d.title : '', text: d.text, at: typeof d.at === 'number' ? d.at : 0 });
      }
    }
  }
}

/**
 * About 160 characters around the match. normalize() only changes case, accents and
 * runs of spaces, and the stored text already has single spaces, so positions in the
 * normalized text are close enough to positions in the original.
 */
function snippetOf(text: string, at: number): string {
  if (at < 0) return text.slice(0, 160);
  const start = Math.max(0, at - 60);
  const end = Math.min(text.length, at + 100);
  return (start > 0 ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
}
