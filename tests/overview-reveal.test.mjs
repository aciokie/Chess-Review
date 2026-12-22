// The overview reveal (ported from upstream's lib/overview-reveal.js, selectors adapted to the
// fork's banded-overview markup). Unit level: controlled frames drive the clock so the animation
// is deterministic. Integration level: the real analysis.js renderStats mounts it only for a
// freshly completed review on the Accuracy page — restored reviews and background refinements
// never replay it, and reduced motion skips it entirely.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { createOverviewReveal, OVERVIEW_REVEAL_DURATION } from '../lib/overview-reveal.js';
import { app, loadGame } from './helpers/app.mjs';

test('the reveal CSS ships with the module (without it the reveal renders garbled)', () => {
  // Upstream keeps these in lib/panel-designs.css, which the fork does not have — they live in
  // styles.css. The ghost reserves geometry, the accessible copy is screen-reader-only, the ink
  // counts up on top; a deleted rule silently breaks the animation's appearance.
  const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  for (const rule of [
    /\.acc-reveal-slot \{ display: inline-block; position: relative; white-space: pre; \}/,
    /\.acc-reveal-ghost \{ visibility: hidden; \}/,
    /\.acc-reveal-accessible \{ position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset\(50%\); \}/,
    /\.acc-reveal-ink \{ position: absolute; inset: 0; white-space: pre; text-align: inherit; \}/,
  ]) assert.match(css, rule, `missing rule ${rule}`);
});

function fixture() {
  const dom = new JSDOM(`<!doctype html><body><div class="panel">
    <span class="acc-name">Ana</span>
    <span class="acc-elo-label">Bob</span>
    <strong class="acc-val">95.0</strong>
    <span class="acc-estimate">≈ 1500 Elo</span>
    <span class="acc-phase-value">92.0</span>
    <svg><circle class="acc-dial-fill" stroke-dasharray="71.25 100"></circle></svg>
  </div></body>`, { pretendToBeVisual: true });
  return dom.window.document.querySelector('.panel');
}

function frameClock() {
  const frames = [];
  return { frames, reveal: createOverviewReveal({ requestFrame: cb => { frames.push(cb); return frames.length; }, cancelFrame: () => {} }) };
}

test('the reveal counts numbers up, writes names, counts the dial arc, then restores everything', () => {
  const panel = fixture();
  const { frames, reveal } = frameClock();
  const game = { positions: 'x' };
  reveal.mount(panel, { game, key: 'k1', once: 'o1', enabled: true });
  assert.equal(frames.length, 1, 'exactly one frame is scheduled');
  assert.equal(panel.dataset.revealing, 'true');
  assert.equal(panel.querySelector('.acc-val .acc-reveal-accessible').textContent, '95.0',
    'the accessible copy carries the true text for screen readers');
  assert.equal(panel.querySelector('.acc-phase-value .acc-reveal-accessible').textContent, '92.0',
    'the fork\'s phase-value spans animate too');
  frames[0](0); // first tick: started = 0, progress 0 — the ink shows the zero state
  assert.equal(panel.querySelector('.acc-val .acc-reveal-ink').textContent, '0.0');
  frames[1](OVERVIEW_REVEAL_DURATION / 2);
  const mid = panel.querySelector('.acc-val .acc-reveal-ink').textContent;
  assert.ok(mid !== '95.0' && mid !== '0.0', `mid-reveal the ink shows a partial value (${mid})`);
  frames[2](OVERVIEW_REVEAL_DURATION); // progress 1 → finish()
  assert.equal(panel.dataset.revealing, undefined);
  assert.equal(panel.querySelector('.acc-reveal-slot'), null, 'finish restores the original children');
  assert.equal(panel.querySelector('.acc-val').textContent, '95.0');
  assert.equal(panel.querySelector('.acc-phase-value').textContent, '92.0');
  assert.equal(panel.querySelector('.acc-dial-fill').getAttribute('stroke-dasharray'), '71.25 100');
});

