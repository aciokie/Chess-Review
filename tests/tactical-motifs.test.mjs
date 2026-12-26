import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../lib/chess.js';
import { detectMotifs, MOTIF_TYPES } from '../lib/tactical-motifs.js';

// Every fixture below is a real position run through this fork's lib/chess.js.
// These tests exist because the first version of the module called chess.clone()
// and chess._kings — neither exists here — so detection threw on every ply and
// the review's try/catch silently reduced every position to zero motifs.

const kinds = (motifs) => motifs.map((m) => m.type);
const one = (motifs, type) => motifs.find((m) => m.type === type);

test('MOTIF_TYPES only advertises what the module can actually produce', () => {
  assert.deepEqual([...MOTIF_TYPES].sort(), [
    'discovered-attack', 'double-attack', 'fork', 'hanging-piece', 'pin', 'sacrifice', 'skewer',
  ]);
});

test('a knight fork of king and rook is detected', () => {
  // White knight b5 -> c7 attacks the black king on e8 and the rook on a8.
  const chess = new Chess('r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1');
  const motifs = detectMotifs(chess, 'b5', 'c7', 'w');
  const fork = one(motifs, 'fork');
  assert.ok(fork, `expected a fork, got ${JSON.stringify(kinds(motifs))}`);
  assert.equal(fork.piece, 'n');
  const squares = fork.targets.map((t) => t.square).sort();
  assert.deepEqual(squares, ['a8', 'e8']);
});

test('an absolute pin is detected along a rook file', () => {
  // Black knight e4 is pinned to the black king e8 by the white rook e1.
  const chess = new Chess('4k3/8/8/8/4n3/8/8/4R1K1 w - - 0 1');
  const pin = one(detectMotifs(chess, null, null, 'w'), 'pin');
  assert.ok(pin, 'expected a pin');
  assert.equal(pin.square, 'e4');
  assert.equal(pin.pinnedBy, 'r');
  assert.equal(pin.absolute, true);
});

test('a skewer is detected when a more valuable piece fronts a lesser one', () => {
  // Black queen a7 in front of the black rook a8, on the white rook a1's file.
  const chess = new Chess('r5k1/q7/8/8/8/8/8/R5K1 w - - 0 1');
  const skewer = one(detectMotifs(chess, null, null, 'w'), 'skewer');
  assert.ok(skewer, 'expected a skewer');
  assert.equal(skewer.target.square, 'a7');
  assert.equal(skewer.behind.square, 'a8');
});

test('a hanging knight is reported for the side that must act', () => {
  // Black knight d5 is attacked by the white c4 pawn and defended by nothing.
  const chess = new Chess('4k3/8/8/3n4/2P5/8/8/4K3 w - - 0 1');
  // A quiet king move keeps the c4 pawn where it is; Black is then to move with
  // its knight still hanging.
  const motifs = detectMotifs(chess, 'e1', 'e2', 'w');
  const hanging = one(motifs, 'hanging-piece');
  assert.ok(hanging, `expected a hanging piece, got ${JSON.stringify(kinds(motifs))}`);
  assert.equal(hanging.square, 'd5');
});

test('moving a blocker uncovers a discovered attack', () => {
  // White bishop b2 aims at the black queen g7; the knight on d4 blocks it.
  const chess = new Chess('4k3/6q1/8/8/3N4/8/1B6/4K3 w - - 0 1');
  const motifs = detectMotifs(chess, 'd4', 'c6', 'w');
  const discovered = one(motifs, 'discovered-attack');
  assert.ok(discovered, `expected a discovered attack, got ${JSON.stringify(kinds(motifs))}`);
  assert.equal(discovered.revealed[0].target.square, 'g7');
  assert.equal(discovered.revealed[0].attacker.square, 'b2');
});

test('giving a queen for a pawn on a defended square reads as a sacrifice', () => {
  // White queen h5 takes h7; the black king g8 recaptures.
  const chess = new Chess('6k1/7p/8/7Q/8/8/8/4K3 w - - 0 1');
  const motifs = detectMotifs(chess, 'h5', 'h7', 'w');
  assert.ok(one(motifs, 'sacrifice'), `expected a sacrifice, got ${JSON.stringify(kinds(motifs))}`);
});

test('two attackers on one target read as a double attack', () => {
  // White knight g5 and bishop c4 both attack the black knight f7.
  const chess = new Chess('4k3/5n2/8/6N1/2B5/8/8/4K3 w - - 0 1');
  const motifs = detectMotifs(chess, null, null, 'w');
  assert.ok(one(motifs, 'double-attack'), `expected a double attack, got ${JSON.stringify(kinds(motifs))}`);
});

test('detection never throws and never returns a non-array for a real game', () => {
  const game = new Chess();
  const moves = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7',
    'Re1', 'b5', 'Bb3', 'd6', 'c3', 'O-O', 'h3', 'Nb8', 'd4', 'Nbd7'];
  for (const san of moves) {
    const before = new Chess(game.fen());
    const move = game.move(san);
    const motifs = detectMotifs(before, move.from, move.to, move.color);
    assert.ok(Array.isArray(motifs), `detectMotifs returned ${typeof motifs} after ${san}`);
    for (const m of motifs) {
      assert.ok(MOTIF_TYPES.includes(m.type), `unknown motif type ${m.type}`);
      assert.equal(typeof m.description, 'string');
    }
  }
});

test('an illegal or stale move degrades to position-only motifs instead of throwing', () => {
  const chess = new Chess('4k3/8/8/8/4n3/8/8/4R1K1 w - - 0 1');
  assert.doesNotThrow(() => detectMotifs(chess, 'a1', 'a8', 'w'));
  const motifs = detectMotifs(chess, 'a1', 'a8', 'w');
  assert.ok(Array.isArray(motifs));
  // The rook pin on e4 is a board fact, so it must still be reported.
  assert.ok(one(motifs, 'pin'));
});

const motifTypes = (fen, from, to, promotion) => {
  const chess = new Chess(fen);
  return detectMotifs(chess, from, to, chess.turn(), promotion).map((m) => m.type);
};

test('a capture the opponent cannot legally play is not a sacrifice', () => {
  // Qxf7+: only the king attacks f7, and the c4 bishop defends it.
  assert.ok(!motifTypes('r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', 'h5', 'f7').includes('sacrifice'));
  // Without the bishop the king really can take the queen.
  assert.ok(motifTypes('r1bqkb1r/pppp1ppp/2n2n2/4p2Q/4P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', 'h5', 'f7').includes('sacrifice'));
});

test('the rook that castles is not reported as a discovered attack', () => {
  assert.ok(!motifTypes('4k3/5p2/8/8/8/8/8/4K2R w K - 0 1', 'e1', 'g1').includes('discovered-attack'));
});

test('a promotion is read on the board it produces', () => {
  // a8=Q attacks both the h8 rook and the a2 knight.
  assert.ok(motifTypes('7r/P6k/8/8/8/8/n7/4K3 w - - 0 1', 'a7', 'a8', 'q').includes('fork'));
});
