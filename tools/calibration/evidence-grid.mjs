// Drives the per-depth rating-evidence grid: for every (engine, depth) cell, shallow-first,
// prepare -> run resumable chunks until the frozen cohort is fully covered -> build the cell's
// evidence file. One cell at a time (the machine is memory-bound: 4 workers, ~1.1 GB free), so this
// is safe to leave running for the whole grid.
//
//   node tools/calibration/evidence-grid.mjs --dry-run          # print the plan, change nothing
//   node tools/calibration/evidence-grid.mjs --limit 1          # just the first cell (a probe)
//   node tools/calibration/evidence-grid.mjs                    # the whole grid
//
// Resumable: a cell whose evidence file already exists is skipped, and a restarted grid picks up
// every half-covered cell's durable search cache where it left off. Evidence is written to each
// cell's gitignored run dir (calibration-runs/<cell>/evidence.json.gz); the publish step collects
// the finished files into tools/calibration/public/ and pins them. sf19lite-d22 is skipped - the
// already-published sf19-rating-evidence.json.gz IS that cell (same engine, depth and protocol).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { access } from 'node:fs/promises';
import { selectCell, prepare, status, run, build, RUN_DIR } from './sf19-run.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ENGINES = ['sf18', 'sf19lite', 'sf19full'];
const DEPTHS = Array.from({ length: 15 }, (_, i) => 8 + i);   // 8..22, the Engine-tab slider range
const CHUNK_MINUTES = 45;
// A cell whose last straggler is a pathological position (a bare K+P endgame at depth 19+ can
// search for hours while middlegame positions take ~0.1 s) LIVELOCKS under short chunks: every
// chunk kills the monster search at the deadline and the next chunk restarts it from zero, so the
// cell can never finish. --minutes N widens the chunk window (the deadline is still enforced,
// just later) so one uninterrupted window can carry a long search to completion.
// CPU-protection duty cycle: search continuously for WORK_HOURS, then idle REST_HOURS so the
// machine cools, and repeat. The idle is a plain sleep - between chunks the search workers have
// already exited, so the CPU sits near 0% for the whole rest. Both are tunable constants; the grid
// is resumable, so whenever it runs next it picks up exactly where it left off.
const WORK_HOURS = 24, REST_HOURS = 3;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let workPeriodStart = Date.now();
async function observeDutyCycle() {
  if (Date.now() - workPeriodStart < WORK_HOURS * 3600 * 1000) return;
  const resumeAt = new Date(Date.now() + REST_HOURS * 3600 * 1000);
  console.log(`[rest] ${WORK_HOURS}h of continuous work done - idling ${REST_HOURS}h so the CPU cools; resuming ~${resumeAt.toISOString()}`);
  await sleep(REST_HOURS * 3600 * 1000);
  workPeriodStart = Date.now();
  console.log('[rest] idle over - resuming the grid');
}

// Shallow first (a depth-8 cohort pass is minutes; depth 22 is a day), and within a depth the
// fastest engine first, so the cheap models and the first end-to-end proof land earliest.
const CELLS = [];
for (const depth of DEPTHS) for (const engine of ENGINES) CELLS.push({ engine, depth });

const reusePublished = (engine, depth) => engine === 'sf19lite' && depth === 22;
const cellLabel = (engine, depth) => `${engine}-d${depth}`;
const evidenceFile = () => path.join(RUN_DIR, 'evidence.json.gz');   // RUN_DIR is the live current cell
const exists = async (f) => { try { await access(f); return true; } catch { return false; } };

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf('--' + name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const chunkMinutes = Number(opt('minutes', CHUNK_MINUTES));
const limit = opt('limit', null);
const dryRun = args.includes('--dry-run');
const plan = limit ? CELLS.slice(0, Number(limit)) : CELLS;

if (dryRun) {
  console.log(`plan: ${plan.length} cells (shallow-first), ${chunkMinutes}-minute chunks`);
  for (const c of plan) console.log(`  ${cellLabel(c.engine, c.depth)}${reusePublished(c.engine, c.depth) ? '  [reuse published SF19-Lite d22 evidence]' : ''}`);
  process.exit(0);
}

let built = 0, skipped = 0, failed = 0;
const failures = [];
const startedAt = Date.now();
for (const cell of plan) {
  const label = cellLabel(cell.engine, cell.depth);
  if (reusePublished(cell.engine, cell.depth)) {
    console.log(`[skip] ${label}: the published SF19-Lite d22 evidence already is this cell`);
    skipped++; continue;
  }
  try {
    selectCell(cell.engine, cell.depth);
    if (await exists(evidenceFile())) {
      console.log(`[done] ${label}: evidence already built (${path.relative(ROOT, evidenceFile())})`);
      skipped++; continue;
    }
    const cellStart = Date.now();
    await prepare();
    let s = await status();
    let chunk = 0;
    while (!s.complete) {
      chunk++;
      console.log(`[run] ${label} chunk ${chunk}: ${s.sidesComplete}/${s.sides} sides, ${s.missing} lookups missing`);
      s = await run({ minutes: chunkMinutes });
      await observeDutyCycle();
    }
    await build();
    built++;
    const mins = ((Date.now() - cellStart) / 60000).toFixed(1);
    console.log(`[built] ${label}: ${s.rows} searches, ${s.sides} sides in ${mins} min`);
  } catch (error) {
    failed++;
    const message = String((error && error.message) || error).slice(0, 300);
    failures.push({ cell: label, error: message });
    console.error(`[FAIL] ${label}: ${message} - continuing with the next cell`);
  }
}
const hours = ((Date.now() - startedAt) / 3600000).toFixed(2);
console.log(`\n=== grid summary: ${built} built, ${skipped} skipped, ${failed} failed, ${hours} h ===`);
for (const f of failures) console.log(`  FAILED ${f.cell}: ${f.error}`);
if (failed) process.exitCode = 1;