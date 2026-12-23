// The adopted upstream (960-capable) lib/chess.js — the fork's move authority. Locked here:
//  - the fork adaptation in lib/move-preview.js and the standard-chess gate in analysis.js
//    (buildPositions refuses a headerless Chess960 start via isChess960());
//  - the exact contract every caller depends on: fen() round trips, castling move objects carry
//    rookFrom/kingTo/rookTo, UCI input in BOTH castling shapes (SF's king-takes-rook and the
//    king-to-destination form), standard-chess behaviour is byte-identical to before — with
//    one deliberate exception: the _updateEnPassantSquare fix (put()/remove() used to wipe a
//    legal ep square; the last test locks the corrected behaviour).
// The gameplay half (every Stockfish move legal, SF's bestmoves inside our legal set) is proven
// against the real engine by tmp-ext-test/chess960-oracle.mjs; these are the deterministic
// parse/serialize/move-object locks that run everywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../lib/chess.js';
import { app } from './helpers/app.mjs';

const STD_START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
// Rooks on h/c (Shredder-style rights) — genuinely nonstandard, from upstream's own fixture.
const NINETY_SIXTY = 'bbrnqnkr/pppppppp/8/8/8/8/PPPPPPPP/BBRNQNKR w HChc - 0 1';

// board() returns rank-8-first rows (0..7), so the row for a square is 8 - rank.
const boardAt = (chess, sq) => {
  const file = sq.charCodeAt(0) - 97;
  const cell = chess.board()[8 - Number(sq[1])][file];
  return cell ? cell.color + cell.type : null;
};

test('isChess960: standard start false, rook-file rights true, nonstandard rook true', () => {
  assert.equal(new Chess(STD_START).isChess960(), false);
  assert.equal(new Chess(NINETY_SIXTY).isChess960(), true, 'rook-file castling letters mark 960');
  // Standard K rights whose scanned rook is NOT in the corner is a 960 castle by definition
  // (one rook only: with rooks on g1 AND h1 the scan resolves the LAST rook — h1 — as standard).
  const odd = new Chess('4k3/8/8/8/8/8/8/4K1R1 w K - 0 1');
  assert.equal(odd.isChess960(), true, 'K rights resolving to a non-corner rook is 960');
});

test('castling move objects carry rookFrom/kingTo/rookTo and land king+rook correctly', () => {
  const c = new Chess('r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1');
  const ks = c.move('O-O');
  assert.equal(ks.rookFrom, 'h1'); assert.equal(ks.kingTo, 'g1'); assert.equal(ks.rookTo, 'f1');
  assert.equal(boardAt(c, 'g1'), 'wk'); assert.equal(boardAt(c, 'f1'), 'wr');
  assert.equal(c.fen().split(' ')[0], 'r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R4RK1');
  assert.equal(c.fen().split(' ')[2], 'kq', 'white lost both rights, black kept its standard letters');
  // Undo restores the position byte-for-byte.
  c.undo();
  assert.equal(c.fen(), 'r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1');
  const qs = c.move('O-O-O');
  assert.equal(qs.rookFrom, 'a1'); assert.equal(qs.kingTo, 'c1'); assert.equal(qs.rookTo, 'd1');
  assert.equal(boardAt(c, 'c1'), 'wk'); assert.equal(boardAt(c, 'd1'), 'wr');
});

