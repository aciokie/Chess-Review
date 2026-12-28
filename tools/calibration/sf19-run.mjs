// Resumable driver for regenerating the rating evidence of one (engine, depth) calibration cell.
//
// Each per-depth model's evidence comes from ~79k engine searches of the frozen cohort with the
// pinned engine (tools/calibration-experiments/analyze-games.mjs, cold single-thread Hash 32
// searches). That is hours of CPU, so this driver makes the work chunked and restart-safe. The cell
// is chosen with --engine sf18|sf19lite|sf19full and --depth N; with neither, it stays the
// documented SF19-Lite depth-22 recipe (calibration-runs/sf19-d22) that research/study.mjs drives:
//
//   node tools/calibration/sf19-run.mjs prepare      # dataset + cohort ids from the bundled data
//   node tools/calibration/sf19-run.mjs status      # coverage, rate and remaining time
//   node tools/calibration/sf19-run.mjs run --minutes 40   # one bounded chunk (repeatable)
//   node tools/calibration/sf19-run.mjs build       # evidence file (requires full coverage)
//   node tools/calibration/sf19-run.mjs run --engine sf18 --depth 16 --minutes 40   # any cell
//
// Every search is appended to the cache immediately and disk-synced in batches (every ~500 rows or
// ~5 s, plus once on stop), so a process kill loses nothing (the OS page cache holds the rows) and a
// power loss re-searches at most the last batch on resume. `run` bounds its child with --deadline
// and, as a backstop, a hard
// kill past the deadline - it never returns while the child could keep running. The JSONL cache is
// re-walked from the start on every chunk (cheap RAM lookups) which is also why chunks are bounded
// by time rather than --max-new-games: that option counts re-walked games with a JSONL cache.
import { spawn } from 'node:child_process';
import { gunzipSync, gzipSync } from 'node:zlib';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash, save } from './io.mjs';
import { gamePlies, indexCache, buildSf19Evidence, verifySf19Evidence, SF19_COHORT_SCHEMA } from './sf19-evidence.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const COHORT_FILE = path.join(ROOT, 'tools', 'calibration', 'sf19-cohort.json');
const DATASET_GZ = path.join(ROOT, 'tools', 'calibration', 'public', 'dataset.json.gz');
export const WORKERS = 4;
// Bundled engine path per short name. The runner is parameterised by an (engine, depth) CELL so the
// same resumable driver collects every per-depth model's evidence; with no --engine/--depth it stays
// the documented SF19-Lite depth-22 recipe that research/study.mjs drives.
const ENGINE_PATHS = {
  sf18: 'engine/stockfish-nnue.js',
  sf19lite: 'engine/stockfish-19-lite-single.js',
  sf19full: 'engine/stockfish-19-single.js',
};
// Cell state, set by selectCell(). The SF19-Lite depth-22 cell keeps its historical directory name
// (calibration-runs/sf19-d22) so the documented recipe and any existing cache stay put; every other
// cell uses <engine>-d<depth>.
const CELL = { short: 'sf19lite', depth: 22, name: 'sf19-d22', engine: ENGINE_PATHS.sf19lite };
export let RUN_DIR = path.join(ROOT, 'calibration-runs', CELL.name);
let DATASET_DIR = path.join(RUN_DIR, 'dataset');
let CACHE_DIR = path.join(RUN_DIR, 'cache');
let IDS_FILE = path.join(RUN_DIR, 'cohort-ids.json');
let STATUS_FILE = path.join(RUN_DIR, 'status.json');
export let ENGINE = CELL.engine;
export let DEPTH = CELL.depth;
/** Point every path/engine/depth at one (engine, depth) cell. Defaults to the SF19-Lite d22 recipe. */
export function selectCell(short = 'sf19lite', depth = 22) {
  const engine = ENGINE_PATHS[short];
  if (!engine) throw Error(`Unknown engine '${short}'; expected sf18, sf19lite or sf19full`);
  if (!Number.isInteger(depth) || depth < 1 || depth > 40) throw Error(`Depth must be an integer 1-40, got ${depth}`);
  CELL.short = short; CELL.depth = depth; CELL.engine = engine;
  CELL.name = short === 'sf19lite' && depth === 22 ? 'sf19-d22' : `${short}-d${depth}`;
  RUN_DIR = path.join(ROOT, 'calibration-runs', CELL.name);
  DATASET_DIR = path.join(RUN_DIR, 'dataset');
  CACHE_DIR = path.join(RUN_DIR, 'cache');
  IDS_FILE = path.join(RUN_DIR, 'cohort-ids.json');
  STATUS_FILE = path.join(RUN_DIR, 'status.json');
  ENGINE = engine; DEPTH = depth;
  return { ...CELL };
}
// Reference search totals, calibrated on the SF19-Lite depth-22 cell: the distinct-best subtotal is
// a cohort property (every engine searches the same positions, so 48,535 holds for any cell); the
// restricted subtotal moves with each engine's top rate, so for other cells it is only an
// approximation. The authoritative completeness gate is `missing === 0` in status(), never these.
export const REFERENCE_BEST_SEARCHES = 48535;
export const REFERENCE_RESTRICTED_SEARCHES = 30407;
export const REFERENCE_SEARCHES = REFERENCE_BEST_SEARCHES + REFERENCE_RESTRICTED_SEARCHES;

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
const readJsonGz = async (file) => JSON.parse(gunzipSync(await readFile(file)));

