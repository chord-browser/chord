import { net } from 'electron';
import { discoverFeeds, feedGuesses, parseFeed, parseGitHubStars, type FeedItem } from '../shared/feed.ts';
import { worker } from './worker.ts';

/**
 * Fetching feeds, shared by curated mode, live folders and the reader. The network
 * request stays here (it goes through the default session: proxy, DNS over HTTPS,
 * Shields); parsing, which is CPU work on documents of hundreds of kilobytes, happens
 * in the utility process, or here when the worker is not available.
 */

type Parsed = { title: string; items: FeedItem[] } | null;

async function parse(text: string, url: string): Promise<Parsed> {
  if (worker.available) {
    try {
      return await worker.call('feed.parse', { text, url });
    } catch {
      /* the worker went away mid-call: parse here */
    }
  }
  return parseFeed(text, url);
}

async function parseStars(text: string): Promise<FeedItem[]> {
  if (worker.available) {
    try {
      return await worker.call('feed.github', { text });
    } catch {
      /* fall through */
    }
  }
  return parseGitHubStars(text);
}

async function discover(html: string, url: string): Promise<string[]> {
  if (worker.available) {
    try {
      return await worker.call('feed.discover', { html, url });
    } catch {
      /* fall through */
    }
  }
  return discoverFeeds(html, url);
}

export const FETCH_TIMEOUT = 15_000;
export const FEED_HEADERS = { Accept: 'application/rss+xml, application/atom+xml, application/feed+json, application/json, text/xml, application/xml;q=0.9, text/html;q=0.8, */*;q=0.5', 'User-Agent': 'Chord (feed reader)' };

export async function fetchFeed(feed: string, kind: 'feed' | 'github' = 'feed'): Promise<{ title: string; items: FeedItem[] }> {
  const headers: Record<string, string> = kind === 'github' ? { Accept: 'application/vnd.github.star+json', 'User-Agent': 'Chord' } : FEED_HEADERS;
  const res = await net.fetch(feed, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT) });
  if (!res.ok) throw new Error(`${new URL(feed).hostname} answered ${res.status}`);
  const text = await res.text();
  if (kind === 'github') {
    const user = /users\/([^/]+)\//.exec(feed)?.[1] ?? 'GitHub';
    return { title: `${user} on GitHub`, items: await parseStars(text) };
  }
  const parsed = await parse(text, feed);
  if (!parsed) throw new Error('Not a feed (RSS, Atom or JSON Feed).');
  return parsed;
}

export async function isFeed(url: string): Promise<boolean> {
  try {
    const res = await net.fetch(url, { headers: FEED_HEADERS, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return false;
    const text = (await res.text()).slice(0, 200_000);
    return (await parse(text, url)) !== null;
  } catch {
    return false;
  }
}

/** Fetch a page and find its feed: advertised links first, then the usual places. */
export async function discoverFeed(pageUrl: string): Promise<string | null> {
  try {
    const res = await net.fetch(pageUrl, { headers: FEED_HEADERS, signal: AbortSignal.timeout(FETCH_TIMEOUT) });
    const text = await res.text();
    if (await parse(text.slice(0, 200_000), pageUrl)) return pageUrl; // it was a feed after all
    for (const url of await discover(text, pageUrl)) if (await isFeed(url)) return url;
  } catch {
    /* page unreachable: still try the guesses */
  }
  for (const url of feedGuesses(pageUrl)) if (await isFeed(url)) return url;
  return null;
}
