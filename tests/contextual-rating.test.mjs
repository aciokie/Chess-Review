import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateRecordedRating, RECORDED_RATING_MODEL_VERSION } from '../lib/contextual-rating.js';

test('estimateRecordedRating returns null for invalid rating', t => {
  assert.equal(estimateRecordedRating(0, 50, 10, {}), null);
  assert.equal(estimateRecordedRating(5001, 50, 10, {}), null);
  assert.equal(estimateRecordedRating(1500, -1, 10, {}), null);
  assert.equal(estimateRecordedRating(1500, 150, 10, {}), null);
});

test('estimateRecordedRating returns null for invalid decisions', t => {
  assert.equal(estimateRecordedRating(1500, 50, -1, {}), null);
  assert.equal(estimateRecordedRating(1500, 50, 'abc', {}), null);
});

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