import test from 'node:test';
import assert from 'node:assert/strict';
import { app, loadGame } from './helpers/app.mjs';

// The display-only extras added after the port: the tactical-motif badges and the
// side-by-side engine comparison row. Both read per-position state and render into
// the classic engine panel; neither is ever scoring evidence.
function withApp(t) {
  const a = app(t);
  loadGame(a, '1. e4 e5');
  a.call('computeDerived'); a.call('buildUI'); a.call('renderAll');
  // Imports are stripped by the vm harness; the comparison row formats scores
  // through the module's scoreText, so provide it on the context.
  a.context.scoreText = (score) => {
    if (!score) return '—';
    const cp = score.cp != null ? (score.cp > 0 ? '+' + (score.cp / 100).toFixed(1) : (score.cp / 100).toFixed(1)) : '';
    const mate = score.mate != null ? (score.mate > 0 ? '#' + score.mate : '#-' + Math.abs(score.mate)) : '';
    return cp || mate || '—';
  };
  a.state.bests[a.state.idx] = {
    bestmove: 'e2e4', score: { cp: 20 },
    lines: [{ pv: 'e2e4 e7e5 g1f3', score: { cp: 30 }, multipv: 1 }],
  };
  return a;
}
const doc = (a) => a.dom.window.document;

test('tactical motifs for the current position render as badges', (t) => {
  const a = withApp(t);
  const i = a.state.idx;
  a.state.motifs[i] = [
    { type: 'fork', description: 'knight fork on c7' },
    { type: 'pin', description: 'rook pins knight' },
  ];
  a.call('renderEngineCurrent');

  const box = doc(a).querySelector('.engine-motifs');
  assert.ok(box, 'the Tactics section is mounted');
  const badges = [...box.querySelectorAll('.engine-motif')];
  assert.deepEqual(badges.map((b) => b.getAttribute('data-type')), ['fork', 'pin']);
  assert.deepEqual(badges.map((b) => b.textContent), ['Fork', 'Pin']);
  assert.equal(badges[0].getAttribute('title'), 'knight fork on c7');
});

test('a position with no motifs shows no Tactics section', (t) => {
  const a = withApp(t);
  a.state.motifs[a.state.idx] = [];
  a.call('renderEngineCurrent');
  assert.equal(doc(a).querySelector('.engine-motifs'), null);
});

test('the comparison row renders one cell per engine', (t) => {
  const a = withApp(t);
  a.state.engineComparison = [
    { build: 'nnue', name: 'Stockfish 18 NNUE', score: { cp: 25 }, bestmove: 'e2e4', error: null },
    { build: 'sf19full', name: 'Stockfish 19 Full', score: { cp: 41 }, bestmove: 'd2d4', error: null },
  ];
  a.call('renderEngineCurrent');

  const row = doc(a).querySelector('.engine-comparison');
  assert.ok(row, 'the Compare row is mounted');
  const cells = [...row.querySelectorAll('.engine-comp-cell')];
  assert.equal(cells.length, 2);
  assert.equal(cells[0].textContent, '+0.3 e2e4');
  assert.equal(cells[1].textContent, '+0.4 d2d4');
  assert.match(cells[1].getAttribute('title'), /Stockfish 19 Full/);
});

test('an engine that failed compares as a warning, not a score', (t) => {
  const a = withApp(t);
  a.state.engineComparison = [
    { build: 'native19', name: 'Stockfish 19 (Native)', score: null, bestmove: null, error: 'host missing' },
  ];
  a.call('renderEngineCurrent');
  const cell = doc(a).querySelector('.engine-comp-cell');
  assert.equal(cell.textContent, '⚠');
  assert.match(cell.getAttribute('title'), /host missing/);
});
