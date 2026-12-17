import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/main/store.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('debounced saves are written asynchronously, newest wins, no temporary files left', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chord-store-'));
  const file = join(dir, 'state.json');
  const store = new Store<{ n: number }>(file, 5);
  for (let n = 1; n <= 5; n++) store.save({ n });
  await wait(60);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { n: 5 });
  assert.deepEqual(readdirSync(dir), ['state.json']);
});

test('flush on quit commits a write still in flight and beats it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chord-store-'));
  const file = join(dir, 'state.json');
  const store = new Store<{ n: number }>(file, 1);
  store.save({ n: 1 });
  await wait(3); // the debounced write has started
  store.save({ n: 2 });
  store.flush();
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { n: 2 });
  await wait(60); // the stale asynchronous write must not overwrite it
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { n: 2 });
  assert.deepEqual(readdirSync(dir), ['state.json']);
});

test('flush with nothing new still writes the data of an unfinished write', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chord-store-'));
  const file = join(dir, 'state.json');
  const store = new Store<{ n: number }>(file, 1_000);
  store.save({ n: 7 });
  store.flush();
  assert.deepEqual(new Store(file).load(), { n: 7 });
});

test('a damaged file is kept aside before a fresh one replaces it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chord-store-'));
  const file = join(dir, 'state.json');
  writeFileSync(file, '{"spaces": [ broken');
  const store = new Store<{ n: number }>(file);
  assert.equal(store.load(), null);
  const kept = readdirSync(dir).filter((f) => f.startsWith('state.json.broken-'));
  assert.equal(kept.length, 1);
  assert.equal(readFileSync(join(dir, kept[0]), 'utf8'), '{"spaces": [ broken');
});
