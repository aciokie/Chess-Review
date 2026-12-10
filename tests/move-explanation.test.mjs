import test from 'node:test';
import assert from 'node:assert/strict';
import {Chess} from '../lib/chess.js';
import {explainMove, explanationPv} from '../lib/move-explanation.js';

function blunder(beforeMoves, played) {
  const board = new Chess();
  for (const move of beforeMoves) board.move(move);
  const beforeFen = board.fen();
  board.move(played);
  return {beforeFen, afterFen: board.fen(), category: 'blunder'};
}

test('explains a stored mating threat and offers a legal saved alternative', () => {
  const result = explainMove({...blunder(['f3', 'e5'], 'g4'), beforeScore: {cp: -30}, afterScore: {mate: -1},
    beforePv: 'g2g3 d7d5', afterPv: 'd8h4', viewerSide: 'w'});
  assert.equal(result.summary, 'This allows Queen h4, checkmate.');
  assert.equal(result.detail, 'Better was Pawn g3, stopping the mate.');
  assert.equal(result.threat.uci, 'd8h4');
  assert.equal(result.alternative.move, 'g3');
  assert.equal(result.evaluation, '-0.3 → mate for Black');
});

test('uses stored legal PV prefixes only and rejects provisional bound lines', () => {
  assert.equal(explanationPv({lines: [{multipv: 1, bound: 'lowerbound', pv: 'e2e4'}], pv: 'd2d4'}), null);
  assert.equal(explanationPv({lines: [{multipv: 1, bound: 'exact', pv: 'e2e4 e7e5'}]}), 'e2e4 e7e5');
  const input = {...blunder(['e4'], 'e5'), beforeScore: {cp: 20}, afterScore: {cp: -250},
    beforePv: 'c7c5', afterPv: 'not-a-move e7e5'};
  const result = explainMove(input);
  assert.ok(result?.summary);
  assert.equal(result.reply, null, 'an invalid PV does not create a fake threat line');
  assert.equal(result.alternative?.uci, 'c7c5');
});

test('a malformed position returns no explanation rather than throwing', () => {
  assert.doesNotThrow(() => explainMove({beforeFen: 'bad', afterFen: 'bad', category: 'blunder'}));
  assert.equal(explainMove({beforeFen: 'bad', afterFen: 'bad', category: 'blunder'}), null);
});
