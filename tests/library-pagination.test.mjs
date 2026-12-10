import test from 'node:test';
import assert from 'node:assert/strict';
import {app, loadGame} from './helpers/app.mjs';

test('library sidebar pages compact game summaries instead of creating a card per saved game', async t => {
  const a = app(t);
  const S = loadGame(a, '1. e4 e5');
  a.replace('libDropdown', () => a.dom.window.document.createElement('div'));
  a.call('buildUI');
  const all = Array.from({length: 250}, (_, i) => ({
    id: `game-${i}`, savedAt: 250 - i, myName: 'Owner', opName: `Opponent ${i}`, result: 'win',
    myAcc: 90, solved: true, ownerStatus: 'unknown',
  }));
  a.store.library = all;
  S.libraryCount = 250; S.libraryFilteredCount = 250;
  S.library = all.slice(0, 100);
  S.libPage = 0;
  a.call('renderLibrary');
  const list = a.dom.window.document.querySelector('.lib-list');
  assert.equal(list.querySelectorAll('.lib-card').length, 100);
  assert.match(list.querySelector('.lib-pagination').textContent, /Page 1 of 3 · 1–100 of 250/);
  list.querySelector('.lib-more:last-child').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(list.querySelectorAll('.lib-card').length, 100, 'next replaces, rather than appends to, the mounted cards');
  assert.match(list.querySelector('.lib-pagination').textContent, /Page 2 of 3 · 101–200 of 250/);
  list.querySelector('.lib-more:last-child').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(list.querySelectorAll('.lib-card').length, 50);
  assert.match(list.querySelector('.lib-pagination').textContent, /Page 3 of 3 · 201–250 of 250/);
  assert.equal(list.querySelector('.lib-more:last-child').disabled, true);
});
