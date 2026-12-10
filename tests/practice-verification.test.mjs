import test from 'node:test';
import assert from 'node:assert/strict';
import {app, loadGame} from './helpers/app.mjs';

test('practice compares promotion choices as distinct moves', t => {
  const a = app(t);
  const S = loadGame(a, '[SetUp "1"]\n[FEN "8/k1P5/2K5/8/8/8/8/8 w - - 0 1"]\n\n1. c8=R');
  S.bests[0] = {bestmove: 'c7c8r', score: {mate: 2}, lines: [
    {multipv: 1, score: {mate: 2}, pv: 'c7c8r'},
  ]};
  a.call('computeDerived');
  a.call('buildUI');
  a.call('renderAll');
  S.practice = {spots: [1], i: 0, solving: true, busy: false};
  a.replace('flashSquares', () => {});
  a.replace('buzzBoard', () => {});
  a.replace('playWrongSound', () => {});
  a.replace('playSanSound', () => {});
  a.replace('renderControls', () => {});
  a.replace('renderReview', () => {});

  a.call('practiceAttempt', 'c7', 'c8', 'q');
  assert.equal(S.practice.solving, true, 'a queen promotion is not the stored rook promotion');
  assert.equal(S.practice.fails, 1);

  a.call('practiceAttempt', 'c7', 'c8', 'r');
  assert.equal(S.practice.solving, false, 'the exact stored promotion passes');
});
