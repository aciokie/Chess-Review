import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateRecordedRating, RECORDED_RATING_MODEL_VERSION } from '../lib/contextual-rating.js';
import { contextualRating } from '../lib/public-scoring.js';

test('estimateRecordedRating calculates adjustment with peers', t => {
  const result = estimateRecordedRating(1500, 50, 10, {});
  assert.ok(result.rating > 0);
  assert.equal(result.recordedRating, 1500);
  assert.ok(result.effectivePeers > 0);
  assert.equal(Number.isFinite(result.rating), true);
});

test('RECORDED_RATING_MODEL_VERSION is defined', t => {
  assert.equal(RECORDED_RATING_MODEL_VERSION, 'owner-context-compact-2026-10');
});

test('contextualRating rating bounds check with many peers', t => {
  // Need 25 peers with EQUAL rating AND equal weight for effectiveSides >= 20
  const model = {
    bandwidth: 200,
    peers: Array.from({ length: 25 }, () => ({
      rating: 1500,  // all same rating for equal weights
      quality: 50,
      weight: 10,
    })),
  };
  // Very high quality should increase rating
  const result = contextualRating(1500, 95, 20, model);
  assert.ok(result.rating > 1500, `Expected rating > 1500 but got ${result.rating}`);
  
  // Very low quality should decrease rating
  const result2 = contextualRating(1500, 20, 20, model);
  assert.ok(result2.rating < 1500, `Expected rating < 1500 but got ${result2.rating}`);
});