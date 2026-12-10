import test from 'node:test';
import assert from 'node:assert/strict';
import { app, loadGame, settle } from './helpers/app.mjs';

// The display-only extras added after the port: the tactical-motif badges and the
// side-by-side engine comparison row. Both read per-position state and render into
// the classic engine panel; neither is ever scoring evidence.
function withApp(t) {
  const a = app(t);
  loadGame(a, '1. e4 e5');
  a.call('computeDerived'); a.call('buildUI'); a.call('renderAll');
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
  a.state.engineComparisonIdx = a.state.idx;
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
  a.state.engineComparisonIdx = a.state.idx;
  a.call('renderEngineCurrent');
  const cell = doc(a).querySelector('.engine-comp-cell');
  assert.equal(cell.textContent, '⚠');
  assert.match(cell.getAttribute('title'), /host missing/);
});

test('comparison results from another position are never shown on this one', (t) => {
  const a = withApp(t);
  a.state.engineComparison = [
    { build: 'nnue', name: 'Stockfish 18 NNUE', score: { cp: 25 }, bestmove: 'e2e4', error: null },
  ];
  a.state.engineComparisonIdx = a.state.idx + 99;
  a.call('renderEngineCurrent');
  assert.equal(doc(a).querySelector('.engine-comparison'), null);
});

test('the Engine tab offers a Compare builds toggle that saves the choice', async (t) => {
  const a = withApp(t);
  // Without stored lines there is nothing to compare, so the toggle never starts a search.
  delete a.state.bests[a.state.idx];
  a.call('selectSettingsCategory', 'engine');
  const row = () => {
    const label = [...doc(a).querySelectorAll('#settings .set-lbl')]
      .find((l) => l.textContent === 'Compare builds');
    return label ? label.closest('.set-row') : null;
  };
  assert.ok(row(), 'the Compare builds row is in the Engine category');
  const button = () => [...row().querySelectorAll('.set-seg button')]
    .find((b) => b.textContent === 'Stockfish 19 Full');

  assert.equal(button().classList.contains('on'), false);
  button().click();
  await settle();
  assert.equal(a.state.settings.comparisonBuilds.join(','), 'sf19full');
  // The settings panel only re-renders itself when it is open; refresh it the way a
  // visible panel would and check the chosen build is marked.
  a.call('selectSettingsCategory', 'engine');
  assert.equal(button().classList.contains('on'), true, 'the chosen build is marked');

  button().click();
  await settle();
  assert.equal(a.state.settings.comparisonBuilds.join(','), '', 'clicking again turns it off');
});

test('a comparison in flight says so instead of leaving a gap', (t) => {
  const a = withApp(t);
  a.state.engineComparisonPending = true;
  a.call('renderEngineCurrent');
  const wait = doc(a).querySelector('.engine-comparison .engine-comp-wait');
  assert.ok(wait, 'the row explains that the comparison is running');
  assert.equal(wait.textContent, 'checking…');
});

test('a comparison result is painted once and never re-enters the render', async (t) => {
  const a = withApp(t);
  a.state.settings.comparisonBuilds = ['sf19full'];
  let runs = 0;
  // The comparison engines are replaced: this is about the render loop, not the search.
  a.context.compareEngines = async () => {
    runs += 1;
    return [{ build: 'sf19full', score: { cp: 41 }, bestmove: 'd2d4', depth: 22, error: null }];
  };
  // A render starts the (stubbed) comparison; its result paints the row. The old code
  // re-entered renderEngineCurrent from inside requestEngineComparison forever.
  a.call('renderEngineCurrent');
  await settle();
  assert.equal(runs, 1, 'one comparison search per position');
  const row = doc(a).querySelector('.engine-comparison');
  assert.ok(row, 'the comparison row is painted');
  assert.equal(row.querySelector('.engine-comp-cell').textContent, '+0.4 d2d4');

  // A later render must reuse the cached result without starting another search.
  a.call('renderEngineCurrent');
  await settle();
  assert.equal(runs, 1, 'the cached result is reused');
  assert.ok(doc(a).querySelector('.engine-comparison'), 'and still painted');
});
