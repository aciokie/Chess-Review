import { open, readFile, truncate, access } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Chess } from '../../lib/chess.js';
import { args, integer, hash, hashFile, json, jsonl, save, codeIdentity, snapshotCode } from './io.mjs';
import { Engine, engineConfig } from './engine.mjs';
import { SearchCache } from './sqlite-cache.mjs';

export function searchKey(configHash, history, played = null) {
  return hash(JSON.stringify([configHash, history, played]));
}
export async function readCache(file) {
  let bytes;
  try { bytes = await readFile(file); } catch (e) { if (e.code === 'ENOENT') return new Map(); throw e; }
  // Only a torn last append may be repaired; complete bad rows are fatal.
  const last = bytes.lastIndexOf(10);
  if (last < bytes.length - 1) { await truncate(file, last + 1); bytes = bytes.subarray(0, last + 1); }
  return new Map(bytes.toString('utf8').split('\n').filter(Boolean).map(line => { const row = JSON.parse(line); return [row.key, row]; }));
}
// A WASM engine instance hangs intermittently: it spins mid-search and never returns (seen on
// sf18-d19, FIXED-BUGS #37), while the SAME lookup completes in ~1 s on a fresh instance. The
// watchdog closes a hung instance, replaces the handle's engine, and re-searches on fresh state.
export const SEARCH_WATCHDOG_MS = 120000;
export async function searchWithWatchdog(handle, freshEngine, search, history, played, budget,
  { watchdogMs = SEARCH_WATCHDOG_MS, onWatchdog } = {}) {
  for (let attempt = 1; ; attempt++) {
    const engine = handle.current;
    let timedOut = false;
    const killer = setTimeout(() => {
      timedOut = true;
      try { engine.close(); } catch { /* already gone */ }
    }, watchdogMs);
    try {
      return await search(engine, history, played, budget);
    } catch (e) {
      if (!timedOut || attempt >= 3) throw e;
      if (onWatchdog) onWatchdog(attempt);
      handle.current = await freshEngine();
    } finally {
      clearTimeout(killer);
    }
  }
}
async function main() {
  const o = args({ dataset: 'calibration-runs/smoke/dataset', out: 'calibration-runs/smoke/n20k',
    nodes: '20000', depth: null, workers: '2', games: null, engine: 'engine/stockfish-nnue.js', 'development-only': false,
    sqlite: false, 'game-ids': null, deadline: null, 'max-new-games': null });
  const workers = integer(o.workers, 'workers', 1, 4);
  const budget = { kind: o.depth ? 'depth' : 'nodes', value: integer(o.depth || o.nodes, 'budget', 1, o.depth ? 40 : 100000000) };
  const config = await engineConfig(o.engine, budget), configHash = hash(JSON.stringify(config));
  const dataset = await json(path.join(o.dataset, 'manifest.json'));
  if (await hashFile(path.join(o.dataset, 'games.jsonl')) !== dataset.gamesSha256) throw Error('Dataset changed');
  let games = await jsonl(path.join(o.dataset, 'games.jsonl'));
  if (o['development-only']) games = games.filter(g => g.split !== 'test');
  if (o['game-ids']) { const ids = await json(o['game-ids']); const byId = new Map(games.map(g => [g.id, g]));
    if (new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) throw Error('Invalid selected game IDs');
    games = ids.map(id => byId.get(id)); }
  if (o.games) games = games.slice(0, integer(o.games, 'games'));
  const manifestFile = path.join(o.out, 'manifest.json');
  const code = await codeIdentity();
  const binding = { datasetSha256: dataset.gamesSha256, engineConfig: config, configHash,
    gameIds: games.map(g => g.id) };
  try {
    await access(manifestFile);
    const previous = await json(manifestFile);
    // Statistical code changes must not invalidate reusable engine searches.
    const { code: previousCode, ...previousBinding } = previous.binding;
    if (JSON.stringify(previousBinding) !== JSON.stringify(binding)) throw Error('Run binding changed; choose a new output directory');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    await save(manifestFile, { schemaVersion: 1, generatedAt: new Date().toISOString(), binding, code,
      nodeVersion: process.version, oldCalibrationUsedForTraining: false, externalReviewScoresUsed: false });
  }
  const executionDir = path.join(o.out, 'executions', hash(JSON.stringify(code)));
  await snapshotCode(executionDir, code);
  await save(path.join(executionDir, 'code.json'), { code, nodeVersion: process.version });
  const cacheFile = path.join(o.out, o.sqlite ? 'evaluations.sqlite' : 'evaluations.jsonl');
  const cache = o.sqlite ? new SearchCache(cacheFile, configHash) : await readCache(cacheFile), pending = new Map();
  const writer = o.sqlite ? null : await open(cacheFile, 'a');
  let writeChain = Promise.resolve();
  // Durability is batched, not per-search. Every row is appended immediately (a process kill loses
  // nothing - the OS page cache holds it), but the disk sync runs every SYNC_ROWS rows or SYNC_MS
  // milliseconds, whichever comes first, plus one final time on stop. The per-search fsync was the
  // bottleneck itself: serialized across all workers at ~110 ms each it capped throughput near 9
  // searches/s no matter the worker count. Batching keeps the resumable cache identical (same rows,
  // keys and search protocol) and only widens the power-loss window to the last batch, which a
  // resumed chunk re-searches.
  const SYNC_ROWS = 500, SYNC_MS = 5000;
  let rowsSinceSync = 0, lastSyncAt = Date.now();
  const flushSync = async () => { await writer.sync(); rowsSinceSync = 0; lastSyncAt = Date.now(); };
  let newSearches = 0, cacheHits = 0, done = 0, next = 0, totalNodes = 0, assigned = 0, newCompleted = 0;
  const started = performance.now(), cpuBefore = os.cpus().map(c => c.times);
  // Each worker owns a REPLACEABLE engine handle: a WASM engine instance hangs intermittently
  // (spinning mid-search, never returning - seen on sf18-d19's game 750, FIXED-BUGS #37), and the
  // same lookup completes in ~1 s on a fresh instance. The watchdog below kills + recreates the
  // instance instead of losing the whole chunk to the Engine's 45-minute wall.
  const engines = Array.from({ length: workers }, () => ({ current: new Engine(o.engine) }));
  const freshEngine = async () => { const e = new Engine(o.engine); await e.init(config); return e; };
  const SEARCH_WATCHDOG_MS = 120000;
  let stopping = false, killTimer;
  // A stop (deadline/SIGINT) kills the engines with work possibly in flight; under extreme
  // machine load a late engine-death rejection ("Engine exited null") can surface as an
  // UNHANDLED rejection after the run's own try/catch has moved on — seen once in a full
  // suite run, where it crashed this process with exit 1 instead of the graceful 0 the stop
  // contract promises (tests/calibration-overnight.test.mjs). While stopping, that noise IS
  // the shutdown: swallow it. A rejection in a normal run still crashes with its real error.
  const swallowStopNoise = err => { if (!stopping) throw err; };
  process.on('unhandledRejection', swallowStopNoise);
  const interrupted = () => { stopping = true; killTimer ||= setTimeout(() => engines.forEach(h => h.current.close()), 5000); };
  const deadlineMs = o.deadline ? Date.parse(o.deadline) : null;
  if (o.deadline && !Number.isFinite(deadlineMs)) throw Error('Invalid deadline');
  const deadlineTimer = deadlineMs == null ? null : setTimeout(interrupted, Math.max(0, deadlineMs - Date.now()));
  process.once('SIGINT', interrupted); process.once('SIGTERM', interrupted);
  async function get(handle, history, played) {
    const key = searchKey(configHash, history, played);
    if (cache.has(key)) { cacheHits++; return cache.get(key); }
    if (pending.has(key)) { cacheHits++; return pending.get(key); }
    const job = (async () => {
      const result = await searchWithWatchdog(handle, freshEngine,
        (engine, h, p, b) => engine.search(h, p, b), history, played, budget,
        { onWatchdog: attempt => console.log(`  watchdog: a worker search exceeded ${SEARCH_WATCHDOG_MS / 1000}s - recreating that engine (attempt ${attempt})`) });
      const row = { key, history: history.slice(), played: played || null, ...result };
      if (!o.sqlite) writeChain = writeChain.then(async () => {
        await writer.write(JSON.stringify(row) + '\n');
        if (++rowsSinceSync >= SYNC_ROWS || Date.now() - lastSyncAt >= SYNC_MS) await flushSync();
      });
      await writeChain; cache.set(key, row); newSearches++;
      totalNodes += Number(/\bnodes (\d+)/.exec(result.finalSearchInfo)?.[1]) || result.nodes;
      return row;
    })();
    pending.set(key, job);
    try { return await job; } finally { pending.delete(key); }
  }
  try {
    const identities = await Promise.all(engines.map(h => h.current.init(config)));
    await save(path.join(o.out, 'uci.json'), identities[0]);
    try {
      await Promise.all(engines.map(async handle => {
        while (!stopping && next < games.length) {
          const game = games[next++], chess = new Chess(), history = [];
          if (o.sqlite && cache.completed(game.id)) { done++; continue; }
          if (o['max-new-games'] && assigned >= integer(o['max-new-games'], 'max-new-games')) break;
          assigned++;
          let incomplete = false;
          for (const played of game.moves) {
            if (stopping) { incomplete = true; break; }
            const best = await get(handle, history, null);
            if (best.bestmove !== played) await get(handle, history, played);
            chess.move({ from: played.slice(0, 2), to: played.slice(2, 4), promotion: played[4] });
            history.push(played);
          }
          if (incomplete) break;
          if (o.sqlite) cache.complete(game.id);
          done++; newCompleted++;
          const elapsed = (performance.now() - started) / 1000;
          console.log(`${done}/${games.length} games; ${newSearches} new searches; ${cacheHits} cache hits; ${(newSearches / elapsed).toFixed(1)} searches/s; ETA ${Math.round(elapsed / newCompleted * (o["max-new-games"] ? Math.max(0, Number(o["max-new-games"]) - newCompleted) : games.length - done))}s`);
          await save(path.join(o.out, 'progress.json'), { updatedAt: new Date().toISOString(), pid: process.pid,
            done, total: games.length, newCompleted, newSearches, cacheHits, elapsedSeconds: elapsed, workers,
            freeMemoryBytes: os.freemem(), rss: process.memoryUsage().rss });
        }
      }));
    } catch (error) {
      // A deadline/SIGINT stop closes the engines with searches in flight; those rejections are not
      // run failures - every completed search is already durable in the cache - so a stop exits 0.
      if (!stopping) throw error;
      console.log('stopped early; the searches in flight were discarded (completed ones are cached)');
    }
    const elapsedSeconds = (performance.now() - started) / 1000, after = os.cpus().map(c => c.times);
    let idle = 0, total = 0;
    after.forEach((t, i) => Object.keys(t).forEach(k => { const d = t[k] - cpuBefore[i][k]; total += d; if (k === 'idle') idle += d; }));
    await save(path.join(o.out, `benchmark-${Date.now()}.json`), {
      games: done, newCompleted, workers, elapsedSeconds, newSearches, cacheHits, totalNodes,
      searchesPerSecond: newSearches / elapsedSeconds, gamesPerHour: newCompleted ? newCompleted * 3600 / elapsedSeconds : null,
      systemCpuBusyFraction: total ? 1 - idle / total : null, cpuMeasurement: 'whole-machine activity; includes other processes',
      logicalCpus: os.cpus().length, cpu: os.cpus()[0]?.model,
      projectedHours: newCompleted ? Object.fromEntries([2000, 10000, 20000].map(n => [n, n / newCompleted * elapsedSeconds / 3600])) : null,
      caveat: 'cache reuse and historical game lengths affect projections; not a worker-scaling benchmark' });
  } finally {
    engines.forEach(h => h.current.close()); await writeChain; if (writer) { await writer.sync(); await writer.close(); } if (o.sqlite) cache.close();
    clearTimeout(deadlineTimer); clearTimeout(killTimer);
    process.removeListener('SIGINT', interrupted); process.removeListener('SIGTERM', interrupted);
    process.removeListener('unhandledRejection', swallowStopNoise);
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
