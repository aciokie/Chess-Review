import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchWithWatchdog, SEARCH_WATCHDOG_MS } from '../tools/calibration-experiments/analyze-games.mjs';

// A fake engine whose search either hangs (until close() rejects it, like the real child exiting)
// or resolves immediately - reproducing the intermittent WASM-instance hang of FIXED-BUGS #37.
function fakeEngine(behavior) {
  return {
    behavior, searches: 0, closed: false, pendingReject: null,
    close() { this.closed = true; if (this.pendingReject) { const r = this.pendingReject; this.pendingReject = null; r(Error('Engine exited null')); } },
    async search() {
      this.searches++;
      if (this.behavior === 'hang-then-resolve' && this.searches === 1) {
        return new Promise((_, reject) => { this.pendingReject = reject; });
      }
      if (this.behavior === 'hang-forever') {
        return new Promise((_, reject) => { this.pendingReject = reject; });
      }
      return { bestmove: 'e2e4', score: { cp: 10 } };
    },
  };
}
const noop = () => {};

test('a hung engine search is closed, the instance recreated, and the lookup re-searched', async () => {
  const handle = { current: fakeEngine('hang-then-resolve') };
  const fires = [];
  const result = await searchWithWatchdog(handle, async () => fakeEngine('resolve'),
    (engine, h, p, b) => engine.search(h, p, b), ['e2e4'], null, { kind: 'depth', value: 19 },
    { watchdogMs: 50, onWatchdog: a => fires.push(a) });
  assert.equal(result.bestmove, 'e2e4');
  assert.deepEqual(fires, [1]);
  assert.ok(handle.current.behavior === 'resolve', 'the handle now holds the fresh engine');
  assert.ok(handle.current.searches === 1, 'the retry ran once on the fresh instance');
});

test('three consecutive hung instances give up and surface the failure', async () => {
  const handle = { current: fakeEngine('hang-forever') };
  const fires = [];
  await assert.rejects(
    searchWithWatchdog(handle, async () => fakeEngine('hang-forever'),
      (engine, h, p, b) => engine.search(h, p, b), ['e2e4'], null, { kind: 'depth', value: 19 },
      { watchdogMs: 50, onWatchdog: a => fires.push(a) }),
    /Engine exited null/);
  assert.equal(fires.length, 2, 'the watchdog fired on attempts 1 and 2, then gave up');
  assert.equal(handle.current.closed, true);
});

test('a healthy engine search completes without any watchdog fire', async () => {
  const handle = { current: fakeEngine('resolve') };
  const fires = [];
  const result = await searchWithWatchdog(handle, async () => { throw Error('must not recreate'); },
    (engine, h, p, b) => engine.search(h, p, b), ['e2e4'], null, { kind: 'depth', value: 19 },
    { watchdogMs: 50, onWatchdog: a => fires.push(a) });
  assert.equal(result.bestmove, 'e2e4');
  assert.deepEqual(fires, []);
  assert.equal(handle.current.searches, 1);
});

test('the shipped watchdog window is two minutes', () => {
  assert.equal(SEARCH_WATCHDOG_MS, 120000);
});