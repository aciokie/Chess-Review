import test from 'node:test';
import assert from 'node:assert/strict';
import { app, loadGame, branch } from './helpers/app.mjs';
import { detectMotifs } from '../lib/tactical-motifs.js';
import { Chess } from '../lib/chess.js';

// classifyLine re-runs on every engine result and every live move, but a review never alters
// earlier positions — so the tactical-motif detections (the most expensive part of a flush,
// ~2 ms per ply with the real detectors) are cached against each ply's exact inputs. The vm
// harness does not inject the real detectMotifs, so these tests wrap it with a call counter.
function countingApp(t, pgn) {
  const a = app(t);
  loadGame(a, pgn);
  let calls = 0;
  a.context.detectMotifs = (...args) => { calls++; return detectMotifs(...args); };
  return { a, count: () => calls, reset: () => { calls = 0; } };
}

test('an unchanged game re-detects no motifs; a changed ply re-detects only itself', (t) => {
  const { a, count } = countingApp(t, '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');
  a.call('computeDerived');
  assert.equal(count(), a.state.total, 'the first pass detects every ply exactly once');
  assert.ok(a.state.motifs.every((m, i) => i === 0 || Array.isArray(m)), 'every ply carries a motif list');
  a.call('computeDerived');
  a.call('computeDerived');
  assert.equal(count(), a.state.total, 'later flushes of an unchanged game detect nothing');

  // Play a different move at ply 4 (Nc6 -> Nf6): only that ply's inputs changed.
  const legal = new Chess(a.state.positions[3].fen).moves({ verbose: true });
  const cur = a.state.positions[4];
  const alt = legal.find((m) => m.from !== cur.from || m.to !== cur.to);
  assert.ok(alt, 'the position has an alternative move');
  cur.from = alt.from; cur.to = alt.to;
  a.call('computeDerived');
  assert.equal(count(), a.state.total + 1, 'only the changed ply re-detects');
  assert.ok(Array.isArray(a.state.motifs[4]), 'the changed ply gets a fresh motif list');
});

test('a variation reuses the mainline motif detections for its shared prefix', (t) => {
  const { a, count, reset } = countingApp(t, '1. e4 e5 2. Nf3 Nc6');
  a.call('computeDerived');                       // warm the mainline cache (plies 1-4)
  reset();                                        // count only the variation pass from here
  branch(a, 2);                                   // branch from ply 2: plies 1-2 are shared, 3-4 belong to the variation
  a.call('classifyVariationMoves');
  // Without the seed this would be 4 detections (the whole variation state); the shared prefix
  // is the same positions, so only the two variation nodes are detected.
  assert.equal(count(), 2, 'the shared prefix is reused; only the variation nodes are detected');
});