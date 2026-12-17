import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Debounced, atomic JSON persistence.
 *
 * Saves are written off the main thread's critical path: the value is serialized when
 * the debounce fires, the file is written asynchronously to a temporary name and then
 * renamed over the real one. Every write carries a generation number and only the
 * newest one is renamed into place, so a slow older write can never overwrite a newer
 * one. flush() stays synchronous: it is what runs on quit, and it also commits a write
 * that is still in flight.
 */
export class Store<T> {
  private pending: T | null = null;
  private timer: NodeJS.Timeout | null = null;
  private generation = 0;
  /** serialized data of the newest asynchronous write that has not been renamed in yet */
  private inFlight: string | null = null;

  private readonly file: string;
  private readonly delay: number;

  constructor(file: string, delay = 400) {
    this.file = file;
    this.delay = delay;
  }

  load(): unknown {
    let text: string;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch {
      return null; // no file yet
    }
    try {
      return JSON.parse(text);
    } catch {
      // a damaged file: keep it for recovery before it is overwritten by a fresh one
      this.backup();
      return null;
    }
  }

  /** Puts a copy of the file aside (file.broken-<time>) so a bad start never loses it. */
  backup(): void {
    try {
      if (existsSync(this.file)) copyFileSync(this.file, `${this.file}.broken-${Date.now()}`);
    } catch (err) {
      console.error('Could not keep a copy of', this.file, err);
    }
  }

  save(value: T): void {
    this.pending = value;
    if (!this.timer) this.timer = setTimeout(() => this.writeLater(), this.delay);
  }

  /** Writes synchronously whatever has not reached the disk yet. */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const data = this.pending !== null ? JSON.stringify(this.pending) : this.inFlight;
    this.pending = null;
    if (data === null) return;
    // any asynchronous write still running is now stale and will not be renamed in
    this.generation++;
    this.inFlight = null;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      writeFileSync(tmp, data);
      renameSync(tmp, this.file);
    } catch (err) {
      console.error('Could not save state:', err);
    }
  }

  private writeLater(): void {
    this.timer = null;
    if (this.pending === null) return;
    const data = JSON.stringify(this.pending);
    this.pending = null;
    const gen = ++this.generation;
    this.inFlight = data;
    const tmp = `${this.file}.${gen}.tmp`;
    void (async () => {
      try {
        await mkdir(dirname(this.file), { recursive: true });
        await writeFile(tmp, data);
        // checked and renamed in the same tick: nothing can slip in between
        if (gen === this.generation) {
          renameSync(tmp, this.file);
          this.inFlight = null;
        } else {
          await unlink(tmp).catch(() => {});
        }
      } catch (err) {
        console.error('Could not save state:', err);
        await unlink(tmp).catch(() => {});
      }
    })();
  }
}
