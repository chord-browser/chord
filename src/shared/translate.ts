/**
 * Page translation. The page's visible text is taken a block at a time (a text node is
 * a segment), sent in batches to the engine of Settings → General → Translation (the
 * model of Settings → AI, or a LibreTranslate server) and put back in place; the
 * originals stay in the page so "Show Original" is instant.
 */

export type TranslateEngine = 'ai' | 'libretranslate';

export interface TranslateSettings {
  engine: TranslateEngine;
  /** language code to translate into; "" follows Chord's language */
  target: string;
  /** LibreTranslate server, e.g. https://libretranslate.com or http://localhost:5000 */
  server: string;
}

export const LANGUAGES: [string, string][] = [
  ['ar', 'Arabic'], ['ca', 'Catalan'], ['zh', 'Chinese'], ['cs', 'Czech'], ['da', 'Danish'], ['nl', 'Dutch'], ['en', 'English'],
  ['fi', 'Finnish'], ['fr', 'French'], ['de', 'German'], ['el', 'Greek'], ['he', 'Hebrew'], ['hi', 'Hindi'], ['hu', 'Hungarian'],
  ['id', 'Indonesian'], ['it', 'Italian'], ['ja', 'Japanese'], ['ko', 'Korean'], ['no', 'Norwegian'], ['pl', 'Polish'],
  ['pt', 'Portuguese'], ['ro', 'Romanian'], ['ru', 'Russian'], ['es', 'Spanish'], ['sv', 'Swedish'], ['tr', 'Turkish'],
  ['uk', 'Ukrainian'], ['vi', 'Vietnamese'],
];

export function languageName(code: string): string {
  return LANGUAGES.find(([c]) => c === code)?.[1] ?? code;
}

export function defaultTranslate(): TranslateSettings {
  return { engine: 'ai', target: '', server: '' };
}

export function cleanTranslate(raw: unknown): TranslateSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<TranslateSettings>;
  return {
    engine: r.engine === 'libretranslate' ? 'libretranslate' : 'ai',
    target: typeof r.target === 'string' && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(r.target) ? r.target : '',
    server: typeof r.server === 'string' && /^https?:\/\/[^\s]{1,200}$/i.test(r.server.trim()) ? r.server.trim().replace(/\/+$/, '') : '',
  };
}

/** Segments grouped into batches of at most maxChars (a longer segment goes alone). */
export function batches(segments: string[], maxChars = 2500, maxItems = 60): number[][] {
  const out: number[][] = [];
  let cur: number[] = [];
  let size = 0;
  segments.forEach((s, i) => {
    if (cur.length && (size + s.length > maxChars || cur.length >= maxItems)) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(i);
    size += s.length;
  });
  if (cur.length) out.push(cur);
  return out;
}

export function translateSystem(target: string): string {
  return `You translate web pages into ${languageName(target)}. You get a JSON array of text fragments from one page, in reading order. Answer with only a JSON array of strings: the same number of items, in the same order, each one translated into ${languageName(target)}. Keep leading and trailing spaces, numbers, names, URLs and code as they are. A fragment already in ${languageName(target)}, or that should not be translated, comes back unchanged. No commentary, no markdown fences.`;
}

/** The model's answer as exactly n strings, or null when it cannot be trusted. */
export function parseTranslation(answer: string, n: number): string[] | null {
  const start = answer.indexOf('[');
  const end = answer.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  try {
    const arr = JSON.parse(answer.slice(start, end + 1)) as unknown;
    if (!Array.isArray(arr) || arr.length !== n || !arr.every((x) => typeof x === 'string')) return null;
    return arr as string[];
  } catch {
    return null;
  }
}

/** Keep the original's leading and trailing whitespace, which separates it from its neighbours. */
export function keepSpacing(original: string, translated: string): string {
  const lead = /^\s*/.exec(original)![0];
  const trail = /\s*$/.exec(original)![0];
  return `${lead}${translated.trim()}${trail}`;
}
