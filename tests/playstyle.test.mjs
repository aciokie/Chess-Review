import test from 'node:test';
import assert from 'node:assert/strict';
import { computePlaystyleStats, computeBlunderProfile, playstylePercent, playstyleAcc, playstyleElo, topCountLabel } from '../lib/playstyle.js';

function normGame(overrides = {}) {
  return {
    id: 'g1',
    savedAt: Date.now(),
    myAcc: 85.5,
    opAcc: 78.0,
    myRating: 1500,
    opRating: 1400,
    result: 'win',
    type: 'Blitz',
    opening: 'Italian Game',
    eco: 'C50',
    date: '2026.01.15',
    plies: 40,
    myName: 'White',
    opName: 'Black',
    myPhases: { opening: 85, middlegame: 80, endgame: 75 },
    ...overrides,
  };
}

test('computePlaystyleStats returns empty for empty library', t => {
  const result = computePlaystyleStats([]);
  assert.equal(result.empty, true);
  assert.equal(result.total, 0);
});

test('computePlaystyleStats calculates win/loss/draw counts', t => {
  const games = [
    normGame({ result: 'win' }),
    normGame({ result: 'loss' }),
    normGame({ result: 'draw' }),
  ];
  const result = computePlaystyleStats(games);
  assert.equal(result.wins, 1);
  assert.equal(result.draws, 1);
  assert.equal(result.losses, 1);
  assert.equal(result.total, 3);
});

test('computePlaystyleStats calculates win rates', t => {
  const games = [
    normGame({ result: 'win' }),
    normGame({ result: 'win' }),
    normGame({ result: 'loss' }),
  ];
  const result = computePlaystyleStats(games);
  assert.equal(result.winRate, 67);
  assert.equal(result.drawRate, 0);
  assert.equal(result.lossRate, 33);
});

test('computePlaystyleStats separates by color using the saved seat, not the player name', t => {
  // saveToLibrary stores `result` from the saved seat's point of view, and meSide is the seat.
  const games = [
    normGame({ myName: 'aciokie', meSide: 'w', result: 'win' }),
    normGame({ myName: 'aciokie', meSide: 'b', result: 'win' }),
    normGame({ myName: 'aciokie', meSide: 'b', result: 'loss' }),
  ];
  const result = computePlaystyleStats(games);
  assert.equal(result.whiteGames, 1);
  assert.equal(result.whiteWins, 1);
  assert.equal(result.blackGames, 2);
  assert.equal(result.blackWins, 1);
  assert.equal(result.blackLosses, 1);
  assert.equal(result.whiteWinRate, 100);
  assert.equal(result.blackWinRate, 50);
  assert.equal(result.wins, 2);
  assert.equal(result.losses, 1);
});

test('a win as Black is a win, whatever the player is called', t => {
  const result = computePlaystyleStats([normGame({ myName: 'Black', meSide: 'b', result: 'win' })]);
  assert.equal(result.wins, 1);
  assert.equal(result.losses, 0);
  assert.equal(result.blackWins, 1);
});

test('a game with no usable result counts for its colour but not as a loss', t => {
  const result = computePlaystyleStats([normGame({ meSide: 'b', result: '' })]);
  assert.equal(result.blackGames, 1);
  assert.equal(result.blackLosses, 0);
  assert.equal(result.losses, 0);
});

test('best and worst accuracy/rating are found even when the first game is the best', t => {
  const result = computePlaystyleStats([
    normGame({ id: 'a', myAcc: 95, myRating: 1900 }),
    normGame({ id: 'b', myAcc: 70, myRating: 1300 }),
    normGame({ id: 'c', myAcc: 80, myRating: 1600 }),
  ]);
  assert.equal(result.bestAcc.game.id, 'a');
  assert.equal(result.worstAcc.game.id, 'b');
  assert.equal(result.bestElo.game.id, 'a');
  assert.equal(result.worstElo.game.id, 'b');
});

