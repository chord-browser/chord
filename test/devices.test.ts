import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceFile, deviceHistory, deviceTabs, parseDevice, remoteDevices, DEVICE_STALE_MS } from '../src/shared/devices.ts';
import { reduce, hydrate } from '../src/shared/model.ts';
import type { HistoryEntry, State } from '../src/shared/types.ts';

let n = 0;
const ctx = { now: 1_000_000, newId: () => `id${++n}` };

function withTabs(): State {
  let s = hydrate(null, ctx);
  s = reduce(s, { type: 'tab.new', url: 'https://example.org/a', activate: true }, ctx);
  s = reduce(s, { type: 'tab.new', url: 'https://example.org/a', activate: true }, ctx);
  s = reduce(s, { type: 'tab.new', url: 'chord://settings/', activate: true }, ctx);
  return s;
}

test('open tabs: web pages only, once each, private spaces left out', () => {
  const s = withTabs();
  const tabs = deviceTabs(s);
  assert.deepEqual(tabs.map((t) => t.url).filter((u) => u.includes('example')), ['https://example.org/a']);
  assert.ok(tabs.every((t) => t.url.startsWith('http')));
  const locked = structuredClone(s);
  for (const sp of locked.spaces) sp.lock = { salt: 'x', hash: 'y' } as never;
  assert.equal(deviceTabs(locked).filter((t) => t.space !== 'Favorites').length, 0);
});

test('history: only this computer\'s own visits of the last 30 days', () => {
  const now = 100 * 24 * 3600_000;
  const day = 24 * 3600_000;
  const entries: HistoryEntry[] = [
    { id: '1', url: 'https://a.example/', title: 'A', at: now - day },
    { id: '2', url: 'https://b.example/', title: 'B', at: now - 2 * day, device: 'Laptop' },
    { id: '3', url: 'chord://history/', title: 'H', at: now - 3 * day },
    { id: '4', url: 'https://old.example/', title: 'Old', at: now - 40 * day },
  ];
  assert.deepEqual(deviceHistory(entries, now)!.map((e) => e.url), ['https://a.example/']);
});

test('device files round-trip and junk is dropped', () => {
  const s = withTabs();
  const file = deviceFile('abcd1234', 'Desk', 'linux', s, [{ url: 'https://a.example/', title: 'A', at: 5 }], 42);
  const back = parseDevice(JSON.stringify(file))!;
  assert.equal(back.id, 'abcd1234');
  assert.equal(back.name, 'Desk');
  assert.deepEqual(back.tabs, file.tabs);
  assert.deepEqual(back.history, file.history);
  assert.equal(parseDevice('not json'), null);
  assert.equal(parseDevice(JSON.stringify({ ...file, id: '../x' })), null);
  const evil = parseDevice(JSON.stringify({ ...file, tabs: [{ url: 'javascript:alert(1)', title: 'x' }, { url: 'https://ok.example/', kind: 'weird' }] }))!;
  assert.deepEqual(evil.tabs.map((t) => [t.url, t.kind]), [['https://ok.example/', 'today']]);
});

test('computers not seen for a long time are not offered', () => {
  const now = DEVICE_STALE_MS * 2;
  const mk = (id: string, updatedAt: number) => ({ ...deviceFile(id, id, 'darwin', withTabs(), null, updatedAt) });
  const list = remoteDevices([mk('old1', 1), mk('new1', now - 1000), mk('new2', now - 10)], now);
  assert.deepEqual(list.map((d) => d.id), ['new2', 'new1']);
  assert.ok(!('history' in list[0]));
});

test('sync toggles: tabs on and history off unless chosen', () => {
  const s = hydrate(null, ctx);
  assert.equal(s.settings.sync.tabs, undefined);
  assert.equal(s.settings.sync.history, undefined);
  const r = hydrate({ ...s, settings: { ...s.settings, sync: { ...s.settings.sync, tabs: false, history: true } } }, ctx);
  assert.equal(r.settings.sync.tabs, false);
  assert.equal(r.settings.sync.history, true);
});
