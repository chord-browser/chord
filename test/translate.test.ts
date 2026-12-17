import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batches, cleanTranslate, keepSpacing, parseTranslation, translateSystem } from '../src/shared/translate.ts';

test('segments are grouped by size and count, in order', () => {
  assert.deepEqual(batches(['aaaa', 'bbbb', 'cc', 'dddddddd'], 8), [[0, 1], [2], [3]]);
  assert.deepEqual(batches(['a', 'b', 'c'], 100, 2), [[0, 1], [2]]);
  assert.deepEqual(batches([]), []);
});

test("the model's answer is used only when it has the right shape", () => {
  assert.deepEqual(parseTranslation('Here:\n["Ciao", " mondo "]', 2), ['Ciao', ' mondo ']);
  assert.deepEqual(parseTranslation('```json\n["a"]\n```', 1), ['a']);
  assert.equal(parseTranslation('["a"]', 2), null);
  assert.equal(parseTranslation('["a", 3]', 2), null);
  assert.equal(parseTranslation('sorry', 1), null);
});

test('spacing around a fragment survives translation', () => {
  assert.equal(keepSpacing('  Hello ', 'Ciao'), '  Ciao ');
  assert.equal(keepSpacing('Hello', ' Ciao\n'), 'Ciao');
});

test('settings are cleaned', () => {
  assert.deepEqual(cleanTranslate({ engine: 'libretranslate', target: 'it', server: 'http://localhost:5000/ ' }), { engine: 'libretranslate', target: 'it', server: 'http://localhost:5000' });
  assert.deepEqual(cleanTranslate({ engine: 'x', target: '<b>', server: 'javascript:alert(1)' }), { engine: 'ai', target: '', server: '' });
  assert.ok(translateSystem('it').includes('Italian'));
});
