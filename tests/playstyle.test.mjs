import test from 'node:test';
import assert from 'node:assert/strict';
import { computePlaystyleStats, computeBlunderProfile, playstylePercent, playstyleAcc, playstyleElo } from '../lib/playstyle.js';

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

test('computePlaystyleStats separates by color', t => {
  const games = [
    normGame({ myName: 'White', result: 'win' }),
    normGame({ myName: 'Black', result: 'win' }),
  ];
  const result = computePlaystyleStats(games);
  assert.equal(result.whiteGames, 1);
  assert.equal(result.whiteWins, 1);
  assert.equal(result.blackGames, 1);
  assert.equal(result.blackLosses, 1); // result is from White's perspective; Black lost
  assert.equal(result.whiteWinRate, 100);
  assert.equal(result.blackWinRate, 0); // Black lost, so 0% win rate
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