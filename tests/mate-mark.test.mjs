import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { app, loadGame, branch } from './helpers/app.mjs';
import { CHECKMATE_BADGES, checkmateBadgeSvg } from '../lib/mate-mark.js';
import { ENAMEL_PALETTE } from '../lib/badge-enamel.js';

// Ported from upstream 406157fa ("show checkmate on the board"). The learning-board
// test is dropped (this fork removed the Learn module).
// 2026-12-22: lib/mate-mark.js was REPLACED by upstream's superset (4 styles + the
// appearance-aware checkmateBadgeSvg + badgeKey dedupe). The fork keeps "rounded" as its
// default — byte-identical to the glyph it hardcoded before — so every behaviour test
// below still describes the same board; the style unit tests lock the adoption.
const FOOLS_MATE = '1. f3 e5 2. g4 Qh4#';

function review(t, pgn = FOOLS_MATE) {
  const a = app(t);
  loadGame(a, pgn); a.call('computeDerived');
  a.call('buildUI'); a.call('buildBoard');
  return a;
}
const squares = (a) => [...a.dom.window.document.querySelectorAll('.mate-glow')].map((n) => n.closest('.sq'));
const sqName = (a, node) => Object.entries(a.run('sqByName')).find(([, sq]) => sq === node)?.[0];

test('matedKingSquare only returns a square for checkmate', (t) => {
  const a = app(t);
  // Black to move, mated (Qg7 defended by Kg6 covers every escape).
  assert.equal(a.run("matedKingSquare(new Chess('7k/6Q1/6K1/8/8/8/8/8 b - - 0 1'))"), 'h8');
  // Plain check: black king e8 is attacked by the e7 queen but can capture it.
  assert.equal(a.run("matedKingSquare(new Chess('4k3/8/8/8/8/8/4Q3/4K3 b - - 0 1'))"), null);
  // Nothing: no king in check at all.
  assert.equal(a.run("matedKingSquare(new Chess('4k3/8/8/8/8/8/8/4K2R w K - 0 1'))"), null);
});

test('the final mated position marks the mated king with a glow and a "#" badge', (t) => {
  const a = review(t);
  a.state.idx = a.state.total; a.state.classif[a.state.idx] = 'best'; a.call('paintBoard');
  const marked = squares(a);
  assert.equal(marked.length, 1);
  assert.equal(sqName(a, marked[0]), 'e1');
  assert.ok(marked[0].querySelector('.mate-glow'));
  assert.equal(a.dom.window.document.querySelector('.mate-badge').getAttribute('aria-label'), 'Checkmate');
});

test('the mark clears when navigating away and returns on the final move', (t) => {
  const a = review(t);
  a.state.idx = a.state.total; a.call('paintBoard');
  assert.equal(squares(a).length, 1);
  a.state.idx -= 1; a.call('paintBoard');
  assert.equal(a.dom.window.document.querySelectorAll('.mate-glow, .mate-badge').length, 0);
  a.state.idx += 1; a.call('paintBoard'); a.call('paintBoard');
  assert.equal(a.dom.window.document.querySelectorAll('.mate-glow').length, 1);
});

test('the mark stays on the mated king when the board is flipped', (t) => {
  const a = review(t);
  a.state.idx = a.state.total; a.state.flipped = true; a.call('buildBoard');
  assert.equal(sqName(a, squares(a)[0]), 'e1');
});

test('a mate reached in a variation is marked, while a temporary check is not', (t) => {
  const a = review(t, '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6');
  const v = branch(a, a.state.total, 0);
  a.call('paintBoard');
  assert.equal(squares(a).length, 0);
  v.positions.push({ ...v.positions[0], fen: 'r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4', from: 'h5', to: 'f7', san: 'Qxf7#' });
  v.idx = 1; a.call('paintBoard');
  assert.equal(sqName(a, squares(a)[0]), 'e8');
  // A check that is not mate must not leave a mark behind.
  v.positions[1] = { ...v.positions[1], fen: 'rnbqkbnr/ppp2ppp/8/1B1pp3/4P3/8/PPPP1PPP/RNBQK1NR b KQkq - 1 3', from: 'f1', to: 'b5', san: 'Bb5+' };
  a.call('paintBoard');
  assert.equal(a.dom.window.document.querySelectorAll('.mate-glow, .mate-badge').length, 0);
});

