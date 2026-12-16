import { app, utilityProcess, type UtilityProcess } from 'electron';
import { join } from 'node:path';
import { DIST } from './paths.ts';
import type { WorkerOp, WorkerOps, WorkerRequest, WorkerResponse } from '../worker/protocol.ts';

const CALL_TIMEOUT = 20_000;
/** crashes within a minute after which the worker stays off and callers use their fallbacks */
const MAX_CRASHES = 3;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * The main-process side of the utility process (src/worker). Starts it on first use,
 * restarts it after a crash, and gives up after repeated crashes: every caller has an
 * in-process fallback, so a broken worker costs speed, never features.
 */
class WorkerClient {
  private proc: UtilityProcess | null = null;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  private crashes: number[] = [];
  private stopping = false;

  /** false once the worker crashed too often (or before the app is ready) */
  get available(): boolean {
    return app.isReady() && !this.stopping && this.crashes.length < MAX_CRASHES;
  }

  /** true while the process is up (calling never starts it from here) */
  get running(): boolean {
    return this.proc !== null;
  }

  call<K extends WorkerOp>(op: K, args: WorkerOps[K]['args'], timeout = CALL_TIMEOUT): Promise<WorkerOps[K]['result']> {
    const proc = this.ensure();
    if (!proc) return Promise.reject(new Error('worker unavailable'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`worker: ${op} timed out`));
      }, timeout);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      proc.postMessage({ id, op, args } satisfies WorkerRequest<K>);
    });
  }

  /** fire and forget */
  post<K extends WorkerOp>(op: K, args: WorkerOps[K]['args']): void {
    this.call(op, args).catch(() => {});
  }

  stop(): void {
    this.stopping = true;
    this.proc?.kill();
    this.proc = null;
  }

  private ensure(): UtilityProcess | null {
    if (this.proc) return this.proc;
    if (!this.available) return null;
    let proc: UtilityProcess;
    try {
      proc = utilityProcess.fork(join(DIST, 'worker.js'), [], { serviceName: 'Chord Worker', stdio: 'inherit' });
    } catch (err) {
      console.error('[worker] could not start; working without it:', err);
      this.crashes = Array.from({ length: MAX_CRASHES }, () => Date.now());
      return null;
    }
    this.proc = proc;
    proc.on('message', (msg: WorkerResponse) => {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error));
    });
    proc.on('exit', (code) => {
      if (this.proc === proc) this.proc = null;
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`worker exited (${code})`));
        this.pending.delete(id);
      }
      if (this.stopping) return;
      const now = Date.now();
      this.crashes = [...this.crashes.filter((t) => now - t < 60_000), now];
      console.error(`[worker] exited with code ${code}${this.available ? '; restarting on next use' : '; giving up'}`);
    });
    // the first message is always init: it sees the profile folder after any portable redirect
    const id = ++this.seq;
    proc.postMessage({ id, op: 'init', args: { dir: app.getPath('userData') } } satisfies WorkerRequest<'init'>);
    return proc;
  }
}

export const worker = new WorkerClient();
