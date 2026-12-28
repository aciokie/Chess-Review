import test from 'node:test';
import assert from 'node:assert/strict';
import { app, loadGame, settle } from './helpers/app.mjs';

test('re-analysing the game ends mistake practice, which grades against the old results', async t => {
  const a = app(t);
  await loadGame(a, '[White "A"]\n[Black "B"]\n\n1. e4 e5 2. Nf3 Nc6 *\n');
  const S = a.state;
  a.call('buildUI');
  S.practice = { spots: [1], i: 0, solving: true, busy: false, demoT: [] };
  a.replace('createEngine', () => new Promise(() => {}));
  a.call('startAnalysis');   // what an engine settings change schedules
  await settle();
  assert.equal(S.practice, null, 'with no scores to judge by, any move would have counted as correct');
});
