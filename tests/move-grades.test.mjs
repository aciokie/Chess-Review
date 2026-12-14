import test from 'node:test';
import assert from 'node:assert/strict';
import { moveGrade, gradeText, gradeLabel, MOVE_GRADE_CONFIG } from '../lib/move-grades.js';

test('moveGrade returns null for invalid inputs', t => {
  assert.equal(moveGrade('book', 0), null);
  assert.equal(moveGrade('invalid', 0), null);
  assert.equal(moveGrade('brilliant', NaN), null);
  assert.equal(moveGrade('brilliant', null), null);
});

test('moveGrade returns exact value for fixed categories', t => {
  // brilliant has min=max=10, so always 10
  assert.equal(moveGrade('brilliant', 0), 10);
  assert.equal(moveGrade('best', 0), 9);
  assert.equal(moveGrade('forced', 0), 9);
});

test('moveGrade clamps grade to configured range', t => {
  // brilliant has min=max=10
  assert.equal(moveGrade('brilliant', 999), 10);
  assert.equal(moveGrade('brilliant', -999), 10);
  
  // best has min=max=9
  assert.equal(moveGrade('best', 0), 9);
  assert.equal(moveGrade('best', 999), 9);
});

test('moveGrade calculates grade for excellent category', t => {
  // excellent: min=7, max=8.9, lossBand=['zero', 'good']
  // loss=0: t = clamp((0-0)/2, 0, 1) = 0, grade = 8.9 - 0*(8.9-7) = 8.9
  assert.equal(moveGrade('excellent', 0), 8.9);
  
  // loss=2: t = clamp((2-0)/2, 0, 1) = 1, grade = 8.9 - 1*(8.9-7) = 7
  assert.equal(moveGrade('excellent', 2), 7);
  
  // loss=1: t = clamp((1-0)/2, 0, 1) = 0.5, grade = 8.9 - 0.5 * 1.9 = 7.95
  // Math.round(7.95 * 10) / 10 = Math.round(79.5) / 10 = 80 / 10 = 8
  assert.equal(moveGrade('excellent', 1), 8);
});

test('moveGrade calculates grade for good category', t => {
  // good: min=5, max=6.9, lossBand=['good', 'inacc']
  // loss=2 (good boundary): t = clamp((2-2)/3, 0, 1) = 0, grade = 6.9
  assert.equal(moveGrade('good', 2), 6.9);
  
  // loss=5 (inacc boundary): t = clamp((5-2)/3, 0, 1) = 1, grade = 6.9 - 1*1.9 = 5
  assert.equal(moveGrade('good', 5), 5);
  
  // loss=3.5: t = clamp((3.5-2)/3, 0, 1) = 0.5, grade = 6.9 - 0.5 * 1.9 = 5.95
  // Math.round(5.95 * 10) / 10 = Math.round(59.5) / 10 = 60 / 10 = 6
  assert.equal(moveGrade('good', 3.5), 6);
});

test('moveGrade calculates grade for miss category', t => {
  // miss: max=4.9, opportunityDecay=20, zeroLoss=99
  // loss=0: grade = 4.9 * exp(0) = 4.9
  assert.equal(moveGrade('miss', 0), 4.9);
  
  // loss=20: grade = 4.9 * exp(-1) ≈ 1.8
  assert.equal(moveGrade('miss', 20), 1.8);
  
  // loss=99: grade = 0
  assert.equal(moveGrade('miss', 99), 0);
});

test('moveGrade calculates grade for blunder category', t => {
  // blunder: min=0, max=1.9, lossBand=['blunder', 'total']
  // loss=0: t = clamp((0-0)/100, 0, 1) = 0, grade = 1.9 - 0*1.9 = 1.9
  assert.equal(moveGrade('blunder', 0), 1.9);
  
  // loss=100: t = clamp((100-0)/100, 0, 1) = 1, grade = 1.9 - 1*1.9 = 0
  assert.equal(moveGrade('blunder', 100), 0);
  
  // loss=50: t = clamp((50-20)/80, 0, 1) = 0.375, grade = 1.9 - 0.375*1.9 = 1.1875
  // Math.round(1.1875 * 10) / 10 = Math.round(11.875) / 10 = 12 / 10 = 1.2
  assert.equal(moveGrade('blunder', 50), 1.2);
});

test('gradeText returns em dash for null/undefined', t => {
  assert.equal(gradeText(null), '—');
  assert.equal(gradeText(undefined), '—');
});

test('gradeText formats numbers correctly', t => {
  assert.equal(gradeText(8.9), '8.9');
  // Math.round(8.95 * 10) = Math.round(89.5) = 90, 90/10 = 9
  assert.equal(gradeText(8.95), '9');
});

test('gradeLabel returns name for book category', t => {
  assert.equal(gradeLabel('book', 0, 'Italian Game'), 'Italian Game');
});

test('gradeLabel returns formatted score for other categories', t => {
  assert.equal(gradeLabel('brilliant', 10, 'test'), 'test, score 10');
  assert.equal(gradeLabel('good', 5.5, 'test'), 'test, score 5.5');
});