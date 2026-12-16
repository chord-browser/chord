/**
 * Chord's utility process. CPU work that would otherwise stall the main process
 * (and with it every window, since the main process drives all UI): parsing feeds
 * and keeping the local full-text index of pages read. It has no UI and no network
 * of its own; the main process fetches and hands it text.
 *
 * Started and restarted by src/main/worker.ts; requests and answers are described in
 * protocol.ts.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { discoverFeeds, parseFeed, parseGitHubStars } from '../shared/feed.ts';
import { FullTextIndex } from '../shared/fulltext.ts';
import type { WorkerOp, WorkerOps, WorkerRequest, WorkerResponse } from './protocol.ts';

const SAVE_DELAY = 5_000;

const index = new FullTextIndex();
let file: string | null = null;
let saveTimer: NodeJS.Timeout | null = null;

function scheduleSave(): void {
  if (!saveTimer) saveTimer = setTimeout(save, SAVE_DELAY);
}

function save(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  if (!file) return;
  try {
    writeFileSync(file + '.tmp', JSON.stringify(index));
    renameSync(file + '.tmp', file);
  } catch (err) {
    console.error('[worker] could not save the full-text index:', err);
  }
}

type Handlers = { [K in WorkerOp]: (args: WorkerOps[K]['args']) => WorkerOps[K]['result'] };

const handlers: Handlers = {
  init: ({ dir }) => {
    mkdirSync(dir, { recursive: true });
    file = join(dir, 'fulltext.json');
    try {
      index.load(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
      /* first run, or an unreadable file: start empty */
    }
  },
  'feed.parse': ({ text, url }) => parseFeed(text, url),
  'feed.github': ({ text }) => parseGitHubStars(text),
  'feed.discover': ({ html, url }) => discoverFeeds(html, url),
  'index.put': (doc) => {
    index.put(doc);
    scheduleSave();
  },
  'index.remove': ({ urls }) => {
    for (const u of urls) index.remove(u);
    scheduleSave();
  },
  'index.clear': () => {
    index.clear();
    save();
  },
  'index.search': ({ query, limit }) => index.search(query, limit),
  'index.stats': () => ({ docs: index.size }),
  'index.flush': () => save(),
};

const port = process.parentPort;
port.on('message', (e: { data: WorkerRequest }) => {
  const { id, op, args } = e.data;
  let reply: WorkerResponse;
  try {
    const handler = handlers[op] as (a: unknown) => unknown;
    if (!handler) throw new Error(`unknown op ${String(op)}`);
    reply = { id, ok: true, result: handler(args) };
  } catch (err) {
    reply = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  port.postMessage(reply);
});
