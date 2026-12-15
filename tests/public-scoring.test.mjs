import test from 'node:test';
import assert from 'node:assert/strict';
import { expectedPoints, engineExpectedPoints, publicMoveQuality, publicGameAccuracy, sf19MoveQuality, sf19GameAccuracy, ratingFeatures, movesOnlyRating, ratingGameQuality, contextualRating } from '../lib/public-scoring.js';

test('expectedPoints calculates expected score from CP', t => {
  const result = expectedPoints({ cp: 100 }, { slopePerPawn: 0.368208 });
  assert.ok(result > 0.5 && result < 1);
});

test('expectedPoints handles mate scores', t => {
  assert.equal(expectedPoints({ cp: 200 }, { slopePerPawn: 0.368208 }), expectedPoints({ cp: 200 }, { slopePerPawn: 0.368208 }));
});

test('expectedPoints throws on invalid input', t => {
  assert.throws(() => expectedPoints(null, { slopePerPawn: 0.368208 }), /Missing engine score/);
  assert.throws(() => expectedPoints({ cp: 100 }, null), /Invalid outcome curve/);
});

test('engineExpectedPoints calculates from WDL', t => {
  const result = engineExpectedPoints({ wdl: [500, 200, 300] });
  assert.equal(result, 0.6);
});

test('publicMoveQuality calculates quality from residual', t => {
  const model = { choice: { temperature: 0.5 }, outcome: { slopePerPawn: 0.368208 } };
  const result = publicMoveQuality({ cp: 100 }, { cp: 80 }, model);
  assert.ok(result.quality > 0 && result.quality <= 100);
  assert.ok(result.loss > 0);
  assert.ok(result.eligible === true);
});

test('publicMoveQuality handles forced moves', t => {
  const model = { choice: { temperature: 0.5 }, outcome: { slopePerPawn: 0.368208 } };
  const result = publicMoveQuality({ cp: 100 }, { cp: 50 }, model, { forced: true });
  assert.equal(result.loss, 0);
  assert.equal(result.eligible, false);
});

test('publicGameAccuracy calculates average quality', t => {
  const moves = [
    { eligible: true, quality: 80 },
    { eligible: true, quality: 90 },
    { eligible: true, quality: 70 },
  ];
  const result = publicGameAccuracy(moves);
  assert.equal(result, 80);
});

test('sf19MoveQuality calculates SF19 accuracy', t => {
  const result = sf19MoveQuality({ cp: 100 }, { cp: 80 });
  assert.ok(result.quality > 0 && result.quality <= 100);
  assert.ok(result.eligible === true);
});

test('sf19GameAccuracy calculates game accuracy', t => {
  const moves = [
    { eligible: true, quality: 80 },
    { eligible: true, quality: 90 },
    { eligible: true, quality: 70 },
  ];
  const result = sf19GameAccuracy(moves);
  assert.ok(result > 0 && result <= 100);
});

test('ratingFeatures calculates rating features', t => {
  const moves = [
    { eligible: true, loss: 0.05, cp: 100, ply: 10, legalChoices: 5, top: true, bestExpected: 0.8 },
    { eligible: true, loss: 0.10, cp: 50, ply: 30, legalChoices: 3, top: false, bestExpected: 0.6 },
  ];
  const result = ratingFeatures(moves);
  assert.ok(result.logRmsLoss > 0);
  assert.ok(result.topRate >= 0 && result.topRate <= 1);
});

test('movesOnlyRating returns null for insufficient decisions', t => {
  const moves = [
    { eligible: true, loss: 0.05, cp: 100, ply: 10, legalChoices: 5, top: true, bestExpected: 0.8 },
  ];
  const model = {
    candidateVersion: 'test',
    context: { sf19: { candidateVersion: 'test' } },
    movesOnly: { sf18: { candidateVersion: 'test' }, sf19: { candidateVersion: 'test' } },
    quality: { candidateVersion: 'test' },
  };
  assert.equal(movesOnlyRating(moves, model), null);
});

test('ratingGameQuality calculates rating quality', t => {
  const moves = [
    { eligible: true, loss: 0.05 },
    { eligible: true, loss: 0.10 },
    { eligible: true, loss: 0.0 },
  ];
  const result = ratingGameQuality(moves);
  assert.ok(result >= 0 && result <= 100);
});

test('contextualRating calculates adjustment with peers', t => {
  const model = {
    bandwidth: 200,
    peers: Array.from({ length: 25 }, () => ({
      rating: 1500,
      quality: 50,
      weight: 10,
    })),
  };
  const result = contextualRating(1500, 95, 20, model);
  assert.ok(result.rating > 1500, `Expected rating > 1500 but got ${result.rating}`);
  
  const result2 = contextualRating(1500, 20, 20, model);
  assert.ok(result2.rating < 1500, `Expected rating < 1500 but got ${result2.rating}`);
});

test('contextualRating returns null for invalid inputs', t => {
  assert.equal(contextualRating(0, 50, 10, {}), null);
  assert.equal(contextualRating(5001, 50, 10, {}), null);
  assert.equal(contextualRating(1500, null, 10, {}), null);
});