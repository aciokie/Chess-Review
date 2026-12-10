import test from 'node:test';
import assert from 'node:assert/strict';
import {app, loadGame} from './helpers/app.mjs';

function review(t) {
  const a = app(t), S = loadGame(a, '1. f3 e5 2. g4 Qh4#');
  S.idx = 3;
  a.call('computeDerived');
  S.classif[3] = 'blunder';
  S.evals[2] = {cp: -30}; S.evals[3] = {mate: -1};
  S.bests[2] = {bestmove: 'g2g3', pv: 'g2g3 d7d5', lines: [{multipv: 1, pv: 'g2g3 d7d5', score: {cp: 0}}]};
  S.bests[3] = {bestmove: 'd8h4', pv: 'd8h4', lines: [{multipv: 1, pv: 'd8h4', score: {mate: -1}}]};
  S.playerKnown = true; S.meSide = 'w';
  a.call('buildUI'); a.call('renderAll');
  a.replace('createEngine', () => assert.fail('Engine explanations must not start a new search'));
  return a;
}

test('Insights can show an explanation from saved PVs without replacing coach text or changing scoring', async t => {
  const a = review(t), S = a.state, doc = a.dom.window.document;
  const snapshot = () => JSON.stringify({pgn:S.pgn,idx:S.idx,evals:S.evals,bests:S.bests,classif:S.classif,grades:S.moveGrades});
  const before = snapshot();
  assert.equal(a.call('renderMoveComment').querySelector('.ip-engine-explanation'), null, 'the feature is optional and off by default');
  await a.call('setSetting', 'engineExplanations', true);
  const section = doc.querySelector('.ip-engine-explanation');
  assert.ok(section);
  assert.equal(section.getAttribute('aria-label'), 'Engine explanation');
  assert.equal(section.open, false, 'the extra explanation starts as a compact disclosure');
  assert.match(section.querySelector('summary').textContent, /Engine.*checkmate/);
  assert.equal(section.querySelector('.ip-engine-explanation-summary').textContent, 'This allows Queen h4, checkmate.');
  assert.equal(section.querySelector('.ip-engine-explanation-detail').textContent, 'Better was Pawn g3, stopping the mate.');
  section.querySelector('summary').click();
  assert.equal(section.open, true, 'the full explanation is available on demand');
  assert.match(doc.querySelector('.insight-panel .ip-body .ip-text').textContent, /g4 is a blunder/,
    'the existing review commentary remains alongside the engine explanation');
  assert.equal(snapshot(), before, 'explanations are display-only');
  await a.call('setSetting', 'engineExplanations', false);
  assert.equal(doc.querySelector('.ip-engine-explanation'), null);
  assert.equal(snapshot(), before);
});

test('engine explanations never appear during review mistake practice', t => {
  const a = review(t), S = a.state, doc = a.dom.window.document;
  S.settings.engineExplanations = true;
  S.practice = {spots:[3], i:0, solving:true, busy:false, rolling:false, demoing:false};
  a.call('renderReview');
  assert.ok(doc.querySelector('.practice-coach'));
  assert.equal(doc.querySelector('.ip-engine-explanation'), null, 'no stored line or explanation leaks the answer while practicing');
});

test('engine explanations stay out of unplayed Explore variations', t => {
  const a = app(t), S = loadGame(a, '1. e4 e5');
  a.call('computeDerived'); a.call('buildUI'); a.call('renderAll');
  S.settings.engineExplanations = true; S.meta = {explore:true}; S.analysisMode = true;
  S.variation = {branchIdx:0, idx:1, positions:S.positions.map((p,i)=>({...p,eval:S.evals[i],best:S.bests[i]}))};
  a.call('renderReview');
  assert.equal(a.dom.window.document.querySelector('.ip-engine-explanation'), null);
});
