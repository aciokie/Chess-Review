import test from 'node:test';
import assert from 'node:assert/strict';
import {PANEL_DESIGNS, migrateModernAccuracyDesign} from '../lib/panel-designs.js';
import {app, loadGame} from './helpers/app.mjs';

test('the banded accuracy overview is the display default; Original and prior phase views remain selectable', () => {
  const design = PANEL_DESIGNS.find(item => item.panel === 'accuracy');
  assert.equal(design.default, 'phases-band');
  assert.deepEqual(design.versions.map(version => version.id), ['phases-band', 'pages', 'phases-modern', 'phases-modern-v2']);
});

test('banded overview adds overall scores and uses the same five performance bands without changing phase stats', t => {
  const a = app(t), S = loadGame(a, '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');
  a.call('computeDerived'); a.call('buildUI'); a.call('renderAll');
  const doc = a.dom.window.document;
  S.settings.accuracyDesign = 'phases-band';
  S.acc = {w: 95, b: 84};
  a.call('renderStats');
  const cards = () => [...doc.querySelectorAll('.acc-scorecard')];
  const categories = () => cards().map(card => card.dataset.phaseCategory);
  assert.deepEqual(categories(), ['excellent', 'good']);
  assert.match(cards()[0].getAttribute('aria-label'), /95\.0/);
  assert.match(cards()[1].getAttribute('aria-label'), /84\.0/);
  assert.deepEqual(cards().map(card => card.style.getPropertyValue('--score-color')),
    ['var(--q-excellent)', 'var(--q-good)']);
  assert.match(cards()[0].getAttribute('aria-label'), /excellent/i);
  assert.ok(doc.querySelector('.acc-modern-grid'), 'the existing phase/stat overview remains present');

  for (const [score, expected] of [[90, 'excellent'], [80, 'good'], [65, 'inacc'], [50, 'mistake'], [49, 'blunder']]) {
    S.acc = {w: score, b: score}; a.call('renderStats');
    assert.deepEqual(categories(), [expected, expected], `${score} accuracy uses ${expected}`);
  }
  S.acc = {w: null, b: 80}; a.call('renderStats');
  assert.equal(cards()[0].hasAttribute('data-phase-category'), false, 'a missing score has no performance band');
  S.acc = {w: NaN, b: 80}; a.call('renderStats');
  assert.equal(cards()[0].querySelector('.acc-dial .acc-val').textContent, '—', 'non-finite scores render as missing');
  S.analyzing = true; a.call('renderStats');
  assert.ok(cards().every(card => !card.hasAttribute('data-phase-category')), 'pending results keep neutral player colors');
  S.analyzing = false;

  S.settings.accuracyDesign = 'phases-modern'; a.call('renderStats');
  assert.equal(doc.querySelector('.acc-scorecards'), null, 'the earlier phase view remains unchanged');
});

test('the banded overview colours each phase accuracy like the scorecards (upstream phase-performance port)', t => {
  const a = app(t), S = loadGame(a, '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');
  a.call('computeDerived'); a.call('buildUI'); a.call('renderAll');
  const doc = a.dom.window.document;
  S.settings.accuracyDesign = 'phases-band';
  S.acc = {w: 95, b: 84};
  S.phaseAcc = {w: {opening: 92, middlegame: 70, endgame: 40}, b: {opening: 55, middlegame: 81, endgame: null}};
  a.call('renderStats');
  // This render completes a review, so the overview reveal is mounted; settle it so the
  // textContent assertions below see the final DOM (the harness never runs rAF frames).
  a.run('overviewReveal.stop()');
  const cells = phase => [...doc.querySelector(`.acc-phase-row[data-phase="${phase}"]`).querySelectorAll('.acc-phase-value')];
  assert.equal(cells('opening')[0].dataset.phaseCategory, 'excellent', 'White 92');
  assert.equal(cells('opening')[1].dataset.phaseCategory, 'mistake', 'Black 55');
  assert.ok(cells('opening')[0].style.color, 'the band colour is applied inline');
  assert.equal(cells('middlegame')[0].dataset.phaseCategory, 'inacc', '70');
  assert.equal(cells('middlegame')[1].dataset.phaseCategory, 'good', '81');
  const endgame = cells('endgame');
  assert.equal(endgame[0].dataset.phaseCategory, 'blunder', '40');
  assert.equal(endgame[1].dataset.phaseCategory, undefined, 'a missing phase score stays unband');
  assert.equal(endgame[1].textContent, '—');
  // The Elo columns are never banded.
  for (const phase of ['opening', 'middlegame', 'endgame']) {
    assert.equal([...doc.querySelectorAll(`.acc-phase-row[data-phase="${phase}"] .acc-phase-elo`)]
      .some(node => node.dataset.phaseCategory), false);
  }
});

test('unmodified Modern users migrate once; deliberate custom choices stay put', () => {
  const modern = {uiSetup: 'modern', accuracyDesign: 'pages'};
  assert.equal(migrateModernAccuracyDesign(modern), true);
  assert.equal(modern.accuracyDesign, 'phases-band');
  assert.equal(modern.modernAccuracyVersion, 1);
  assert.equal(migrateModernAccuracyDesign(modern), false, 'the migration runs only once');

  const custom = {uiSetup: 'custom', uiSetupBase: 'modern', accuracyDesign: 'pages'};
  assert.equal(migrateModernAccuracyDesign(custom), false);
  assert.equal(custom.accuracyDesign, 'pages');
  const optedOut = {uiSetup: 'modern', accuracyDesign: 'phases-modern', modernAccuracyVersion: 1};
  assert.equal(migrateModernAccuracyDesign(optedOut), false);
  assert.equal(optedOut.accuracyDesign, 'phases-modern');
});
