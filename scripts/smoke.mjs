// Smoke test: starts the built app (dist/) on a throwaway profile, lets it open a page
// served from here, and fails unless Chord reports a window, a loaded page, a working
// utility process, the page in the full-text index and no start-up errors.
// See src/main/smoke.ts. On Linux without a display run it under xvfb-run.
//
//   npm run build && node scripts/smoke.mjs        (ELECTRON_BIN=… to pick a binary)
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const TIMEOUT = 120_000;
const WORD = 'garisenda';
const PAGE = `<!doctype html><meta charset="utf-8"><title>Smoke test page</title>
<h1>Two towers</h1><p>Bologna keeps about twenty medieval towers; the Garisenda and the
Asinelli tower are the best known. This page exists so the smoke test can find it again
in Chord's full-text index.</p>`;

const electron = process.env.ELECTRON_BIN || createRequire(import.meta.url)('electron');
const dir = mkdtempSync(join(tmpdir(), 'chord-smoke-'));
const report = join(dir, 'report.json');

const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(PAGE);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

const args = ['.'];
if (process.platform === 'linux') args.push('--no-sandbox', '--disable-gpu');
const child = spawn(electron, args, {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, CHORD_SMOKE_REPORT: report, CHORD_SMOKE_PROFILE: join(dir, 'profile'), CHORD_SMOKE_URL: url, CHORD_SMOKE_WORD: WORD },
});
let log = '';
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));
const timer = setTimeout(() => {
  console.error(`Chord did not finish within ${TIMEOUT / 1000}s`);
  child.kill('SIGKILL');
}, TIMEOUT);
const code = await new Promise((r) => child.on('exit', (c) => r(c)));
clearTimeout(timer);
server.close();

let result = null;
try {
  result = JSON.parse(readFileSync(report, 'utf8'));
} catch {
  /* no report: Chord crashed or hung */
}
rmSync(dir, { recursive: true, force: true });

if (result) console.log(JSON.stringify(result, null, 2));
if (!result || !result.ok || code !== 0) {
  console.error(`\nSmoke test FAILED (exit code ${code}). Chord's output:\n`);
  console.error(log.split('\n').filter((l) => !/dbus|bus\.cc|object_proxy|Fontconfig/.test(l)).slice(-60).join('\n'));
  process.exit(1);
}
console.log('\nSmoke test passed.');
