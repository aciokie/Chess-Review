// Preflight — the checks a study must pass before any engine run, fit or replay. Fast and
// read-only: it never searches, never fits, never writes. Adapted from upstream's
// research/preflight.mjs (which validates its dataset registry); this fork's prerequisites are the
// frozen evidence pins, the published model manifest, the shipped engine checksums (the study's
// oracle) and the public calibration file.
//
// Usage: node research/preflight.mjs [--purpose inspect|analyze|fit|validate|reproduce]
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateEvidence, sha256} from './data-policy.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));

export async function runPreflight({purpose = 'inspect', root = repo} = {}) {
  const problems = [];
  const notes = {};

  // 1. The frozen evidence must be byte-identical to what the models were fitted from.
  try {
    const receipt = await validateEvidence({purpose, root});
    notes.evidence = Object.keys(receipt.evidence).length;
  } catch (error) {
    problems.push(String(error?.message || error));
  }

  // 2. The published models must exist and declare a version (reproduce-public.mjs checks it too;
  //    preflight fails earlier and cheaper).
  try {
    const calibration = JSON.parse(await readFile(path.join(root, 'data/calibration.json'), 'utf8'));
    if (!calibration || typeof calibration.version !== 'string' || !calibration.version) {
      problems.push('data/calibration.json declares no version');
    } else {
      notes.calibrationVersion = calibration.version;
    }
  } catch (error) {
    problems.push('data/calibration.json unreadable: ' + String(error?.message || error));
  }

  // 3. The bundled engines are the study's oracle: every pinned file must be present and match.
  try {
    const checksums = JSON.parse(await readFile(path.join(root, 'engine/checksums.json'), 'utf8'));
    if (!Array.isArray(checksums) || !checksums.length) problems.push('engine/checksums.json is empty');
    for (const entry of checksums) {
      const bytes = await readFile(path.join(root, 'engine', entry.file));
      if (sha256(bytes) !== entry.sha256) problems.push(`engine binary drifted: ${entry.file}`);
    }
    notes.engines = checksums.length;
  } catch (error) {
    problems.push('engine/checksums.json unreadable: ' + String(error?.message || error));
  }

  return {passed: problems.length === 0, purpose, notes, problems};
}

// CLI only when this file is the entry point — study.mjs imports runPreflight, and parsing
// study.mjs's argv here would throw on import.
import {pathToFileURL} from 'node:url';
const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const args = process.argv.slice(2);
  let purpose = 'inspect';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--purpose' && args[i + 1]) purpose = args[++i];
    else throw Error('Usage: node research/preflight.mjs [--purpose inspect|analyze|fit|validate|reproduce]');
  }
  const result = await runPreflight({purpose});
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.passed ? 0 : 1);
}