export async function prepare() {
  const games = await readJsonGz(DATASET_GZ);
  const lines = games.map((game) => JSON.stringify(game)).join('\n') + '\n';
  const cohort = await readJson(COHORT_FILE);
  if (cohort.schema !== SF19_COHORT_SCHEMA) throw Error('Cohort contract missing');
  const ids = [...new Set(cohort.sides.map((side) => side.gameId))];
  const manifest = { schemaVersion: 2, generatedAt: new Date().toISOString(),
    sources: [{ url: 'tools/calibration/public/dataset.json.gz (bundled public calibration dataset)' }],
    license: 'CC0-1.0', licenseDocumentation: 'https://database.lichess.org/',
    gamesSha256: hash(lines), games: games.length, seed: 'public-dataset-v1', category: 'blitz',
    selection: `analyze-games --game-ids selects the ${ids.length} cohort games of tools/calibration/sf19-cohort.json` };
  // Refuse to overwrite a frozen dataset whose bytes differ (the run binding would change).
  try {
    const previous = await readJson(path.join(DATASET_DIR, 'manifest.json'));
    const current = await readFile(path.join(DATASET_DIR, 'games.jsonl'), 'utf8');
    if (previous.gamesSha256 !== hash(current) || hash(current) !== manifest.gamesSha256) throw Error('A different dataset is already prepared; delete ' + DATASET_DIR + ' to rebuild it');
    console.log('dataset already prepared:', previous.games, 'games');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await mkdir(DATASET_DIR, { recursive: true });
    await writeFile(path.join(DATASET_DIR, 'games.jsonl'), lines);
    await save(path.join(DATASET_DIR, 'manifest.json'), manifest);
    console.log('dataset prepared:', games.length, 'games ->', path.relative(ROOT, DATASET_DIR));
  }
  try {
    const previous = await readJson(IDS_FILE);
    if (JSON.stringify(previous) !== JSON.stringify(ids)) throw Error('A different cohort ids file exists; delete ' + IDS_FILE + ' to rebuild it');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await save(IDS_FILE, ids);
    console.log('cohort ids prepared:', ids.length, 'games ->', path.relative(ROOT, IDS_FILE));
  }
}

