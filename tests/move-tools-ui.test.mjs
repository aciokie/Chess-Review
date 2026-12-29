import test from 'node:test';
import assert from 'node:assert/strict';
import { app, loadGame } from './helpers/app.mjs';

function movesApp(t) {
  const a = app(t);
  loadGame(a, '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5');
  a.call('computeDerived');
  a.state.settings.mlStyle = 'rows';
  a.call('buildUI');
  a.call('renderAll');
  a.state.classif = [null, null, 'blunder', null, 'mistake', null, 'miss'];
  a.call('renderMoves');
  return a;
}

test('Moves panel exposes classification filters with live totals', t => {
  const a = movesApp(t);
  const doc = a.dom.window.document;
  const tools = doc.querySelector('#movesTools');
  assert.ok(tools, 'the moves toolbar is mounted');
  assert.equal(tools.querySelector('[data-move-filter="all"] .move-filter-count').textContent, '6');
  assert.equal(tools.querySelector('[data-move-filter="errors"] .move-filter-count').textContent, '3');
  assert.equal(tools.querySelector('[data-move-filter="mistakes"] .move-filter-count').textContent, '2');
  assert.equal(tools.querySelector('[data-move-filter="blunders"] .move-filter-count').textContent, '1');
});

test('classification filter hides unrelated moves and preserves the move list', t => {
  const a = movesApp(t);
  const doc = a.dom.window.document;
  doc.querySelector('[data-move-filter="blunders"]').click();
  assert.equal(a.run('activeMoveFilter'), 'blunders');
  assert.equal(doc.querySelector('.ml-move[data-ply="2"]').hidden, false);
  assert.equal(doc.querySelector('.ml-move[data-ply="4"]').hidden, true);
  assert.equal(doc.querySelector('.ml-move[data-ply="6"]').hidden, true);
  assert.equal(doc.querySelector('[data-move-filter="blunders"]').getAttribute('aria-pressed'), 'true');
  doc.querySelector('[data-move-filter="all"]').click();
  assert.equal(doc.querySelector('.ml-move[data-ply="4"]').hidden, false);
});

test('critical-move controls navigate forward and backward through errors', t => {
  const a = movesApp(t);
  a.state.idx = 0;
  a.call('navigateCriticalMove', 1);
  assert.equal(a.state.idx, 2);
  a.call('navigateCriticalMove', 1);
  assert.equal(a.state.idx, 4);
  a.call('navigateCriticalMove', -1);
  assert.equal(a.state.idx, 2);
});

test('critical-move controls disable when the game has no errors', t => {
  const a = movesApp(t);
  a.state.classif = new Array(a.state.total + 1).fill(null);
  a.call('renderMovesTools');
  const doc = a.dom.window.document;
  assert.equal(doc.querySelector('[data-move-issue="previous"]').disabled, true);
  assert.equal(doc.querySelector('[data-move-issue="next"]').disabled, true);
});
