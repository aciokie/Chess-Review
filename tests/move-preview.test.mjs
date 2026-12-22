// The hover move preview (ported from upstream's lib/move-preview.js). Unit level: a jsdom
// board, a makePiece whose imgs stub WAAPI `animate` (so slides are countable), and injected
// timers (the module takes them) drive the animation chain deterministically. The castling
// adaptation is the fork's reason to own this file: upstream's chess.js reports rookFrom/kingTo,
// ours does not, so the module derives the rook's slide — without the adaptation a castled
// preview animates ONE piece (the king) while the rook pops into place.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createMovePreview } from '../lib/move-preview.js';

const SQUARES = ['a1','d1','e1','f1','g1','h1','e8','a8','h8','e2','e4','d2','f2','c3','d5','f6','g5','b1','c1','e7','e5','e3'];

function fixture() {
  const dom = new JSDOM(`<!doctype html><body><div class="board"></div></body>`);
  const doc = dom.window.document;
  const board = doc.querySelector('.board');
  const squares = {};
  for (const name of SQUARES) {
    const cell = doc.createElement('div');
    cell.className = 'sq ' + ((name.charCodeAt(0) + Number(name[1])) % 2 ? 'light' : 'dark');
    board.append(cell);
    squares[name] = cell;
  }
  const slides = [];
  const makePiece = (type, side) => {
    const img = doc.createElement('img');
    img.className = 'piece-img';
    img.dataset.piece = side + type;
    img.animate = () => { slides.push(1); return { cancel() {}, onfinish: null }; };
    return img;
  };
  const timers = [];
  const preview = createMovePreview({
    setTimer: fn => { timers.push(fn); return timers.length; },
    clearTimer: id => { if (id) timers[id - 1] = null; },
  });
  const owner = doc.createElement('button');
  board.append(owner); // the owner stays connected, like a real link inside the page
  // Fire the single pending timer (the module chains through later()).
  const run = () => { const t = timers.find(Boolean); assert.ok(t, 'a timer is pending'); timers[timers.indexOf(t)] = null; t(); };
  return { dom, doc, board, squares, slides, preview, owner, timers, run, makePiece };
}

const pieceAt = (squares, name) => squares[name].querySelector('.piece-img')?.dataset.piece ?? null;
// The layer clones the squares in insertion order, so cell i belongs to SQUARES[i].
const layerPiece = (board, squares, name) => {
  const cells = [...board.querySelector('.move-preview').querySelectorAll('.sq')];
  return cells[Object.keys(squares).indexOf(name)]?.querySelector('.piece-img')?.dataset.piece ?? null;
};

test('a castling preview slides BOTH the king and the rook (the fork adaptation)', () => {
  const f = fixture();
  const fen = 'r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1';
  const sans = [];
  f.preview.show({ board: f.board, squares: f.squares, makePiece: f.makePiece,
    currentFen: fen, baseFen: fen, played: null, uci: 'e1g1', owner: f.owner,
    onMove: san => sans.push(san), hold: true, duration: 160 });
  assert.ok(f.board.querySelector('.move-preview'), 'the disposable layer exists');
  assert.ok(f.board.classList.contains('previewing-move'), 'the real board is marked previewing');
  assert.equal(f.slides.length, 2, 'king AND rook slides are animated (upstream\'s chess.js reports rookFrom; ours does not)');
  assert.deepEqual(sans, ['O-O']);
  assert.equal(layerPiece(f.board, f.squares, 'g1'), 'wK', 'the king landed on g1');
  assert.equal(layerPiece(f.board, f.squares, 'f1'), 'wR', 'the rook landed on f1');
  assert.equal(layerPiece(f.board, f.squares, 'e1'), null, 'the king left e1');
  assert.equal(layerPiece(f.board, f.squares, 'h1'), null, 'the rook left h1');
  assert.equal(pieceAt(f.squares, 'g1'), null, 'the real board is untouched — pieces live on the layer');
  f.preview.cancel();
  assert.equal(f.board.querySelector('.move-preview'), null, 'cancel removes the layer');
  assert.ok(!f.board.classList.contains('previewing-move'));
});

test('a single move paints, announces its SAN once, and holds until released', () => {
  const f = fixture();
  const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const sans = [];
  f.preview.show({ board: f.board, squares: f.squares, makePiece: f.makePiece,
    currentFen: fen, baseFen: fen, played: null, uci: 'e2e4', owner: f.owner,
    onMove: san => sans.push(san), hold: true, duration: 160 });
  assert.equal(f.slides.length, 1, 'one slide for a quiet move');
  assert.deepEqual(sans, ['e4']);
  assert.equal(f.timers.filter(Boolean).length, 0, 'hold:true never auto-returns');
  f.preview.release(f.owner); // pointer leave starts the unwind; its first step is synchronous
  assert.deepEqual(sans, ['e4', 'e4'], 'the unwind re-announces the step it retracts');
  f.preview.release(f.owner); // returning is set — a second release is a no-op
  assert.equal(f.timers.filter(Boolean).length, 1, 'still unwinding');
  f.run(); // the scheduled back() reaches index 0 → cancel
  assert.equal(f.board.querySelector('.move-preview'), null, 'the unwind finishes by tearing the layer down');
});

test('motion:false paints the final position immediately and still unwinds', () => {
  const f = fixture();
  const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const sans = [];
  let badged = 0;
  f.preview.show({ board: f.board, squares: f.squares, makePiece: f.makePiece,
    makeBadge: () => { badged++; const b = f.doc.createElement('span'); b.className = 'sq-badge'; return b; },
    currentFen: fen, baseFen: fen, played: null, uci: 'e2e4', owner: f.owner,
    onMove: san => sans.push(san), hold: false, motion: false, duration: 160 });
  assert.equal(f.slides.length, 0, 'no animation at all without motion');
  assert.deepEqual(sans, ['e4'], 'the final SAN is announced once');
  assert.equal(badged, 1, 'the destination badge is placed immediately');
  assert.equal(f.timers.filter(Boolean).length, 1, 'hold:false schedules the auto-return');
  f.run(); // session.back with motion:false cancels at once
  assert.equal(f.board.querySelector('.move-preview'), null);
});

test('a two-move line steps forward and unwinds through both SANs', () => {
  const f = fixture();
  const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const sans = [];
  f.preview.show({ board: f.board, squares: f.squares, makePiece: f.makePiece,
    currentFen: fen, baseFen: fen, played: null, uci: 'e2e4 e7e5', owner: f.owner,
    onMove: san => sans.push(san), hold: true, duration: 160 });
  assert.deepEqual(sans, ['e4'], 'the first step plays immediately');
  f.run(); // the scheduled forward step
  assert.deepEqual(sans, ['e4', 'e5']);
  f.preview.release(f.owner);
  assert.deepEqual(sans, ['e4', 'e5', 'e5'], 'the unwind re-announces each step it retracts');
  f.run(); // back to the start position
  assert.equal(sans.at(-1), 'e4');
  f.run(); // index 0 → cancel
  assert.equal(f.board.querySelector('.move-preview'), null);
});

test('bad input never opens a layer', () => {
  const f = fixture();
  const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const base = { board: f.board, squares: f.squares, makePiece: f.makePiece,
    currentFen: fen, baseFen: fen, played: null, owner: f.owner };
  f.preview.show({ ...base, uci: 'not-a-move' });
  f.preview.show({ ...base, uci: 'e2e4', owner: f.doc.createElement('button') }); // detached owner
  f.preview.show({ ...base, uci: 'e2e9' }); // illegal square
  assert.equal(f.board.querySelector('.move-preview'), null, 'no layer for invalid input');
});
