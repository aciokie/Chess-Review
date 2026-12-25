// Preflight must pass on a healthy tree and must name what is wrong when something is not.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runPreflight} from './preflight.mjs';

test('a healthy tree passes preflight and reports what it checked', async () => {
  const result = await runPreflight({purpose: 'fit'});
  assert.equal(result.passed, true, JSON.stringify(result.problems));
  assert.ok(result.notes.evidence >= 3, 'the pinned evidence was counted');
  assert.ok(result.notes.engines >= 1, 'the engine checksums were counted');
  assert.ok(result.notes.calibrationVersion, 'the published model version was read');
});

test('an unreadable root fails loudly instead of passing', async () => {
  const result = await runPreflight({purpose: 'inspect', root: 'research/does-not-exist'});
  assert.equal(result.passed, false);
  assert.ok(result.problems.length >= 1);
});
