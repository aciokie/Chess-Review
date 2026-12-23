// Chess960 review support (2026-12-22): upstream's lib/variant.js gates what loads, the fork's
// buildPositions records the king's destination for a 960 castle (badge/highlight/effect squares)
// plus the raw recorded square for the follow-the-mainline check, and applyGame drops the
// misleading standard-opening name Chess.com tags 960 games with. The library contract itself is
// locked by tests/chess960-chessjs.test.mjs; this suite covers the review integration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gameVariant, variantByName, isChess960Start, assertReviewableVariant, chesscomVariantsPage } from '../lib/variant.js';
import { app, loadGame } from './helpers/app.mjs';

const NINETY_SIXTY = 'bbrnqnkr/pppppppp/8/8/8/8/PPPPPPPP/BBRNQNKR w HChc - 0 1';

test('variantByName and gameVariant resolve every label a site or PGN uses', () => {
  assert.equal(variantByName('King of the Hill').key, 'kingOfTheHill');
  assert.equal(variantByName('3-check').supported, false);
  assert.equal(variantByName('Freestyle').key, 'chess960');
  // An unfamiliar label is not proof of different rules: the moves decide.
  assert.equal(variantByName('Mystery Chess').key, 'unknown');
  assert.equal(variantByName('Mystery Chess').supported, true);
  assert.equal(gameVariant({ pgn: '[Variant "Chess960"]\n\n*' }).key, 'chess960');
  assert.equal(gameVariant({ rules: 'chess960' }).key, 'chess960');
  // A [FEN] tag with no Variant tag is a custom position — reviewable.
  assert.equal(gameVariant({ pgn: '[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/8/4K3 w - - 0 1"]\n\n*' }).key, 'fromPosition');
  assert.equal(gameVariant({}).key, 'standard');
});

test('assertReviewableVariant throws the user-facing reason for unplayable variants', () => {
  assert.doesNotThrow(() => assertReviewableVariant({ pgn: '[Variant "Chess960"]\n\n*' }));
  assert.doesNotThrow(() => assertReviewableVariant({ pgn: '[Variant "From Position"]\n\n*' }));
  try {
    assertReviewableVariant({ pgn: '[Variant "Crazyhouse"]\n\n*' });
    assert.fail('Crazyhouse must be refused');
  } catch (e) {
    assert.equal(e.code, 'UNSUPPORTED_VARIANT');
    assert.match(e.message, /Crazyhouse/);
    assert.match(e.message, /standard chess and Chess960/);
  }
});

test('isChess960Start recognises whole-game 960 starts only', () => {
  assert.equal(isChess960Start(NINETY_SIXTY), true);
  assert.equal(isChess960Start('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'), true, 'the standard start counts');
  assert.equal(isChess960Start('r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1'), false, 'a set-up position is not a start');
  assert.equal(isChess960Start(NINETY_SIXTY.replace(' w ', ' b ')), false);
  // Bishops on the same colour disqualify (not a legal 960 array).
  assert.equal(isChess960Start('bbqnknnr/pppppppp/8/8/8/8/PPPPPPPP/BBQNKNNR w HChc - 0 1'), false);
});

test('chesscomVariantsPage names the variant from a /variants/ URL', () => {
  assert.equal(chesscomVariantsPage('https://www.chess.com/variants/chess960/game/123').key, 'chess960');
  assert.equal(chesscomVariantsPage('https://www.chess.com/game/live/123'), null);
});

test('a 960 castle records the king destination for badges/highlights and the raw square for follow', t => {
  const a = app(t);
  // Kc1 + Rh1 with H rights: the only move is the castle (king c1->g1, rook h1->f1).
  const positions = a.call('buildPositions',
    '[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/8/2K4R w H - 0 1"]\n\n1. O-O *');
  const castle = positions[1];
  assert.equal(castle.san, 'O-O');
  assert.equal(castle.from, 'c1');
  assert.equal(castle.to, 'g1', 'the UI squares follow the KING (badge, highlight, effect origin)');
  assert.equal(castle.castleTo, 'h1', 'the raw recorded square (king takes rook) rides along for the follow check');
  // A standard castle is unaffected: kingTo === to there.
  const standard = a.call('buildPositions', '[SetUp "1"]\n[FEN "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1"]\n\n1. O-O *');
  assert.equal(standard[1].to, 'g1');
  assert.equal(standard[1].castleTo, null);
  // Ordinary moves carry no castle data.
  const quiet = a.call('buildPositions', '1. e4 *');
  assert.equal(quiet[1].to, 'e4');
  assert.equal(quiet[1].castleTo, null);
});

test('a full Chess960 game loads through the review pipeline', t => {
  const a = app(t);
  const pgn = `[SetUp "1"]\n[FEN "${NINETY_SIXTY}"]\n[Variant "Chess960"]\n\n1. b3 e5 2. Bb2 d5 3. e3 *`;
  loadGame(a, pgn);
  assert.ok(a.state.positions.length >= 4, 'every position built');
  assert.equal(a.state.positions[0].fen, NINETY_SIXTY, 'the game starts from the 960 array');
  // The classification machinery runs on 960 like any other game (stub evals from the harness).
  a.call('computeDerived');
  assert.ok(a.state.classif.some(Boolean), 'moves get classified');
});

test('a 960 game gets no opening name (Chess.com tags 960 with standard ones)', () => {
  const pgn = '[Variant "Chess960"]\n[ECO "A00"]\n[Opening "Amar opening"]\n\n1. b3 *';
  assert.equal(gameVariant({ pgn }).key, 'chess960', 'applyGame drops the header for exactly this key');
  const standard = '[ECO "B01"]\n[Opening "Scandinavian Defense"]\n\n1. e4 d5 *';
  assert.equal(gameVariant({ pgn: standard }).key, 'standard', 'standard games keep their opening');
});