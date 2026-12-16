import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FullTextIndex, indexKey, normalize } from '../src/shared/fulltext.ts';

const doc = (url: string, title: string, text: string, at = 1) => ({ url, title, text, at });

test('normalize drops case, accents and repeated spaces', () => {
  assert.equal(normalize('Città   Perché'), 'citta perche');
});

test('indexKey drops fragments and tracking parameters', () => {
  assert.equal(indexKey('https://a.test/p?id=2&utm_source=x&fbclid=y#top'), 'https://a.test/p?id=2');
});

test('search needs every term, ranks titles and phrases higher, and gives a snippet', () => {
  const ix = new FullTextIndex();
  ix.put(doc('https://a.test/1', 'Notes', 'the quick brown fox jumps over the lazy dog'));
  ix.put(doc('https://a.test/2', 'Brown foxes', 'a field guide: every fox, quick or slow'));
  ix.put(doc('https://a.test/3', 'Cats', 'nothing about dogs here'));
  const hits = ix.search('quick fox');
  assert.deepEqual(hits.map((h) => h.url), ['https://a.test/2', 'https://a.test/1']);
  assert.match(hits[1].snippet, /quick brown fox/);
  assert.deepEqual(ix.search('fox cats'), []);
  assert.equal(ix.search('perche')[0], undefined);
});

test('accents do not matter when searching', () => {
  const ix = new FullTextIndex();
  ix.put(doc('https://a.test/it', 'Perché', 'la città di Bologna'));
  assert.equal(ix.search('citta bologna')[0]?.url, 'https://a.test/it');
});

test('the oldest pages leave once the index is full; re-reading a page refreshes it', () => {
  const ix = new FullTextIndex(2);
  ix.put(doc('https://a.test/1', 'one', 'alpha text'));
  ix.put(doc('https://a.test/2', 'two', 'beta text'));
  ix.put(doc('https://a.test/1#again', 'one', 'alpha text', 5));
  ix.put(doc('https://a.test/3', 'three', 'gamma text'));
  assert.deepEqual(ix.toJSON().map((d) => d.url), ['https://a.test/1', 'https://a.test/3']);
});

test('remove, clear and a round trip through JSON', () => {
  const ix = new FullTextIndex();
  ix.put(doc('https://a.test/1', 'one', 'alpha text'));
  ix.put(doc('https://a.test/2', 'two', 'beta text'));
  ix.remove('https://a.test/1#x');
  assert.equal(ix.size, 1);
  const copy = new FullTextIndex();
  copy.load(JSON.parse(JSON.stringify(ix)));
  assert.equal(copy.search('beta')[0]?.title, 'two');
  copy.load('garbage');
  copy.clear();
  assert.equal(copy.size, 0);
});