async function loadRun() {
  const cohort = await readJson(COHORT_FILE);
  let gamesJson = null;
  try { gamesJson = await readFile(path.join(DATASET_DIR, 'games.jsonl'), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') throw Error('run directory not prepared yet: node tools/calibration/sf19-run.mjs prepare'); throw error; }
  const games = gamesJson.trim().split('\n').map(JSON.parse);
  const byId = new Map(games.map((game) => [game.id, game]));
  let cache = null, rows = 0;
  try {
    const raw = await readFile(path.join(CACHE_DIR, 'evaluations.jsonl'), 'utf8');
    const parsed = raw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
    cache = indexCache(parsed);
    rows = parsed.length;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    cache = indexCache([]);
  }
  return { cohort, games, byId, cache, rows };
}

/** How much of the cohort's search work is present in the cache. */
export async function status() {
  const { cohort, byId, cache, rows } = await loadRun();
  let plies = 0, best = 0, restricted = 0, missing = 0, sidesComplete = 0;
  const distinctBest = new Set(), distinctRestricted = new Set();
  for (const side of cohort.sides) {
    const game = byId.get(side.gameId);
    if (!game) throw Error('Cohort game missing from the prepared dataset: ' + side.gameId);
    let complete = true;
    for (const ply of gamePlies(game.moves)) {
      if (ply.color !== side.color) continue;
      plies++;
      const bestRow = cache.get(ply.history);
      if (bestRow) { best++; distinctBest.add(JSON.stringify([ply.history, null])); }
      else { complete = false; missing++; continue; }
      if (bestRow.bestmove !== ply.played) {
        if (cache.get(ply.history, ply.played)) { restricted++; distinctRestricted.add(JSON.stringify([ply.history, ply.played])); }
        else { complete = false; missing++; }
      }
    }
    if (complete) sidesComplete++;
  }
  const searches = best + restricted;
  const report = { rows, plies, best, restricted, searches, missing, sidesComplete, sides: cohort.sides.length,
    distinctBest: distinctBest.size, distinctRestricted: distinctRestricted.size,
    distinctTotal: distinctBest.size + distinctRestricted.size,
    referenceBest: REFERENCE_BEST_SEARCHES, referenceRestricted: REFERENCE_RESTRICTED_SEARCHES, referenceSearches: REFERENCE_SEARCHES,
    complete: missing === 0 };
  try {
    const progress = await readJson(path.join(CACHE_DIR, 'progress.json'));
    report.lastChunk = { pid: progress.pid, done: progress.done, total: progress.total, newSearches: progress.newSearches,
      elapsedSeconds: Math.round(progress.elapsedSeconds), updatedAt: progress.updatedAt,
      alive: isAlive(progress.pid) };
  } catch { /* no chunk has run yet */ }
  try { report.past = await readJson(STATUS_FILE); } catch { /* first status */ }
  return report;
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

function printStatus(report) {
  console.log(`cohort: ${report.sidesComplete}/${report.sides} sides complete | searches performed: ${report.rows}`);
  console.log(`distinct coverage: best ${report.distinctBest}/${report.referenceBest}, ` +
    `restricted ${report.distinctRestricted}/~${report.referenceRestricted} (20k reference; the depth-22 top rate moves it slightly)`);
  console.log(`lookups still missing: ${report.missing} of ${report.plies} plies' worth`);
  if (report.lastChunk) {
    console.log(`last chunk: pid ${report.lastChunk.pid}${report.lastChunk.alive ? ' (still running)' : ''}, ` +
      `${report.lastChunk.newSearches} new searches, ${report.lastChunk.elapsedSeconds}s, updated ${report.lastChunk.updatedAt}`);
  }
  if (report.past?.sessions) {
    const past = report.past;
    const performed = Math.max(0, report.rows - (past.rowsAtFirstChunk || 0));
    console.log(`sessions so far: ${past.sessions}, searches performed since the first chunk: ${performed}`);
    // The cumulative rate is the honest one: a short chunk also pays the cache re-walk.
    const rate = past.elapsedSecondsTotal > 0 ? performed / past.elapsedSecondsTotal : null;
    if (rate) {
      const remaining = Math.max(0, REFERENCE_SEARCHES - report.rows);
      const hours = remaining / rate / 3600;
      console.log(`measured rate: ${rate.toFixed(2)} searches/s (cumulative) -> estimated remaining: ${hours.toFixed(1)} h ` +
        `(${remaining} distinct-reference searches left; actual tails may differ)`);
    }
  }
  if (report.complete) console.log('COVERAGE COMPLETE - run `build` to write the evidence file');
}

const LOCK_FILE = () => path.join(CACHE_DIR, '.chunk.lock');

/** One bounded chunk: run analyze-games with the pinned engine until the deadline, then hard-stop it. */
export async function run({ minutes = 40, workers = WORKERS } = {}) {
  const report = await status();
  if (report.lastChunk?.alive) throw Error(`a chunk is already running (pid ${report.lastChunk.pid}); wait for it or kill it first`);
  // A lock of the driver's own: two chunks writing one cache would duplicate work and race the
  // fsync per search, and progress.json only appears after a first completed game.
  try {
    const lock = await readJson(LOCK_FILE());
    if (isAlive(lock.pid)) throw Error(`a chunk is already running (driver pid ${lock.pid}); wait for it or kill it first`);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (report.complete) { console.log('coverage already complete; nothing to do'); return report; }
  await mkdir(CACHE_DIR, { recursive: true });
  await save(LOCK_FILE(), { pid: process.pid, startedAt: new Date().toISOString(), minutes });
  const deadline = new Date(Date.now() + minutes * 60000);
  const args = [path.join(ROOT, 'tools', 'calibration-experiments', 'analyze-games.mjs'),
    '--dataset', DATASET_DIR, '--out', CACHE_DIR, '--engine', ENGINE,
    '--depth', String(DEPTH), '--workers', String(workers), '--game-ids', IDS_FILE,
    '--deadline', deadline.toISOString()];
  console.log(`chunk: ${minutes} min, ${workers} workers, depth ${DEPTH}, until ${deadline.toISOString()}`);
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
  const startedAt = Date.now();
  const softTimer = setTimeout(() => { console.log('chunk: deadline reached, asking the tool to stop'); child.kill('SIGINT'); },
    deadline - Date.now() + 30000);
  const hardTimer = setTimeout(() => { console.log('chunk: hard stop'); child.kill(); }, deadline - Date.now() + 120000);
  let code;
  try {
    code = await new Promise((resolve) => child.on('exit', (exitCode) => resolve(exitCode)));
  } finally {
    clearTimeout(softTimer); clearTimeout(hardTimer);
    try { await rm(LOCK_FILE(), { force: true }); } catch { /* a stale lock is only a hint */ }
  }
  const after = await status();
  const sessions = (after.past?.sessions || 0) + 1;
  const rowsDone = Math.max(0, after.rows - report.rows);
  const lastElapsedSeconds = Math.round((Date.now() - startedAt) / 1000);
  await save(STATUS_FILE, { schemaVersion: 2, updatedAt: new Date().toISOString(), sessions,
    // rowsAtFirstChunk is set once; every rate is (rows - that) over the accumulated chunk time.
    rowsAtFirstChunk: after.past?.rowsAtFirstChunk ?? report.rows,
    lastMinutes: minutes, lastExitCode: code, lastRowsDone: rowsDone, lastElapsedSeconds,
    elapsedSecondsTotal: (after.past?.elapsedSecondsTotal || 0) + lastElapsedSeconds });
  console.log(`chunk finished (exit ${code}) after ${Math.round((Date.now() - startedAt) / 1000)}s`);
  printStatus(after);
  return after;
}

/** Assemble the public evidence file from a fully covered cache. */
export async function build({ out = path.join(RUN_DIR, 'evidence.json.gz') } = {}) {
  const { cohort, games, cache } = await loadRun();
  const report = await status();
  if (!report.complete) throw Error(`search cache is not complete (${report.missing} lookups missing); run more chunks`);
  const runManifest = await readJson(path.join(CACHE_DIR, 'manifest.json'));
  const config = runManifest.binding?.engineConfig;
  if (!config) throw Error('run manifest has no engine configuration');
  const evidence = buildSf19Evidence({ games, cohort, cache, config });
  const summary = verifySf19Evidence(evidence, cohort, { games });
  const json = JSON.stringify(evidence);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, gzipSync(json));
  const bytes = await readFile(out);
  console.log(`evidence written: ${path.relative(ROOT, out)} (${bytes.length} bytes, sha256 ${createHash('sha256').update(bytes).digest('hex')})`);
  console.log(`verified: ${JSON.stringify(summary)}`);
  console.log(`plain sha256: ${hash(json)}`);
  return { summary, out };
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const option = (name, fallback) => { const index = rest.indexOf('--' + name); return index >= 0 && rest[index + 1] ? rest[index + 1] : fallback; };
  // Resolve the cell before any command runs; the default keeps the documented SF19-Lite d22 recipe.
  selectCell(option('engine', 'sf19lite'), Number(option('depth', 22)));
  if (command === 'prepare') await prepare();
  else if (command === 'status') printStatus(await status());
  else if (command === 'run') printStatus(await run({ minutes: Number(option('minutes', 40)), workers: Number(option('workers', WORKERS)) }));
  else if (command === 'build') await build({ out: option('out', path.join(RUN_DIR, 'evidence.json.gz')) });
  else {
    console.log('usage: node tools/calibration/sf19-run.mjs prepare|status|run|build [--engine sf18|sf19lite|sf19full] [--depth N] [--minutes N] [--workers N] [--out file]');
    process.exitCode = 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
