import test from 'node:test';
import assert from 'node:assert/strict';
import {Chess} from '../lib/chess.js';
import {app, loadGame, branch, fakeEngine} from './helpers/app.mjs';

// Composed positions adapted from the upstream verification regression. Scores are
// controlled classifier inputs; these tests validate evidence handling, not engine strength.
const mate = '5r1k/p2n2pp/7N/3Q4/q7/8/PPP5/1K6 w - - 0 1';
const refund = 'r4r1k/p2n2np/5b1N/3Q4/1q6/8/P1P5/1RK5 w - - 0 1';
const reflected = '1rk5/p1p5/8/1Q6/3q4/5B1n/P2N2NP/R4R1K b - - 0 1';
const pgn = (fen, san) => '[SetUp "1"]\n[FEN "' + fen + '"]\n\n' + (fen.includes(' b ') ? '1...' : '1.') + ' ' + san + ' *';
const line = (pv, score, multipv) => ({pv, score, multipv, bound:'exact', depth:16});

function setup(t, fen = mate, score = {mate:2}) {
  const a = app(t), black = fen === reflected;
  const S = loadGame(a, pgn(fen, black ? 'Qg1+' : 'Qg8+'),
    [{mate:black ? -2 : 2}, {mate:black ? -1 : 1}]);
  const bestmove = black ? 'd4g1' : 'd5g8';
  Object.assign(S.settings, {engineDepth:16, classifyLines:1});
  S.settings.enginePath = 'nnue';
  S.activeEngineBuild = 'nnue';
  S.bests[0] = {bestmove, score, playedScore:score, lines:[line(bestmove, score, 1)]};
  a.call('computeDerived');
  return {a,S,bestmove};
}

function verification(bestmove, topScore, alternativeScore = {cp:-120}) {
  const alternative = bestmove === 'd4g1' ? 'h3f2' : 'h6f7';
  return {bestmove, score:topScore, lines:[
    line(bestmove, topScore, 1),
    line(alternative, alternativeScore, 2),
  ]};
}

async function runTargeted(a, result) {
  const calls = [];
  const engine = fakeEngine(async (fen, depth, count, history) => {
    calls.push({fen, depth, count, history});
    return result;
  });
  await a.call('annotateKeyMoves', [engine], () => true);
  return calls;
}

test('one-line decisive queen sacrifice is verified at review depth without changing scored evidence', async t => {
  const {a,S,bestmove} = setup(t);
  const original = S.bests[0];
  const scored = JSON.stringify({
    evals:S.evals, score:original.score, playedScore:original.playedScore,
    lines:original.lines, acc:S.acc, accMove:S.accMove, accElo:S.accElo,
  });

  assert.equal(S.classif[1], 'best', 'one line is provisional until the alternative is checked');
  assert.deepEqual([...S.brilliantChecks], [0]);
  assert.deepEqual([...S.annotationWanted.brilliant], [1]);

  const calls = await runTargeted(a, verification(bestmove, {mate:2}, {cp:-380}));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].depth, 16);
  assert.equal(calls[0].count, 2);

  a.call('computeDerived');
  assert.equal(S.classif[1], 'brilliant');
  assert.ok(S.bests[0].annotationSearch, 'the verified alternative is stored separately');
  assert.equal(JSON.stringify({
    evals:S.evals, score:original.score, playedScore:original.playedScore,
    lines:original.lines, acc:S.acc, accMove:S.accMove, accElo:S.accElo,
  }), scored, 'verification cannot rewrite accuracy/rating evidence');
  assert.equal(S.settings.classifyLines, 1, 'the user's one-line panel preference stays unchanged');

  const explanation = a.call('playedMoveExplanation', 1);
  assert.match(explanation.summary, /queen on g8/i);
  assert.match(explanation.detail, /mate in 2/i);

  const variation = branch(a);
  a.call('classifyVariationMoves');
  assert.equal(variation.positions[1].classif, 'brilliant');
  assert.equal(variation.positions[1]._offer?.square, 'g8');
});

test('the decisive alternative must be worse than the fork threshold', async t => {
  const {a,S,bestmove} = setup(t);
  assert.equal(S.classif[1], 'best');
  await runTargeted(a, verification(bestmove, {mate:2}, {cp:900}));
  a.call('computeDerived');
  assert.equal(S.classif[1], 'best', 'an alternative that is still clearly winning prevents Brilliant');
});

test('verification must confirm the original mate distance', async t => {
  const {a,S,bestmove} = setup(t);
  await runTargeted(a, verification(bestmove, {mate:3}, {cp:-120}));
  a.call('computeDerived');
  assert.equal(S.classif[1], 'best', 'a changed mate distance is conflicting evidence');
});

test('a decisive sacrifice that was not the original top move schedules no search', t => {
  const {a,S} = setup(t);
  S.bests[0].bestmove = 'h6f7';
  a.call('computeDerived');
  assert.notEqual(S.classif[1], 'brilliant');
  assert.equal(S.brilliantChecks.length, 0);
  assert.equal(S.annotationWanted.brilliant.size, 0);
});

test('forced capture followed by a quiet mate is not rejected as a material refund', async t => {
  const {a,S,bestmove} = setup(t, refund);
  const board = new Chess(refund);
  board.move('Qg8+');
  assert.deepEqual(board.moves(), ['Rxg8']);
  board.move('Rxg8');
  assert.ok(board.moves().includes('Nf7#'));
  assert.equal(S._offers[1]?.mateOnly, true);
  assert.equal(S.classif[1], 'best', 'the missing runner-up is still verified first');

  await runTargeted(a, verification(bestmove, {mate:2}, {cp:-125}));
  a.call('computeDerived');
  assert.equal(S.classif[1], 'brilliant', 'paired mate-in-two evidence validates the forced offer');

  const noLongerForced = new Chess(refund.replace('p2n2np', 'p2n2rp'));
  const offer = noLongerForced.move('Qg8+');
  assert.deepEqual(noLongerForced.moves(), ['Rfxg8', 'Rgxg8']);
  assert.equal(a.call('isSacrifice', offer), false, 'a material refund with another legal reply is not the exception');
});

test('Black receives the same decisive verification and piece-specific explanation', async t => {
  const {a,S,bestmove} = setup(t, reflected);
  assert.equal(S.classif[1], 'best');
  await runTargeted(a, verification(bestmove, {mate:2}, {cp:-125}));
  a.call('computeDerived');
  assert.equal(S.classif[1], 'brilliant');
  assert.match(a.call('playedMoveExplanation', 1).summary, /queen on g1/i);
});

test('a missing, bounded or conflicting verification does not award Brilliant', t => {
  const {a,S,bestmove} = setup(t);
  const root = S.bests[0];
  const key = a.call('engineContextKey', S.positions[0].fen, a.call('searchHistory', S.positions, 0));
  const invalid = [
    result => { result.lines[1].bound = 'lowerbound'; },
    result => { result.lines[1].depth = 15; },
    result => { result.lines[1].pv = result.lines[0].pv; },
    result => { result.bestmove = 'h6f7'; },
    result => { result.lines[0].score = {mate:3}; },
  ];
  for (const edit of invalid) {
    const result = verification(bestmove, {mate:2}, {cp:-120});
    edit(result);
    root.annotationSearch = {key, count:2, result};
    a.call('computeDerived');
    assert.equal(S.classif[1], 'best');
    delete root.annotationSearch;
  }
  root.annotationSearch = {key:key + ':stale', count:2, result:verification(bestmove,{mate:2})};
  a.call('computeDerived');
  assert.equal(S.classif[1], 'best');
});
