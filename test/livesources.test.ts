import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeChats, folderTitle, isLocalServer, parseVscodeQuery, pickClaudeOrg, vscodeUrl } from '../src/shared/livesources.ts';

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const C = '33333333-3333-3333-3333-333333333333';

test('the Claude organisation: the last active one, else one that chats', () => {
  const orgs = [{ uuid: A, capabilities: ['api'] }, { uuid: B, capabilities: ['chat'] }];
  assert.equal(pickClaudeOrg(orgs, A), A);
  assert.equal(pickClaudeOrg(orgs, 'nope'), B);
  assert.equal(pickClaudeOrg([{ uuid: 'x' }]), null);
  assert.equal(pickClaudeOrg({ error: 'x' }), null);
});

test('Claude chats become tabs: starred first, then newest; junk skipped', () => {
  const items = claudeChats([
    { uuid: A, name: 'Old one', updated_at: '2026-01-01T00:00:00Z' },
    { uuid: B, name: '', updated_at: '2026-12-01T00:00:00Z' },
    { uuid: C, name: 'Pinned idea', updated_at: '2025-01-01T00:00:00Z', is_starred: true },
    { uuid: '../../evil', name: 'x' },
  ]);
  assert.deepEqual(items, [
    { url: `https://claude.ai/chat/${C}`, title: '★ Pinned idea' },
    { url: `https://claude.ai/chat/${B}`, title: 'Untitled chat' },
    { url: `https://claude.ai/chat/${A}`, title: 'Old one' },
  ]);
  assert.deepEqual(claudeChats([{ uuid: A, name: 'Chord release' }, { uuid: B, name: 'Taxes' }], 'chord').map((i) => i.title), ['Chord release']);
});

test('VS Code queries: server, folders, and folders of a folder', () => {
  assert.deepEqual(parseVscodeQuery('http://localhost:8080/ ~/src/chord, /srv/notes/ , ~/src/*'), { base: 'http://localhost:8080', folders: ['~/src/chord', '/srv/notes'], expand: ['~/src'] });
  assert.equal(parseVscodeQuery('~/src/chord'), null);
  assert.equal(vscodeUrl('http://localhost:8080', '/home/me/src/chord'), 'http://localhost:8080/?folder=%2Fhome%2Fme%2Fsrc%2Fchord');
  assert.equal(vscodeUrl('https://vscode.dev/tunnel/desk', '/srv/marc/my repo'), 'https://vscode.dev/tunnel/desk/srv/marc/my%20repo');
  assert.equal(folderTitle('/srv/marc/chord/'), 'chord');
  assert.ok(isLocalServer('http://127.0.0.1:8000'));
  assert.ok(!isLocalServer('https://code.example.org'));
});
