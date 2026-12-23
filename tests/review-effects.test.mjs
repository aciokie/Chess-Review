// The Dopamine review mode (upstream's lib/review-effects.js, adopted 2026-12-22): the board
// effect overlay, the mode attribute, the commentary-column restyle hooks and the guarantee
// that matters most — the default ("normal") changes NOTHING about the current review.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createReviewEffects } from '../lib/review-effects.js';
import { app, loadGame } from './helpers/app.mjs';

function dom() {
  const d = new JSDOM('<!doctype html><body><div class="board"></div></body>');
  return { doc: d.window.document, board: d.window.document.querySelector('.board') };
}

test('the effect overlay follows the lifecycle: show once, dedupe repaints, clear on change', () => {
  const { doc, board } = dom();
  const fx = createReviewEffects(doc);
  const opts = { category: 'brilliant', square: 'e4', flipped: false, motion: false };
  fx.update(board, { ...opts, key: 'k1', enabled: true });
  assert.equal(board.querySelectorAll('.dopamine-effect').length, 1, 'the first result shows the effect');
  assert.equal(board.querySelector('.dopamine-effect').dataset.category, 'brilliant');
  // A repaint of the SAME position (same key) must not replay it.
  fx.update(board, { ...opts, key: 'k1', enabled: true });
  assert.equal(board.querySelectorAll('.dopamine-effect').length, 1);
  // A different position replays; navigating away (category null) clears.
  fx.update(board, { ...opts, key: 'k2', enabled: true });
  assert.equal(board.querySelectorAll('.dopamine-effect').length, 1, 'one overlay at a time');
  fx.update(board, { key: 'k3', category: null, enabled: true });
  assert.equal(board.querySelectorAll('.dopamine-effect').length, 0, 'leaving the move clears');
  // Disabled mode clears immediately.
  fx.update(board, { ...opts, key: 'k4', enabled: true });
  fx.update(board, { ...opts, key: 'k4', enabled: false });
  assert.equal(board.querySelectorAll('.dopamine-effect').length, 0);
  fx.clear();
});

test('book and forced never celebrate; motion off paints a static origin', () => {
  const { doc, board } = dom();
  const fx = createReviewEffects(doc);
  for (const category of ['book', 'forced', 'nonsense']) {
    fx.update(board, { key: category, category, square: 'e4', enabled: true, motion: true });
    assert.equal(board.querySelectorAll('.dopamine-effect').length, 0, category + ' has no effect');
  }
  fx.update(board, { key: 'x', category: 'mistake', square: 'd4', enabled: true, motion: false });
  const node = board.querySelector('.dopamine-effect');
  assert.ok(node, 'a graded category still shows');
  assert.equal(node.dataset.motion, 'off', 'reduced motion paints without animation parts');
  assert.equal(node.querySelectorAll('.dopamine-spark').length, 0);
  fx.clear();
});

test('the default review is untouched: no attribute, no overlay, plain commentary', t => {
  const a = app(t);
  loadGame(a, '1. e4 e5 2. g4 *');
  a.call('computeDerived');
  a.call('buildUI'); a.call('buildBoard');
  assert.equal(a.state.settings.reviewMode, 'normal', 'the fork default');
  a.call('applySettings');
  assert.equal(a.dom.window.document.documentElement.dataset.reviewMode, 'normal');
  let ply = -1;
  for (let i = 1; i < a.state.classif.length; i++) {
    if (a.state.classif[i] && a.state.classif[i] !== 'book') { ply = i; break; }
  }
  assert.ok(ply > 0);
  a.state.idx = ply; a.call('paintBoard');
  assert.equal(a.dom.window.document.querySelectorAll('.dopamine-effect').length, 0, 'normal mode never plays effects');
  const body = a.call('renderMoveComment');
  assert.ok(!body.className.includes('dopamine-comment'), 'the commentary keeps its standard styling');
});

test('dopamine mode: attribute, overlay on the graded move, styled commentary, and back off clears', async t => {
  const a = app(t);
  loadGame(a, '1. e4 e5 2. g4 *');
  a.call('computeDerived');
  a.call('buildUI'); a.call('buildBoard');
  let ply = -1;
  for (let i = 1; i < a.state.classif.length; i++) {
    if (a.state.classif[i] && a.state.classif[i] !== 'book') { ply = i; break; }
  }
  a.state.idx = ply;
  await a.call('setSetting', 'reviewMode', 'dopamine');
  assert.equal(a.dom.window.document.documentElement.dataset.reviewMode, 'dopamine');
  a.call('paintBoard');
  const board = a.dom.window.document.querySelector('.board');
  const effect = board.querySelector('.dopamine-effect');
  assert.ok(effect, 'the graded move celebrates');
  assert.equal(effect.dataset.category, a.state.classif[ply]);
  const body = a.call('renderMoveComment');
  assert.ok(body.className.includes('dopamine-comment'), 'the commentary column is restyled');
  assert.equal(body.dataset.moveCategory, a.state.classif[ply]);
  assert.match(body.querySelector('.ip-move').textContent, /·/, 'the move names its category with the dot');
  // Switching back clears the overlay and the attribute immediately.
  await a.call('setSetting', 'reviewMode', 'normal');
  assert.equal(a.dom.window.document.documentElement.dataset.reviewMode, 'normal');
  assert.equal(board.querySelectorAll('.dopamine-effect').length, 0);
  const plain = a.call('renderMoveComment');
  assert.ok(!plain.className.includes('dopamine-comment'));
});

test('an unknown or missing saved reviewMode falls back to normal', t => {
  const a = app(t);
  const saved = { reviewMode: 'encore' };
  a.call('migrateBadgeSettings', saved);
  assert.equal(saved.reviewMode, 'normal');
  const fresh = {};
  a.call('migrateBadgeSettings', fresh);
  assert.equal(fresh.reviewMode, 'normal');
});