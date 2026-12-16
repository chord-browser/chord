import type { FeedItem } from '../shared/feed.ts';
import type { FullTextDoc, FullTextHit } from '../shared/fulltext.ts';

/**
 * What the main process can ask the utility process (src/worker/index.ts).
 * Each request carries an id; the answer comes back with the same id.
 */
export interface WorkerOps {
  /** where the worker keeps its files (the profile folder) */
  init: { args: { dir: string }; result: void };
  'feed.parse': { args: { text: string; url: string }; result: { title: string; items: FeedItem[] } | null };
  'feed.github': { args: { text: string }; result: FeedItem[] };
  'feed.discover': { args: { html: string; url: string }; result: string[] };
  'index.put': { args: FullTextDoc; result: void };
  'index.remove': { args: { urls: string[] }; result: void };
  'index.clear': { args: Record<string, never>; result: void };
  'index.search': { args: { query: string; limit?: number }; result: FullTextHit[] };
  'index.stats': { args: Record<string, never>; result: { docs: number } };
  'index.flush': { args: Record<string, never>; result: void };
}

export type WorkerOp = keyof WorkerOps;

export interface WorkerRequest<K extends WorkerOp = WorkerOp> {
  id: number;
  op: K;
  args: WorkerOps[K]['args'];
}

export type WorkerResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };
