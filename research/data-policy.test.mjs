// The fork's research data policy: the pinned evidence must verify, an unknown purpose must be
// refused, and path escapes must be rejected before anything is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import {validateEvidence, sha256, APPROVED_EVIDENCE, PURPOSES} from './data-policy.mjs';

test('the frozen evidence verifies against its pins', async () => {
  const receipt = await validateEvidence({purpose: 'inspect'});
  assert.equal(receipt.passed, true);
  assert.equal(receipt.policyVersion, 'fork-evidence-v1');
  // The cohort, the dataset lock and the manifest are pinned directly; the manifest's own file list
  // is then verified against its pins.
  for (const relative of Object.keys(APPROVED_EVIDENCE)) assert.ok(receipt.evidence[relative], relative);
  assert.ok(receipt.evidence['tools/calibration/public/sf19-rating-evidence.json.gz'], 'the SF19 evidence is published and pinned');
  assert.ok(receipt.evidence['tools/calibration/sf19-cohort.json']);
});

test('every purpose the lab declares is accepted, and nothing else is', async () => {
  for (const purpose of PURPOSES) {
    const receipt = await validateEvidence({purpose});
    assert.equal(receipt.purpose, purpose);
  }
  await assert.rejects(() => validateEvidence({purpose: 'sell-it'}), /unknown use purpose/);
});

test('sha256 matches the pinned bytes of a known file', async () => {
  const {readFile} = await import('node:fs/promises');
  const bytes = await readFile(new URL('../tools/calibration/sf19-cohort.json', import.meta.url));
  assert.equal(sha256(bytes), APPROVED_EVIDENCE['tools/calibration/sf19-cohort.json']);
});