test('once names the review: refined values of the same review never replay', () => {
  const panel = fixture();
  const { frames, reveal } = frameClock();
  const game = { positions: 'x' };
  reveal.mount(panel, { game, key: 'k1', once: 'o1', enabled: true });
  assert.equal(frames.length, 1);
  reveal.stop();
  reveal.mount(panel, { game, key: 'k2', once: 'o1', enabled: true });
  assert.equal(frames.length, 1, 'the refined numbers just appear');
  reveal.mount(panel, { game, key: 'k3', once: 'o2', enabled: true });
  assert.equal(frames.length, 2, 'a different review plays');
  reveal.stop();
});

test('matches identifies the active reveal by panel, game and key', () => {
  const panel = fixture();
  const { reveal } = frameClock();
  const game = { positions: 'x' };
  assert.equal(reveal.matches(panel, game, 'k1'), false);
  reveal.mount(panel, { game, key: 'k1', once: 'o1', enabled: true });
  assert.equal(reveal.matches(panel, game, 'k1'), true);
  assert.equal(reveal.matches(panel, game, 'k2'), false);
  assert.equal(reveal.matches(panel, { positions: 'y' }, 'k1'), false);
  reveal.stop();
  assert.equal(reveal.matches(panel, game, 'k1'), false);
});

test('prefers-reduced-motion skips the reveal on the first tick', () => {
  const dom = new JSDOM(`<!doctype html><body><div class="panel"><strong class="acc-val">95.0</strong></div></body>`);
  dom.window.matchMedia = () => ({ matches: true });
  const panel = dom.window.document.querySelector('.panel');
  const frames = [];
  const reveal = createOverviewReveal({ requestFrame: cb => { frames.push(cb); return frames.length; }, cancelFrame: () => {} });
  reveal.mount(panel, { game: {}, key: 'k', once: 'o', enabled: true });
  assert.equal(frames.length, 1);
  frames[0](0); // the tick sees reduce and stops: restored, nothing further scheduled
  assert.equal(frames.length, 1);
  assert.equal(panel.querySelector('.acc-reveal-slot'), null);
  assert.equal(panel.querySelector('.acc-val').textContent, '95.0');
});

test('a disabled reveal consumes its once without animating', () => {
  const panel = fixture();
  let frames = 0;
  const reveal = createOverviewReveal({ requestFrame: () => { frames++; return 1; }, cancelFrame: () => {} });
  const game = { positions: 'x' }; // the SAME reference: seen is keyed by game identity
  reveal.mount(panel, { game, key: 'k', once: 'o', enabled: false });
  assert.equal(frames, 0);
  assert.equal(panel.dataset.revealing, undefined);
  reveal.mount(panel, { game, key: 'k2', once: 'o', enabled: true });
  assert.equal(frames, 0, 'the consumed once is not re-offered');
});

test('a completed review mounts the reveal; restored reviews never replay it', t => {
  const a = app(t), S = loadGame(a, '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');
  a.call('computeDerived'); a.call('buildUI'); a.call('renderAll');
  const doc = a.dom.window.document;
  S.settings.accuracyDesign = 'phases-band';
  S.acc = { w: 95, b: 84 };
  // renderAll already consumed this batch's `once` (the harness fabricates finite evals, so the
  // default render mounted a reveal there). A completed batch bumps batchGen — that is the real
  // "a fresh review finished" signal the once-key rides on.
  S.batchGen = (S.batchGen || 0) + 1;
  a.call('renderStats');
  let panel = doc.querySelector('.accuracy-panel');
  assert.equal(panel.dataset.revealing, 'true', 'a fresh completed review plays the reveal');
  assert.ok(panel.querySelector('.acc-reveal-slot'), 'the animated copies exist');
  assert.equal(panel.querySelector('.acc-dial .acc-reveal-accessible').textContent, '95.0');
  a.run('overviewReveal.stop()');
  assert.equal(panel.dataset.revealing, undefined);
  assert.equal(panel.querySelector('.acc-reveal-slot'), null);
  assert.ok([...panel.querySelectorAll('.acc-val')].some(node => node.textContent === '95.0'),
    'stop() restores the final numbers');
  // The restored-review guard: the same render with the flag set mounts nothing.
  S.restoredAnalysis = true;
  a.call('renderStats');
  panel = doc.querySelector('.accuracy-panel');
  assert.equal(panel.dataset.revealing, undefined);
  assert.equal(panel.querySelector('.acc-reveal-slot'), null, 'a restored review opens with its full results');
});