test('the king-on-destination castle: no castle until the rook path clears, then king stays (FIDE 960)', () => {
  // BBRNQNKR: king g1, rooks c1/h1. The h1 rook's path to f1 crosses f1 — occupied by the
  // knight at the start — so NO castle exists yet (the fork's own first probe got this wrong).
  const blocked = new Chess(NINETY_SIXTY);
  assert.equal(blocked.moves({ verbose: true }).some(m => m.flags.includes('k') || m.flags.includes('q')),
    false, 'the f1 knight blocks the h1 rook — no castle at the very start');
  // Clear f1: the Wikipedia-documented case — a king already on its destination castle WITHOUT
  // moving; only the rook slides (h1->f1), notated O-O.
  const c = new Chess('bbrnqnkr/pppppppp/8/8/8/8/PPPPPPPP/BBRNQ1KR w HChc - 0 1');
  const castle = c.moves({ verbose: true }).find(m => m.san === 'O-O');
  assert.ok(castle, 'the castle is offered once the path is clear');
  assert.equal(castle.from, 'g1');
  assert.equal(castle.to, 'h1', 'UCI shape: king takes its own rook');
  assert.equal(castle.kingTo, 'g1', 'the king stays on its destination square');
  assert.equal(castle.rookFrom, 'h1');
  assert.equal(castle.rookTo, 'f1');
  const after = new Chess(castle.after);
  assert.equal(boardAt(after, 'g1'), 'wk');
  assert.equal(boardAt(after, 'f1'), 'wr');
  assert.equal(after.fen().split(' ')[2], 'hc', 'white lost both rights; black keeps its rook-file letters');
});

test('both UCI castling shapes apply: king-takes-rook (Stockfish) and king-to-destination', () => {
  // Constructed 960: king c1, lone rook h1, rights H. The king may not start, pass through or
  // land on an attacked square — an empty board with a distant king keeps it legal.
  const fen = '4k3/8/8/8/8/8/8/2K4R w H - 0 1';
  const c = new Chess(fen);
  assert.equal(c.isChess960(), true);
  // Stockfish writes the 960 castle as king-takes-rook: e1-style from, rook square as to.
  const sf = c.moves({ verbose: true }).find(m => m.san.startsWith('O-O'));
  assert.ok(sf, 'the castle is offered');
  assert.equal(sf.from, 'c1');
  assert.equal(sf.to, 'h1', 'in 960 mode the move object\'s to is the ROOK square');
  assert.equal(sf.kingTo, 'g1'); assert.equal(sf.rookTo, 'f1');
  const applied = new Chess(fen).move({ from: 'c1', to: 'h1' }); // SF shape
  assert.equal(applied.san, 'O-O');
  assert.equal(applied.after.split(' ')[0], '4k3/8/8/8/8/8/8/5RK1', 'SF-shaped castle applies');
  const board = new Chess(fen);
  board.move({ from: 'c1', to: 'h1' });
  assert.equal(boardAt(board, 'g1'), 'wk', 'king lands on the g file');
  assert.equal(boardAt(board, 'f1'), 'wr', 'rook lands beside it');
  // The king-to-destination shape (Lichess/chess.com input) resolves to the same castle.
  const dest = new Chess(fen);
  const viaDest = dest.move({ from: 'c1', to: 'g1' });
  assert.equal(viaDest.san, 'O-O');
  assert.equal(boardAt(dest, 'g1'), 'wk');
  assert.equal(boardAt(dest, 'f1'), 'wr');
});

test('fen() writes standard k/q for standard games and rook files for 960', () => {
  assert.equal(new Chess(STD_START).fen(), STD_START, 'standard fen is byte-identical');
  assert.equal(new Chess(NINETY_SIXTY).fen(), NINETY_SIXTY, 'Shredder-style rights round trip');
  const after960Castle = new Chess('4k3/8/8/8/8/8/8/2K4R w H - 0 1');
  after960Castle.move('O-O');
  assert.equal(after960Castle.fen().split(' ')[2], '-', 'rights are gone after the castle');
});

test('castling rights without a rook are dropped (the adopted parser is stricter)', () => {
  // h1 rook missing (a1 kept): the K right cannot resolve to a rook and must vanish, not
  // linger and produce a phantom castle later. Q still resolves to a1.
  const c = new Chess('r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K3 w KQkq - 0 1');
  const rights = c.fen().split(' ')[2];
  assert.ok(!rights.includes('K'), `K dropped, got ${rights}`);
  assert.ok(rights.includes('Q'), `Q kept, got ${rights}`);
  // Exact match: 'O-O-O'.startsWith('O-O') is true, so a prefix check cannot tell the sides apart.
  assert.equal(c.moves().some(s => s === 'O-O'), false, 'no kingside castle is offered');
  assert.equal(c.isChess960(), false);
});

