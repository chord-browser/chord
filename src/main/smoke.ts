import { app, session, type WebContents } from 'electron';
import { writeFileSync } from 'node:fs';
import type { Controller } from './controller.ts';
import { failedInits, mainErrorTexts, startupMarks } from './diagnostics.ts';
import { worker } from './worker.ts';
import { menuShortcuts } from './menu.ts';

/**
 * Smoke test mode, for CI (scripts/smoke.mjs). Set CHORD_SMOKE_REPORT to a file path and
 * Chord starts as usual, then checks that a window appeared, that a page loads in a
 * tab, that the utility process answers and that the page reached the full-text index;
 * it writes what it saw to that file as JSON and quits with 0 (all good) or 1.
 *
 * CHORD_SMOKE_PROFILE is the profile folder to use (a fresh one, so nothing of the
 * user's is touched) and CHORD_SMOKE_URL the page to open; CHORD_SMOKE_WORD is a word
 * that page contains.
 */
export const SMOKE = {
  report: process.env.CHORD_SMOKE_REPORT ?? '',
  profile: process.env.CHORD_SMOKE_PROFILE ?? '',
  url: process.env.CHORD_SMOKE_URL ?? '',
  word: process.env.CHORD_SMOKE_WORD ?? '',
};

/** What pages said while the smoke test ran: a page hook that failed to install shows up here. */
const pageProblems: string[] = [];
if (SMOKE.report) {
  app.on('web-contents-created', (_e, wc: WebContents) => {
    wc.on('console-message', (e) => {
      const { message } = e as unknown as { message: string };
      if (/hook not installed|is not defined/i.test(message)) pageProblems.push(`${wc.getURL()}: ${message}`.slice(0, 300));
    });
    wc.on('preload-error', (_ev, path, err) => pageProblems.push(`preload ${path}: ${err.message}`.slice(0, 300)));
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (await check()) return true;
    } catch {
      /* not yet */
    }
    await sleep(250);
  }
  return false;
}

export async function runSmoke(c: Controller): Promise<void> {
  const result: Record<string, unknown> = {};
  const checks: Record<string, boolean> = {};
  try {
    checks.windowShown = await until(() => [...c.windows.values()].some((w) => w.alive() && w.win.isVisible()), 30_000);
    // the deferred start-up runs right after the first window, or 3 s after launch
    await sleep(4_000);
    if (SMOKE.url) {
      c.apply({ type: 'tab.new', url: SMOKE.url, activate: true });
      checks.pageLoaded = await until(() => Object.values(c.state.tabs).some((t) => t.url.startsWith(SMOKE.url) && t.awake && !t.loading && Boolean(t.title)), 30_000);
      result.tabs = Object.values(c.state.tabs).map((t) => ({ url: t.url, title: t.title, awake: t.awake, loading: Boolean(t.loading) }));
    }
    checks.worker = await until(async () => typeof (await worker.call('index.stats', {}, 5_000)).docs === 'number', 15_000);
    if (SMOKE.url && SMOKE.word) {
      checks.pageSearch = await until(async () => (await worker.call('index.search', { query: SMOKE.word }, 5_000)).length > 0, 20_000);
    }
    if (SMOKE.url) {
      // a link preview of the same page, fetched without credentials
      const p = await c.previews.preview(SMOKE.url, session.defaultSession);
      result.preview = { title: p.title, error: p.error ?? '' };
      checks.linkPreview = p.title === 'Smoke test page' && !p.error;
    }
    // every menu shortcut has an id, and the ones the code relies on exist
    const keys = menuShortcuts();
    result.shortcuts = keys.length;
    checks.shortcuts = keys.length >= 30 && new Set(keys.map((k) => k.id)).size === keys.length && keys.some((k) => k.id === 'file.close-tab');
  } catch (err) {
    result.exception = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
  }
  if (SMOKE.url) {
    // the page hooks (media, calls, passkeys, privacy) installed and talking to Chord
    const tab = Object.values(c.state.tabs).find((t) => t.url.startsWith(SMOKE.url));
    const wc = tab ? c.tabs.get(tab.id)?.webContents : undefined;
    if (wc) checks.pageHooks = (await wc.executeJavaScript(`Boolean(window[Symbol.for('chord.smart')]) && typeof navigator.mediaDevices?.getUserMedia === 'function'`).catch(() => false)) === true;
  }
  checks.noPageProblems = pageProblems.length === 0;
  result.pageProblems = pageProblems;
  const failed = failedInits();
  const errors = mainErrorTexts();
  checks.noFailedInits = failed.length === 0;
  checks.noMainErrors = errors.length === 0;
  const ok = Object.values(checks).every(Boolean) && !result.exception;
  Object.assign(result, { ok, checks, failedInits: failed, mainErrors: errors, marks: startupMarks(), version: app.getVersion(), electron: process.versions.electron });
  writeFileSync(SMOKE.report, JSON.stringify(result, null, 2));
  c.flush();
  app.exit(ok ? 0 : 1);
}
