import test from 'node:test';
import assert from 'node:assert/strict';
import {app, loadGame} from './helpers/app.mjs';

function stats() {
  const side = {
    topMatch: 60, averageCpLoss: 90, largestLoss: null, cleanStreak: null, clock: {averageThink: 5},
    insights: {
      balanced: {accuracy: 81.2, count: 3, plies: [1, 3, 5]},
      defending: {accuracy: 60, count: 1, plies: [3]},
      winning: {accuracy: 90, count: 1, plies: [5]},
    },
    replies: {punished: {found: 1, total: 2, plies: [2, 4]}, recovery: {accuracy: 55, count: 1, plies: [5]}},
    critical: null,
    timing: {pressure: {accuracy: 45, count: 1, plies: [5]}, quick: {accuracy: 80, count: 2, plies: [1, 3]}, deep: null},
  };
  return {w: structuredClone(side), b: structuredClone(side)};
}

test('Advanced stats expose inspectable decision samples and cycle navigation through their exact plies', t => {
  const a = app(t), S = loadGame(a, '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');
  a.call('computeDerived'); a.call('buildUI'); a.call('renderAll');
  S.accuracyPage = 2; S.gameStats = stats(); S.idx = 0;
  const visited = [];
  a.replace('gotoMainline', ply => { visited.push(ply); S.idx = ply; });
  a.call('renderStats');
  const doc = a.dom.window.document;
  const row = label => [...doc.querySelectorAll('.gstat-row')].find(node => node.querySelector('.gstat-l')?.textContent === label);
  const balanced = row('Accuracy in balanced positions');
  assert.ok(balanced);
  assert.equal(balanced.querySelector('.gstat-v').textContent, '81.2%');
  const white = balanced.querySelector('.gstat-jump');
  white.click(); white.click(); white.click(); white.click();
  assert.deepEqual(visited, [1, 3, 5, 1], 'repeated clicks cycle the exact matching decisions');
  const punished = row('Punished opponent mistakes');
  assert.equal(punished.querySelector('.gstat-jump').textContent, '50%');
  assert.match(punished.querySelector('.gstat-jump').getAttribute('aria-label'), /2 replies/);
  const critical = row('Only moves found');
  assert.equal(critical.querySelector('.gstat-v').textContent, '–');
  assert.match(critical.querySelector('.gstat-v').getAttribute('title'), /exact two-line evidence/);
  S.gameStats.b.critical = {found: 0, total: 0, plies: []};
  a.call('renderStats');
  assert.match(row('Only moves found').querySelector('.gstat-v:last-child').getAttribute('title'), /No decisions with a 1\+ pawn gap/);
});

test('Advanced decision links do nothing while mistake practice owns navigation', t => {
  const a = app(t), S = loadGame(a, '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');
  a.call('computeDerived'); a.call('buildUI'); a.call('renderAll');
  S.accuracyPage = 2; S.gameStats = stats(); S.idx = 0;
  let navigations = 0; a.replace('gotoMainline', () => navigations++);
  a.call('renderStats'); S.practice = {spots: [3], i: 0, solving: true};
  a.dom.window.document.querySelector('.gstat-jump').click();
  assert.equal(navigations, 0);
});
