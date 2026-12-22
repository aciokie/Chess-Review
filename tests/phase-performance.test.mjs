// The presentation-band table (ported verbatim from upstream's lib/phase-performance.js) that
// the accuracy dials, scorecards and phase rows share. Display-only: these bands never feed
// scoring, classification or the calibrated models.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PHASE_PERFORMANCE_BANDS, phasePerformance } from '../lib/phase-performance.js';

test('the band thresholds match the documented cutoffs', () => {
  assert.equal(phasePerformance(100).category, 'excellent');
  assert.equal(phasePerformance(90).category, 'excellent');
  assert.equal(phasePerformance(89.9).category, 'good');
  assert.equal(phasePerformance(80).category, 'good');
  assert.equal(phasePerformance(79.9).category, 'inacc');
  assert.equal(phasePerformance(65).category, 'inacc');
  assert.equal(phasePerformance(64.9).category, 'mistake');
  assert.equal(phasePerformance(50).category, 'mistake');
  assert.equal(phasePerformance(49.9).category, 'blunder');
  assert.equal(phasePerformance(0).category, 'blunder');
  assert.equal(PHASE_PERFORMANCE_BANDS.length, 5);
  assert.ok(PHASE_PERFORMANCE_BANDS.every(band => Number.isFinite(band.minimum)));
});

test('anything non-finite or out of range is "no data", never a band', () => {
  for (const value of [null, undefined, NaN, Infinity, -Infinity, -0.1, 100.1, '92', {}, []]) {
    assert.equal(phasePerformance(value), null, `${String(value)} must be null`);
  }
  // The fork's old inline bander had no range guard: a corrupt -5 rendered as "Blunder".
  assert.equal(phasePerformance(-5), null);
});