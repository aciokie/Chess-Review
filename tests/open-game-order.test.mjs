import test from 'node:test';
import assert from 'node:assert/strict';
import { app, deferred, settle } from './helpers/app.mjs';

test('the last saved game clicked is the one that opens, however slowly each loads', async (t) => {
  const a = app(t);
  const slow = deferred(), opened = [];
  a.replace('libraryRepository', () => ({ get: (id) => (id === 'first' ? slow.promise : Promise.resolve(null)) }));
  a.replace('applyGame', (payload) => { opened.push(payload.pgn); });
  const first = a.call('openLibraryGame', { id: 'first', pgn: '1. d4', meta: {} });
  const second = a.call('openLibraryGame', { id: 'second', pgn: '1. e4', meta: {} });
  await second;
  slow.resolve(null);
  await first;
  await settle();
  assert.deepEqual(opened, ['1. e4']);
});