test('computePlaystyleStats calculates average accuracy', t => {
  const games = [
    normGame({ myAcc: 80 }),
    normGame({ myAcc: 90 }),
    normGame({ myAcc: null }),
  ];
  const result = computePlaystyleStats(games);
  assert.equal(result.avgAcc, 85);
});

test('computePlaystyleStats calculates average rating', t => {
  const games = [
    normGame({ myRating: 1500 }),
    normGame({ myRating: 1700 }),
    normGame({ myRating: null }),
  ];
  const result = computePlaystyleStats(games);
  assert.equal(result.avgElo, 1600);
});

test('computeBlunderProfile returns empty for no games', t => {
  const result = computeBlunderProfile([]);
  assert.equal(result.empty, true);
  assert.equal(result.totalGames, 0);
});

test('computeBlunderProfile aggregates blunder data', t => {
  const games = [
    normGame({
      myBlunders: {
        count: 3,
        byPhase: { opening: 1, middlegame: 2, endgame: 0 },
        bySituation: { ahead: 1, behind: 1, equal: 1 },
        byMotif: { fork: 2, pin: 1 },
        plies: [10, 25, 45],
      },
    }),
  ];
  const result = computeBlunderProfile(games);
  assert.equal(result.totalGames, 1);
  assert.equal(result.totalBlunders, 3);
  assert.equal(result.blundersPerGame, 3);
  assert.equal(result.byPhase.opening, 1);
  assert.equal(result.byPhase.middlegame, 2);
  assert.equal(result.byPhase.endgame, 0);
  assert.equal(result.bySituation.ahead, 1);
  assert.equal(result.bySituation.behind, 1);
  assert.equal(result.bySituation.equal, 1);
  assert.equal(result.topMotif.type, 'fork');
  assert.equal(result.topMotif.count, 2);
  assert.equal(result.byPlyRange.early, 1);
  assert.equal(result.byPlyRange.mid, 1);
  assert.equal(result.byPlyRange.late, 1);
});

test('computeBlunderProfile handles missing blunder data gracefully', t => {
  const games = [normGame({})]; // No myBlunders
  const result = computeBlunderProfile(games);
  assert.equal(result.empty, true);
  assert.equal(result.totalGames, 0);
});

test('topCountLabel names the phase/situation with the most blunders, not a fixed one', t => {
  const phases = { opening: 'Opening', middlegame: 'Middlegame', endgame: 'Endgame' };
  assert.equal(topCountLabel({ opening: 1, middlegame: 2, endgame: 7 }, phases), 'Endgame');
  assert.equal(topCountLabel({ opening: 5, middlegame: 2, endgame: 0 }, phases), 'Opening');
  assert.equal(topCountLabel({ opening: 0, middlegame: 0, endgame: 0 }, phases), '—');
  const situations = { behind: 'Behind', ahead: 'Ahead', equal: 'Equal' };
  assert.equal(topCountLabel({ ahead: 1, behind: 1, equal: 4 }, situations), 'Equal');
  assert.equal(topCountLabel({ ahead: 3, behind: 1, equal: 0 }, situations), 'Ahead');
});

test('string-typed numbers are coerced into the stats, never silently dropped', t => {
  // Backups and older saves can carry myAcc/myRating as strings; before the coercion fix the
  // game vanished from every accuracy/rating stat (avgAcc ignored it entirely).
  const result = computePlaystyleStats([
    normGame({ id: 's1', myAcc: '82.4', myRating: '1500', result: 'win' }),
    normGame({ id: 's2', myAcc: 70, myRating: 1400, result: 'loss' }),
  ]);
  assert.equal(result.avgAcc, 76);
  assert.equal(result.avgElo, 1450);
  assert.equal(result.bestAcc.acc, 82.4);
  assert.equal(result.worstAcc.acc, 70);
  const junk = computePlaystyleStats([normGame({ myAcc: 'abc', myRating: '', opAcc: null })]);
  assert.equal(junk.avgAcc, null, 'non-numeric stays out, exactly like a missing score');
  assert.equal(junk.avgElo, null);
});
