// Research data policy — this fork's adaptation of upstream's research/data-policy.mjs.
//
// Upstream governs a registry of approved EXTERNAL datasets (D001 …) with per-dataset manifests,
// origin formats and reconstruction proofs, because it acquires fresh game corpora. This fork's
// evidence is already frozen and published (tools/calibration/public/*, the SF19 cohort, the
// validation lock), so the policy here is simpler and sharper: the approved artifacts are PINNED by
// sha256 — the cohort, the dataset lock and the public manifest itself directly, and every file the
// public manifest lists against the manifest's own pins. A study may READ them, never rewrite them
// in place: re-fitting under a new protocol produces NEW files and a new manifest entry.
//
// Nothing in this module fetches, fits or searches anything. It only refuses to let a run start
// against drifted evidence.
import {readFile, realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fail = (message) => { throw Error('Research data prohibited: ' + message); };
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// What a run is allowed to do with the evidence. 'fit' and 'reproduce' are the two that matter:
// a fit writes NEW model files, a reproduce must not write anything at all.
export const PURPOSES = new Set(['inspect', 'collect', 'analyze', 'fit', 'validate', 'reproduce']);

// Pinned directly because no published manifest covers them: the frozen cohort the SF19 evidence
// is measured against, the validation-dataset lock, and the public manifest itself (which the next
// layer then trusts to pin every published file).
export const APPROVED_EVIDENCE = {
  'tools/calibration/sf19-cohort.json': '3bf9d9354c85f1ef3fa36458fae96129c50045b5a2068db9092291e865d30673',
  'tools/calibration-experiments/dataset-lock.json': 'c64d8fc8cdfea73cf7ef2236de9cb95dd154a2e637a2ee9843338604bce87484',
  'tools/calibration/public/manifest.json': '26c294dc6e4ac0fc4c8f35dcb5db88c02c142e8c43c95e9f093842858bfadc4f',
};

function safePath(relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\\') || relative.includes(':')
      || relative.startsWith('/') || relative.split('/').some((p) => !p || p === '.' || p === '..')) {
    fail('unsafe artifact path');
  }
  return relative;
}

async function localBytes(root, relative) {
  const name = safePath(relative), base = await realpath(root), resolved = await realpath(path.join(base, name));
  const within = path.relative(base, resolved);
  if (within.startsWith('..') || path.isAbsolute(within)) fail('artifact escapes repository: ' + name);
  return readFile(resolved);
}

async function pinnedBytes(root, relative, expected) {
  const bytes = await localBytes(root, relative);
  const actual = sha256(bytes);
  if (actual !== expected) fail(`pinned evidence drifted: ${relative} (expected ${expected}, found ${actual})`);
  return bytes;
}

/**
 * Verify every approved artifact and return a receipt. Throws when any pin has drifted or a file is
 * missing — that is the whole point: a study runs against exactly the evidence the models were
 * fitted from, or it does not run at all.
 */
export async function validateEvidence({purpose = 'inspect', root = repo} = {}) {
  if (!PURPOSES.has(purpose)) fail('unknown use purpose: ' + String(purpose));
  const evidence = {};
  for (const [relative, hash] of Object.entries(APPROVED_EVIDENCE)) {
    const bytes = await pinnedBytes(root, relative, hash);
    evidence[relative] = {sha256: hash, bytes: bytes.length};
  }
  // The public manifest is now trusted; verify every file it lists against its own pins.
  const manifest = JSON.parse((await pinnedBytes(root, 'tools/calibration/public/manifest.json', APPROVED_EVIDENCE['tools/calibration/public/manifest.json'])).toString('utf8'));
  if (manifest?.schema !== 'public-calibration-release-v1' || !manifest.files) fail('public manifest has no schema or files');
  for (const [name, pin] of Object.entries(manifest.files)) {
    const bytes = await pinnedBytes(root, `tools/calibration/public/${name}`, pin.sha256);
    if (pin.bytes != null && bytes.length !== pin.bytes) fail(`published file size drifted: ${name}`);
    evidence[`tools/calibration/public/${name}`] = {sha256: pin.sha256, bytes: bytes.length};
  }
  return {passed: true, policyVersion: 'fork-evidence-v1', purpose, evidence};
}