test('the four marker styles render, and "rounded" is the pre-adoption glyph byte for byte', () => {
  assert.deepEqual(Object.keys(CHECKMATE_BADGES), ['slab', 'rounded', 'upright', 'slanted']);
  // The fork's old hardcoded badge, verbatim: this path/width/cap and the #e02e2e r=49 disc.
  // The whole adoption is appearance-neutral BECAUSE these values match the old inline SVG.
  assert.equal(CHECKMATE_BADGES.rounded.path, 'M43 25 37 75 M63 25 57 75 M27 41H75 M25 59H73');
  assert.equal(CHECKMATE_BADGES.rounded.width, 8.5);
  assert.equal(CHECKMATE_BADGES.rounded.cap, 'round');
  const svg = checkmateBadgeSvg({ checkmateBadge: 'rounded' });
  assert.ok(svg.includes(CHECKMATE_BADGES.rounded.path));
  assert.ok(svg.includes('stroke-width="8.5"') && svg.includes('stroke-linecap="round"'));
  assert.ok(svg.includes('r="49" fill="#e02e2e"'));
  assert.ok(svg.includes('data-checkmate-style="rounded"'));
  // Missing or unknown style -> upstream\'s fallback; every style renders.
  assert.ok(checkmateBadgeSvg({}).includes('data-checkmate-style="slab"'));
  assert.ok(checkmateBadgeSvg({ checkmateBadge: 'zigzag' }).includes('data-checkmate-style="slab"'));
  for (const id of Object.keys(CHECKMATE_BADGES)) {
    assert.ok(checkmateBadgeSvg({ checkmateBadge: id }).startsWith('<svg'), id);
  }
});

test('the marker disc follows the badge appearance', () => {
  const ink = checkmateBadgeSvg({ checkmateBadge: 'slab', badgeAppearance: 'ink-mineral' });
  assert.ok(ink.includes('r="48.5"') && ink.includes('#363236'), 'the ink-mineral disc');
  assert.ok(ink.includes('#e78781'), 'the ink-mineral glyph tint');
  const enamel = checkmateBadgeSvg({ checkmateBadge: 'slab', badgeAppearance: 'enamel' });
  assert.ok(enamel.includes(ENAMEL_PALETTE.checkmate.rim), 'the enamel rim');
  assert.ok(enamel.includes(ENAMEL_PALETTE.checkmate.ink), 'the enamel ink glyph');
});

test('migrateBadgeSettings validates the checkmate style', (t) => {
  const a = app(t);
  const saved = { badgeAppearance: 'solid', badgeFont: 'spacemono', badgeSymbols: {}, checkmateBadge: 'zigzag' };
  a.call('migrateBadgeSettings', saved);
  assert.equal(saved.checkmateBadge, 'rounded');
  const fresh = { badgeAppearance: 'solid', badgeFont: 'spacemono', badgeSymbols: {} };
  a.call('migrateBadgeSettings', fresh);
  assert.equal(fresh.checkmateBadge, 'rounded', 'a save from before the adoption gets the fork default');
});

test('the board badge follows the checkmateBadge setting and refreshes in place', (t) => {
  const a = review(t);
  a.state.idx = a.state.total; a.call('paintBoard');
  const badge = a.dom.window.document.querySelector('.mate-badge svg');
  assert.equal(badge.getAttribute('data-checkmate-style'), 'rounded', 'the fork default keeps the pre-adoption glyph');
  a.state.settings.checkmateBadge = 'slab';
  a.call('refreshMateBadgeStyle');
  const layer = a.dom.window.document.querySelector('.mate-badge-layer');
  const after = layer.querySelector('.mate-badge svg');
  assert.equal(after.getAttribute('data-checkmate-style'), 'slab');
  assert.equal(layer.dataset.badgeKey, checkmateBadgeSvg(a.state.settings), 'the dedupe key moves with the content');
  // A full repaint keeps the new style (mateMark dedupes on the key).
  a.call('paintBoard');
  assert.equal(a.dom.window.document.querySelector('.mate-badge svg').getAttribute('data-checkmate-style'), 'slab');
});

test('the Learn board keeps the fork marker pinned (standalone workspace)', () => {
  const src = fs.readFileSync(new URL('../lib/learning/workspace.js', import.meta.url), 'utf8');
  assert.match(src, /checkmateBadge:"rounded"/, 'Learn pins the pre-adoption glyph instead of falling back to slab');
});
