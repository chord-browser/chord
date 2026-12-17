/**
 * Link previews: what a card says about a page before you open it. The page is fetched
 * by the main process (no cookies) and read here with plain string work, no DOM: title,
 * description, image and site name from its meta tags, and the start of its text for an
 * optional summary by the AI model of Settings → AI.
 */

export interface LinkPreviewData {
  url: string;
  /** where the link ended up after redirects */
  finalUrl: string;
  title: string;
  description: string;
  site: string;
  /** https only */
  image: string;
  /** "page", or what else it is: "PDF", "image", "video"… */
  kind: string;
  /** the start of the readable text, for the summary (never sent to the page) */
  text?: string;
  error?: string;
}

export const PREVIEW_MAX_BYTES = 1_500_000;
export const PREVIEW_TEXT = 6000;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', laquo: '«', raquo: '»', egrave: 'è', eacute: 'é', agrave: 'à', ograve: 'ò', ugrave: 'ù', igrave: 'ì', copy: '©' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const clean = (s: string, n: number) => {
  const t = decodeEntities(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

function attr(tag: string, name: string): string {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[2] ?? m[3] ?? m[4] ?? '') : '';
}

/** The content of <meta property|name="…"> for the first key found. */
function meta(head: string, keys: string[]): string {
  const tags = head.match(/<meta\b[^>]*>/gi) ?? [];
  for (const key of keys) {
    for (const tag of tags) {
      const k = (attr(tag, 'property') || attr(tag, 'name')).toLowerCase();
      if (k === key) {
        const v = attr(tag, 'content');
        if (v.trim()) return v;
      }
    }
  }
  return '';
}

/** The readable text of a page: its <article> or <main> if there is one, without scripts, styles and navigation. */
export function readableText(html: string): string {
  let body = /<article\b[\s\S]*?<\/article>/i.exec(html)?.[0] ?? /<main\b[\s\S]*?<\/main>/i.exec(html)?.[0] ?? /<body\b[\s\S]*<\/body>/i.exec(html)?.[0] ?? html;
  body = body
    .replace(/<(script|style|noscript|svg|template|iframe|nav|header|footer|aside|form)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|br|tr|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(body)
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 1)
    .join('\n')
    .slice(0, PREVIEW_TEXT);
}

export function parsePreview(url: string, finalUrl: string, html: string): LinkPreviewData {
  const head = /<head\b[\s\S]*?<\/head>/i.exec(html)?.[0] ?? html.slice(0, 200_000);
  let host = '';
  try {
    host = new URL(finalUrl).hostname.replace(/^www\./, '');
  } catch {
    /* keep empty */
  }
  const title = meta(head, ['og:title', 'twitter:title']) || /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] || '';
  const description = meta(head, ['og:description', 'twitter:description', 'description']);
  let image = meta(head, ['og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src']);
  try {
    image = image ? new URL(decodeEntities(image), finalUrl).href : '';
  } catch {
    image = '';
  }
  if (!/^https:\/\//i.test(image) || image.length > 2000) image = '';
  const text = readableText(html);
  // no description in the head: the first real paragraph of the text
  const firstParagraph = text.split('\n').find((l) => l.length >= 60) ?? '';
  return {
    url,
    finalUrl,
    title: clean(title, 160) || host,
    description: clean(description || firstParagraph, 300),
    site: clean(meta(head, ['og:site_name', 'application-name']), 60) || host,
    image,
    kind: 'page',
    text,
  };
}

/** What a non-HTML response is, from its content type. */
export function kindOf(contentType: string): string {
  const t = contentType.toLowerCase();
  if (t.includes('html') || t.includes('xhtml')) return 'page';
  if (t.includes('pdf')) return 'PDF';
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  if (t.includes('json') || t.includes('xml') || t.startsWith('text/')) return 'text';
  return 'file';
}

export const SUMMARY_SYSTEM = `You write the preview of a link for someone deciding whether to open it. In at most two short sentences (under 45 words), say what the page is and its main point or offer. Plain text, no preamble, no markdown, in the language of the page. If the text is not enough to tell, say what kind of page it is.`;

export function summaryPrompt(p: LinkPreviewData): string {
  return `Title: ${p.title}\nSite: ${p.site}\nURL: ${p.finalUrl}\nDescription: ${p.description || '(none)'}\n\nText of the page:\n${p.text ?? ''}`;
}