test('put()/remove() keep a capturable ep square and drop a dead one (the fixed _updateEnPassantSquare)', () => {
  // White to move: black just played e7-e5 (ep e6); white pawn d5 can capture dxe6.
  const legalFen = '4k3/8/8/3Pp3/8/8/8/4K3 w - e6 0 1';
  const c = new Chess(legalFen);
  assert.deepEqual(c.moves().filter(s => s === 'dxe6'), ['dxe6'], 'the capture exists before the edit');
  c.put({ type: 'n', color: 'w' }, 'h3'); // an unrelated board edit
  assert.equal(c.fen().split(' ')[3], 'e6', 'fen() still prints the ep square');
  assert.deepEqual(c.moves().filter(s => s === 'dxe6'), ['dxe6'], 'a legal ep capture survives put()');
  // The double-pushed pawn gone (captured/removed): the ep square must die.
  const d = new Chess(legalFen);
  d.remove('e5');
  assert.equal(d.fen().split(' ')[3], '-', 'a stale ep is dropped by remove()');
  // No pawn of the side to move beside the landed pawn: also dropped.
  const e = new Chess('4k3/8/8/4p3/8/8/8/4K3 w - e6 0 1');
  e.put({ type: 'n', color: 'w' }, 'h3');
  assert.equal(e.fen().split(' ')[3], '-', 'an un-capturable ep is dropped by put()');
});

test('buildPositions accepts Chess960 games and refuses the unplayable variants', t => {
  const a = app(t);
  // Headerless 960 ([SetUp]/[FEN] with Shredder-style rights) loads — 960 is reviewable since
  // the variant.js adoption (2026-12-22), which replaced the old standard-only refusal.
  assert.ok(a.call('buildPositions',
    '[SetUp "1"]\n[FEN "bbrnqnkr/pppppppp/8/8/8/8/PPPPPPPP/BBRNQNKR w HChc - 0 1"]\n\n1. b3 e5 *').length >= 2);
  // A tagged 960 game loads too.
  assert.ok(a.call('buildPositions', '[Variant "Chess960"]\n\n1. e4 *').length >= 2);
  // Variants the engine cannot play are refused by name.
  assert.throws(() => a.call('buildPositions', '[Variant "Crazyhouse"]\n\n1. e4 *'), /Crazyhouse/);
  assert.throws(() => a.call('buildPositions', '[Variant "Atomic"]\n\n1. e4 *'), /Atomic/);
  // A standard game and a pasted standard FEN position are unaffected.
  assert.equal(a.call('buildPositions', '1. e4 e5 2. Nf3 Nc6 *').length, 5);
  assert.equal(a.call('buildPositions',
    '[SetUp "1"]\n[FEN "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1"]\n\n*').length, 1);
});

test('en passant and promotion keep working after the adoption (standard regression)', () => {
  // Black pawn d4, white pawn e4 (just double-pushed), ep square e3: dxe3 must capture.
  // (The capturing pawn must stand on the SAME rank as the landed pawn — d5 would only
  // offer the ordinary dxe4.)
  const ep = new Chess('rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1');
  assert.equal(ep.move('dxe3').san, 'dxe3');
  assert.equal(boardAt(ep, 'e3'), 'bp', 'the capturer sits on e3');
  assert.equal(boardAt(ep, 'e4'), null, 'the captured pawn is gone from e4');
  const promo = new Chess('8/P6k/8/8/8/8/8/4K3 w - - 0 1');
  assert.equal(promo.move('a8Q').san, 'a8=Q');
  assert.equal(boardAt(promo, 'a8'), 'wq');
});