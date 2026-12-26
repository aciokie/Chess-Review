import test from 'node:test';
import assert from 'node:assert/strict';
import { app } from './helpers/app.mjs';

test('a blunder thrown away from a forced mate counts as made while ahead', (t) => {
  const a = app(t);
  const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const positions = [{ fen }, { fen, color: 'w' }, { fen, color: 'b' }];
  const situation = (side, ply, before) => {
    const classif = [], evals = [];
    classif[ply] = 'blunder';
    evals[ply - 1] = before;
    return { ...a.call('blunderProfile', side, positions, classif, [], evals).bySituation };
  };
  assert.deepEqual(situation('w', 1, { mate: 3 }), { ahead: 1, behind: 0, equal: 0 });
  assert.deepEqual(situation('w', 1, { mate: -3 }), { ahead: 0, behind: 1, equal: 0 });
  assert.deepEqual(situation('b', 2, { mate: -2 }), { ahead: 1, behind: 0, equal: 0 });
  assert.deepEqual(situation('w', 1, { cp: 10 }), { ahead: 0, behind: 0, equal: 1 });
});

test('a correspondence time control is Daily, not Bullet', (t) => {
  const a = app(t);
  a.state.meta = {};
  a.state.headers = { TimeControl: '1/86400' };
  assert.equal(a.call('gameType'), 'Daily');
  a.state.headers = { TimeControl: '60+1' };
  assert.equal(a.call('gameType'), 'Bullet');
});
