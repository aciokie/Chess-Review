import test from 'node:test';
import assert from 'node:assert/strict';
import { playerSide, libraryFlip, normName } from '../lib/library-seat.js';

test('normName normalizes names correctly', t => {
  assert.equal(normName('  Alice  '), 'alice');
  assert.equal(normName(null), '');
  assert.equal(normName(undefined), '');
  assert.equal(normName(''), '');
});

test('playerSide returns null for missing data', t => {
  assert.equal(playerSide(null, 'alice'), null);
  assert.equal(playerSide({}, 'alice'), null);
  assert.equal(playerSide({ myName: 'Alice', opName: 'Bob', meSide: 'w' }, ''), null);
});

test('playerSide identifies White player correctly', t => {
  const record = { myName: 'Alice', opName: 'Bob', meSide: 'w' };
  assert.equal(playerSide(record, 'Alice'), 'w');
});

test('playerSide identifies Black player correctly', t => {
  const record = { myName: 'Bob', opName: 'Alice', meSide: 'b' };
  assert.equal(playerSide(record, 'Bob'), 'b');
});

test('playerSide returns null when neither side matches', t => {
  const record = { myName: 'Alice', opName: 'Bob', meSide: 'w' };
  assert.equal(playerSide(record, 'Charlie'), null);
});

test('libraryFlip returns saved orientation when side matches', t => {
  const record = { meSide: 'w', myName: 'Alice', opName: 'Bob' };
  assert.equal(libraryFlip(record, 'Alice'), false);
});

test('libraryFlip flips when side differs from saved', t => {
  const record = { meSide: 'w', myName: 'Charlie', opName: 'Bob' };
  assert.equal(libraryFlip(record, 'Bob'), true);
});

test('libraryFlip falls back to flip hint when player not in game', t => {
  const record = { meSide: 'w', meta: { flip: true } };
  assert.equal(libraryFlip(record, 'Charlie'), true);
});

test('libraryFlip falls back to saved when no hint', t => {
  const record = { meSide: 'b', myName: 'Bob' };
  assert.equal(libraryFlip(record, 'Charlie'), true);
});