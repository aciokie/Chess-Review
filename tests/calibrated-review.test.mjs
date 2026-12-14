import test from 'node:test';
import assert from 'node:assert/strict';

// Test that calibrated-review.js functions exist and work correctly
import { calibratedReview, scoringEvidenceComplete } from '../lib/calibrated-review.js';

test('calibratedReview exists and is a function', t => {
  assert.equal(typeof calibratedReview, 'function');
});

test('scoringEvidenceComplete exists and is a function', t => {
  assert.equal(typeof scoringEvidenceComplete, 'function');
});

test('calibratedReview returns an object with w and b properties', t => {
  const result = calibratedReview([], [], {}, {});
  assert.ok(result);
  assert.equal(typeof result, 'object');
  assert.ok('w' in result);
  assert.ok('b' in result);
  assert.equal(Array.isArray(result.w.moves), true);
  assert.equal(Array.isArray(result.b.moves), true);
});

test('calibratedReview handles empty positions', t => {
  const result = calibratedReview([], [], {}, {});
  assert.equal(result.w.moves.length, 0);
  assert.equal(result.b.moves.length, 0);
});

test('calibratedReview handles empty positions with players', t => {
  const result = calibratedReview([], [], {w: {name: 'Alice', rating: 1500}, b: {name: 'Bob', rating: 1400}}, 'context');
  assert.equal(result.w.moves.length, 0);
  assert.equal(result.b.moves.length, 0);
});