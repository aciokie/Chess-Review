// One entry point for a protocol study, in this fork's documented order (see
// tools/calibration/README.md "Regenerating the SF19 rating evidence"):
//   preflight  → the frozen evidence, published manifest, engine checksums and calibration file
//                are exactly what the models were fitted from (research/preflight.mjs)
//   prepare    → lay out the run directory from the bundled dataset + cohort ids
//                (tools/calibration/sf19-run.mjs prepare)
//   evidence   → bounded, resumable engine chunks under the pinned SF19 Lite WASM at depth 22;
//                builds the evidence file (tools/calibration/sf19-run.mjs run --minutes N)
//   verify     → check the evidence file against the frozen cohort contract
//                (tools/calibration/sf19-evidence.mjs verify)
//   replay     → the offline gate: tools/calibration/reproduce-public.mjs must pass unchanged
//
// Usage: node research/study.mjs preflight|prepare|evidence|verify|replay|all [--minutes N] [--purpose P]
// `all` runs preflight, prepare, evidence (only with --minutes; it is the long step), verify and
// replay. Every step's exit code is reported; a failing step stops the chain.
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runPreflight} from './preflight.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));

function run(script, args = []) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(repo, script), ...args], {cwd: repo, stdio: 'inherit'});
    child.on('close', (code) => resolve(code ?? 1));
  });
}

const args = process.argv.slice(2);
const step = args[0] || 'preflight';
let minutes = null, purpose = 'fit';
for (let i = 1; i < args.length; i++) {
  if (args[i] === '--minutes' && args[i + 1]) minutes = Number(args[++i]);
  else if (args[i] === '--purpose' && args[i + 1]) purpose = args[++i];
  else throw Error('Usage: node research/study.mjs preflight|prepare|evidence|verify|replay|all [--minutes N] [--purpose P]');
}
const ORDER = {preflight: [], prepare: ['prepare'], evidence: ['prepare', 'evidence'], verify: ['prepare', 'evidence', 'verify'], replay: ['prepare', 'evidence', 'verify', 'replay'], all: ['prepare', 'evidence', 'verify', 'replay']};
if (!(step in ORDER)) throw Error('unknown step: ' + step);

const results = {};
const preflight = await runPreflight({purpose});
results.preflight = preflight.passed ? 'passed' : 'FAILED';
if (!preflight.passed) {
  console.error(JSON.stringify(preflight, null, 2));
  process.exit(1);
}
console.log(`preflight: passed (${preflight.notes.evidence} evidence files, ${preflight.notes.engines} engine files, calibration ${preflight.notes.calibrationVersion})`);
if (step === 'preflight') process.exit(0);

const chain = {
  prepare: () => run('tools/calibration/sf19-run.mjs', ['prepare']),
  evidence: () => {
    if (!minutes) throw Error('the evidence step needs --minutes N (it is the long engine run)');
    return run('tools/calibration/sf19-run.mjs', ['run', '--minutes', String(minutes)]);
  },
  verify: () => run('tools/calibration/sf19-evidence.mjs', ['verify']),
  replay: () => run('tools/calibration/reproduce-public.mjs'),
};
for (const name of ORDER[step]) {
  const code = await chain[name]();
  results[name] = code === 0 ? 'passed' : 'FAILED';
  console.log(`${name}: ${results[name]}`);
  if (code !== 0) process.exit(1);
}
console.log(JSON.stringify(results, null, 2));
