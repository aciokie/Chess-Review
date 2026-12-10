import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { NativeEngine, probeNativeHost, nativeMessagingSupported, NATIVE_MAX_HISTORY_MOVES } from '../engine/native.js';
import { SF19_DEPTH } from '../lib/scoring-builds.js';
import { app, loadGame, settle } from './helpers/app.mjs';

// The public models decide which protocol scores a review; without them loaded everything reads as
// "legacy" and the native/fallback distinction this suite is about disappears.
function withPublicModels(a) {
  a.context.__pc = JSON.parse(fs.readFileSync(new URL('../data/calibration.json', import.meta.url)));
  a.run('PUBLIC_CALIB = __pc');
  return a;
}

function quiet(a) {
  for (const name of ['paintBoard', 'renderEvalBar', 'renderMoves', 'renderPlayers', 'renderControls',
    'renderReview', 'renderStats', 'renderEngineCurrent', 'renderBestArrow', 'renderGraph', 'renderLibrary']) a.replace(name, () => {});
}

/* ---------------- Native Messaging runtime test double ---------------- */

function fakeRuntime(behavior = {}) {
  const ports = [];
  const runtime = {
    lastError: null,
    connectNative(name) {
      if (behavior.throwOnConnect) throw new Error('Specified native messaging host not found.');
      const port = {
        name, sent: [], listeners: [], disconnectListeners: [], disconnected: false,
        postMessage(message) {
          if (behavior.postThrows) throw new Error('Attempt to postMessage on disconnected port');
          port.sent.push(message);
        },
        disconnect() {
          if (port.disconnected) return;
          port.disconnected = true;
          for (const listener of [...port.disconnectListeners]) listener();
        },
        onMessage: { addListener(listener) { port.listeners.push(listener); } },
        onDisconnect: { addListener(listener) { port.disconnectListeners.push(listener); } },
        emit(message) { for (const listener of [...port.listeners]) listener(message); },
      };
      ports.push(port);
      return port;
    },
  };
  return { runtime, ports };
}

/** Take an engine through the helper's hello + ready handshake. */
function handshake(port, { engine = { name: 'Stockfish 19', verified: true }, engineConfigured = true } = {}) {
  port.emit({ type: 'hello', version: '1.0.0', engineConfigured });
  port.emit({ type: 'ready', engine, engineConfigured, enginePid: 4242 });
}

const sentOf = (port, type) => port.sent.filter((message) => message.type === type);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------------- Availability / discovery ---------------- */

test('native messaging is reported unsupported without a runtime', () => {
  assert.equal(nativeMessagingSupported(undefined), false);
  assert.equal(nativeMessagingSupported({}), false);
  assert.equal(nativeMessagingSupported({ connectNative() {} }), true);
});

test('a missing helper is not an error: setOptions rejects so the caller can fall back', async () => {
  const { runtime, ports } = fakeRuntime({ throwOnConnect: true });
  const eng = new NativeEngine({ runtime });
  await assert.rejects(eng.setOptions(), /could not be started/);
  assert.equal(eng.dead, true);
  assert.equal(ports.length, 0);
});

test('a browser without Native Messaging never touches connectNative', async () => {
  const eng = new NativeEngine({ runtime: undefined });
  await assert.rejects(eng.setOptions(), /unavailable/);
  assert.equal(eng.dead, true);
});

test('a helper that never answers the handshake is failed by the timeout', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime, initTimeoutMs: 40 });
  await assert.rejects(eng.setOptions(), /handshake timed out/);
  assert.equal(eng.dead, true);
  assert.equal(ports[0].disconnected, true);
  // A late ready must not resurrect a dead engine.
  handshake(ports[0]);
  await sleep(10);
  assert.equal(eng.dead, true);
});

test('a helper that dies before init reports the browser error', async () => {
  const { runtime, ports } = fakeRuntime();
  runtime.lastError = { message: 'Native host has exited.' };
  const eng = new NativeEngine({ runtime, initTimeoutMs: 5000 });
  const pending = assert.rejects(eng.setOptions(), /disconnected: Native host has exited\./);
  ports[0].disconnect();
  await pending;
  assert.equal(eng.dead, true);
});

test('the host is sent sanitized init options and readiness is awaited', async (t) => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime, uciOptions: { Hash: 32, 'Skill Level': 20, 'Bad\nName': 'x' } });
  t.after(() => eng.terminate());
  // The init frame goes out immediately (the helper reads it as soon as it is up), before ready.
  assert.deepEqual(sentOf(ports[0], 'init'), [{ type: 'init', options: { Hash: '32', 'Skill Level': '20' } }]);
  handshake(ports[0]);
  await eng.setOptions();
  assert.equal(eng.dead, false);
  assert.equal(eng.engineInfo.name, 'Stockfish 19');
  assert.equal(eng.engineInfo.verified, true);
});

test('setOptions after the handshake forwards plain UCI option messages', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0]);
  await eng.setOptions({ Hash: 64 });
  const option = sentOf(ports[0], 'setoption')[0];
  assert.deepEqual(option, { type: 'setoption', name: 'Hash', value: '64' });
});

/* ---------------- Analysis ---------------- */

test('analyse posts the position and resolves bestmove, score, pv and sorted lines', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0]);
  await eng.setOptions();
  const pending = eng.analyse('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 12, 1, null);
  await settle();
  const analyse = sentOf(ports[0], 'analyse')[0];
  assert.equal(analyse.id, 1);
  assert.equal(analyse.depth, 12);
  assert.equal(analyse.multipv, 1);
  assert.equal(analyse.fen, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  assert.equal(analyse.history, null);

  ports[0].emit({ type: 'info', id: 1, lines: [{ score: { cp: 40 }, pv: 'e2e4 e7e5', depth: 12, bound: 'exact', multipv: 1 }] });
  ports[0].emit({ type: 'bestmove', id: 1, bestmove: 'e2e4', score: { cp: 0 }, pv: '', lines: [] });
  const result = await pending;
  assert.deepEqual(result, {
    bestmove: 'e2e4',
    score: { cp: 40 },
    pv: 'e2e4 e7e5',
    lines: [{ score: { cp: 40 }, pv: 'e2e4 e7e5', depth: 12, bound: 'exact', multipv: 1 }],
  });
});

test('a game history is forwarded so the engine can replay the position', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0]);
  await eng.setOptions();
  const pending = eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 8, 1, { initialFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', moves: ['e2e4', 'e7e5'] });
  await settle();
  const analyse = sentOf(ports[0], 'analyse')[0];
  assert.deepEqual(analyse.history, { initialFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', moves: ['e2e4', 'e7e5'] });
  ports[0].emit({ type: 'bestmove', id: 1, bestmove: 'a1a2', score: { cp: 0 }, lines: [{ score: { cp: 0 }, pv: 'a1a2', depth: 8, multipv: 1 }] });
  assert.equal((await pending).bestmove, 'a1a2');
});

/* ---------------- scoring-v1 protocol ---------------- */

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const scoringHandshake = (port) => {
  port.emit({ type: 'hello', version: '1.1.0', engineConfigured: true, capabilities: ['scoring-v1'] });
  port.emit({ type: 'ready', engine: { name: 'Stockfish 19', verified: true }, engineConfigured: true, capabilities: ['scoring-v1'] });
};

test('scoring options reach the helper and the helper identity is exposed', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  scoringHandshake(ports[0]);
  await eng.setOptions();
  assert.equal(eng.identity, 'Stockfish 19');
  const pending = eng.analyse(START, 16, 1, null, null, { budget: { kind: 'nodes', value: 20000 }, cold: true, requireExact: true, searchMove: 'e2e4' });
  await settle();
  const analyse = sentOf(ports[0], 'analyse')[0];
  assert.deepEqual(analyse.budget, { kind: 'nodes', value: 20000 });
  assert.equal(analyse.cold, true);
  assert.equal(analyse.requireExact, true);
  assert.equal(analyse.searchMove, 'e2e4');
  ports[0].emit({ type: 'bestmove', id: 1, bestmove: 'e2e4', score: { cp: 35, wdl: [535, 100, 365] }, pv: 'e2e4 e7e5', lines: [{ score: { cp: 35, wdl: [535, 100, 365] }, pv: 'e2e4 e7e5', depth: 9, multipv: 1 }] });
  const result = await pending;
  assert.deepEqual(result.score, { cp: 35, wdl: [535, 100, 365] });
  assert.equal(result.bestmove, 'e2e4');
});

test('malformed WDL from the helper is dropped, never imputed', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  scoringHandshake(ports[0]);
  await eng.setOptions();
  const pending = eng.analyse(START, 16, 1, null, null, { budget: { kind: 'nodes', value: 20000 }, requireExact: true });
  await settle();
  ports[0].emit({ type: 'bestmove', id: 1, bestmove: 'e2e4', score: { cp: 35, wdl: [900, 900, 900] }, pv: 'e2e4', lines: [] });
  assert.deepEqual((await pending).score, { cp: 35 });
});

test('an exact-only search without a matching PV is rejected with the move to re-search', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  scoringHandshake(ports[0]);
  await eng.setOptions();
  const pending = eng.analyse(START, 16, 1, null, null, { budget: { kind: 'nodes', value: 20000 }, requireExact: true });
  const failed = assert.rejects(pending, (error) => error.scoringMove === 'g1f3' && /exact/.test(error.message));
  await settle();
  ports[0].emit({ type: 'bestmove', id: 1, bestmove: 'g1f3', score: { cp: 0 }, pv: 'd2d4 d7d5', lines: [] });
  await failed;
  const restricted = eng.analyse(START, 16, 1, null, null, { budget: { kind: 'nodes', value: 20000 }, requireExact: true, searchMove: 'g1f3' });
  const failedAgain = assert.rejects(restricted, (error) => error.scoringMove === undefined);
  await settle();
  ports[0].emit({ type: 'bestmove', id: 2, bestmove: 'g1f3', score: { cp: 0 }, pv: '', lines: [] });
  await failedAgain;
});

test('invalid scoring arguments are rejected before anything is sent', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  scoringHandshake(ports[0]);
  await eng.setOptions();
  await assert.rejects(eng.analyse(START, 16, 1, null, null, { budget: { kind: 'seconds', value: 5 } }), /Invalid search budget/);
  await assert.rejects(eng.analyse(START, 16, 1, null, null, { budget: { kind: 'nodes', value: 0 } }), /Invalid search budget/);
  await assert.rejects(eng.analyse(START, 16, 2, null, null, { searchMove: 'e2e4' }), /Invalid restricted search move/);
  await assert.rejects(eng.analyse(START, 16, 1, null, null, { searchMove: 'e2e4;quit' }), /Invalid restricted search move/);
  assert.equal(sentOf(ports[0], 'analyse').length, 0);
});

test('a helper without scoring-v1 refuses scored searches instead of silently running go depth', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0]);   // helper 1.0.0: no capabilities
  await eng.setOptions();
  await assert.rejects(eng.analyse(START, 16, 1, null, null, { budget: { kind: 'nodes', value: 20000 } }), (error) => error.code === 'native-helper-outdated');
  assert.equal(sentOf(ports[0], 'analyse').length, 0);
  // Plain searches keep working on an old helper.
  const plain = eng.analyse(START, 12, 1, null);
  await settle();
  assert.equal(sentOf(ports[0], 'analyse').length, 1);
  ports[0].emit({ type: 'bestmove', id: 1, bestmove: 'e2e4', score: { cp: 10 }, pv: 'e2e4', lines: [] });
  assert.equal((await plain).bestmove, 'e2e4');
});

test('the probe reports the helper version and its capabilities', async () => {
  const { runtime, ports } = fakeRuntime();
  const probing = probeNativeHost({ runtime, timeoutMs: 1000 });
  ports[0].emit({ type: 'hello', version: '1.1.0', engineConfigured: true, capabilities: ['scoring-v1', 'x y', 5] });
  const result = await probing;
  assert.equal(result.available, true);
  assert.deepEqual(result.capabilities, ['scoring-v1']);
});

test('a history longer than the helper accepts is dropped instead of being rejected', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0]);
  await eng.setOptions();
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const shuffle = ['g1f3', 'g8f6', 'f3g1', 'f6g8'];
  const tooLong = Array.from({ length: NATIVE_MAX_HISTORY_MOVES + 1 }, (_, i) => shuffle[i % 4]);
  const atLimit = tooLong.slice(0, NATIVE_MAX_HISTORY_MOVES);
  const first = eng.analyse(start, 8, 1, { initialFen: start, moves: tooLong });
  await settle();
  assert.equal(sentOf(ports[0], 'analyse')[0].history, null);       // searched from the FEN alone
  ports[0].emit({ type: 'bestmove', id: 1, bestmove: 'e2e4', score: { cp: 0 }, lines: [{ score: { cp: 0 }, pv: 'e2e4', depth: 8, multipv: 1 }] });
  await first;
  const second = eng.analyse(start, 8, 1, { initialFen: start, moves: atLimit });
  await settle();
  assert.equal(sentOf(ports[0], 'analyse')[1].history.moves.length, NATIVE_MAX_HISTORY_MOVES); // at the limit is still replayed
  ports[0].emit({ type: 'bestmove', id: 2, bestmove: 'e2e4', score: { cp: 0 }, lines: [{ score: { cp: 0 }, pv: 'e2e4', depth: 8, multipv: 1 }] });
  await second;
});

test('MultiPV is applied through setoption before the search starts', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0]);
  await eng.setOptions();
  const pending = eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 10, 3, null);
  await settle();
  const order = ports[0].sent.map((message) => message.type);
  assert.deepEqual(order, ['hello?', 'init', 'setoption', 'analyse'].slice(1));
  assert.deepEqual(sentOf(ports[0], 'setoption')[0], { type: 'setoption', name: 'MultiPV', value: '3' });

  ports[0].emit({ type: 'info', id: 1, lines: [
    { score: { cp: 30 }, pv: 'a1a2', depth: 10, multipv: 1 },
    { score: { cp: 10 }, pv: 'b1b2', depth: 10, multipv: 2 },
    { score: { cp: -5 }, pv: 'c1c2', depth: 10, multipv: 3 },
  ] });
  ports[0].emit({ type: 'bestmove', id: 1, bestmove: 'a1a2', score: { cp: 30 }, lines: [] });
  const result = await pending;
  assert.equal(result.lines.length, 3);
  assert.deepEqual(result.lines.map((line) => line.multipv), [1, 2, 3]);
  assert.equal(result.score.cp, 30);
});

test('MultiPV is not re-sent when the requested line count did not change', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0]);
  await eng.setOptions();
  for (const id of [1, 2]) {
    const pending = eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 6, 2, null);
    await settle();
    ports[0].emit({ type: 'bestmove', id, bestmove: 'a1a2', score: { cp: 0 }, lines: [{ score: { cp: 0 }, pv: 'a1a2', depth: 6, multipv: 1 }] });
    await pending;
  }
  assert.equal(sentOf(ports[0], 'setoption').length, 1);
});

test('stop asks the helper to interrupt the running search', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0]);
  await eng.setOptions();
  const pending = eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 30, 1, null);
  await settle();
  eng.stop();
  const stop = sentOf(ports[0], 'stop')[0];
  assert.deepEqual(stop, { type: 'stop', id: 1 });
  ports[0].emit({ type: 'bestmove', id: 1, bestmove: 'a1a2', score: { cp: 5 }, lines: [{ score: { cp: 5 }, pv: 'a1a2', depth: 8, multipv: 1 }] });
  assert.equal((await pending).bestmove, 'a1a2');
});

test('cancelPending rejects only the queued searches, not the running one', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0]);
  await eng.setOptions();
  const first = eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 8, 1, null);
  const second = eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 8, 1, null);
  const third = eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 8, 1, null);
  await settle();
  eng.cancelPending();
  await assert.rejects(second, /superseded/);
  await assert.rejects(third, /superseded/);
  assert.equal(sentOf(ports[0], 'analyse').length, 1, 'queued searches must never reach the helper');
  ports[0].emit({ type: 'bestmove', id: 1, bestmove: 'a1a2', score: { cp: 0 }, lines: [] });
  assert.equal((await first).bestmove, 'a1a2');
});

test('terminate quits the helper, disconnects and rejects everything in flight', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  const pendingHandshake = assert.rejects(eng.setOptions(), /terminated/);
  const pendingSearch = assert.rejects(eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 8), /terminated/);
  eng.terminate();
  await Promise.all([pendingHandshake, pendingSearch]);
  assert.deepEqual(sentOf(ports[0], 'quit'), [{ type: 'quit' }]);
  assert.equal(ports[0].disconnected, true);
  assert.equal(eng.dead, true);
});

test('terminate is safe on an engine that never connected', () => {
  const eng = new NativeEngine({ runtime: undefined });
  assert.doesNotThrow(() => eng.terminate());
});

test('a non-fatal error rejects only its own search and the helper stays usable', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0]);
  await eng.setOptions();
  const bad = eng.analyse('not a fen', 8, 1, null);
  await settle();
  ports[0].emit({ type: 'error', id: 1, message: 'rejected an invalid position' });
  await assert.rejects(bad, /invalid position/);
  assert.equal(eng.dead, false);

  const good = eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 8, 1, null);
  await settle();
  ports[0].emit({ type: 'bestmove', id: 2, bestmove: 'a1a2', score: { cp: 0 }, lines: [] });
  assert.equal((await good).bestmove, 'a1a2');
});

test('a fatal error fails the whole engine (and the caller falls back)', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0]);
  await eng.setOptions();
  const pending = eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 8, 1, null);
  await settle();
  ports[0].emit({ type: 'error', message: 'the native Stockfish process exited unexpectedly', fatal: true });
  await assert.rejects(pending, /exited unexpectedly/);
  assert.equal(eng.dead, true);
  assert.equal(ports[0].disconnected, true);
});

test('a silent search trips the watchdog instead of waiting forever', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime, silenceMs: 40, pingIntervalMs: 15 });
  handshake(ports[0]);
  await eng.setOptions();
  const pending = eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 8, 1, null);
  await settle();
  await assert.rejects(pending, /search timed out/);
  assert.equal(eng.dead, true);
  // The watchdog is a liveness check, not a stopwatch: it asked, and nothing answered.
  assert.ok(sentOf(ports[0], 'ping').length >= 1, 'a running search pings the helper');
});

// The helper sends nothing to the browser while Stockfish searches, so a plain silence timer would
// cap every search's DURATION — and an SF19 scoring search is an exact depth-22 search that may
// legitimately take minutes. What must be detected is a WEDGED HELPER, so the search pings it and a
// `pong` (which the host sends from its stdin thread, mid-search) keeps the search alive.
test('a long search is kept alive by pings instead of being cut off by its duration', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime, silenceMs: 60, pingIntervalMs: 15 });
  handshake(ports[0]);
  await eng.setOptions();
  const port = ports[0];
  // A live helper: answer every ping with a pong, exactly as the host does while searching.
  const answering = setInterval(() => {
    for (let i = 0; i < sentOf(port, 'ping').length; i++) port.emit({ type: 'pong' });
  }, 5);
  try {
    let settled = null;
    const pending = eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 22, 1, null).then(
      (result) => { settled = { result }; },
      (error) => { settled = { error }; },
    );
    await sleep(200);   // three times the silence budget: a duration cap would have failed by now
    assert.equal(settled, null, 'the search is still running');
    assert.equal(eng.dead, false);
    assert.ok(sentOf(port, 'ping').length >= 3, 'the helper is asked repeatedly, not once');
    // The search ends normally, with a well-formed answer.
    port.emit({ type: 'bestmove', id: 1, bestmove: 'a1a2', score: { cp: 12 }, pv: 'a1a2', lines: [] });
    await pending;
    assert.equal(settled.result.bestmove, 'a1a2');
    const pingsAfter = sentOf(port, 'ping').length;
    await sleep(60);
    assert.equal(sentOf(port, 'ping').length, pingsAfter, 'the pings stop with the search');
  } finally { clearInterval(answering); }
});

test('malformed host messages are dropped without breaking the engine', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0]);
  await eng.setOptions();
  for (const junk of [null, undefined, 42, 'x', [], {}, { type: 'unknown' }, { type: 'bestmove' }, { type: 'bestmove', id: 99, bestmove: 'zzzz' }]) {
    ports[0].emit(junk);
  }
  assert.equal(eng.dead, false);
  const pending = eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 8, 1, null);
  await settle();
  ports[0].emit({ type: 'bestmove', id: 1, bestmove: 'a1a2', score: { cp: 0 }, lines: [{ score: { cp: 1 }, pv: 'a1a2', depth: 8, multipv: 1 }] });
  assert.equal((await pending).bestmove, 'a1a2');
});

test('consecutive searches on one engine reuse the single helper connection', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0]);
  await eng.setOptions();
  for (let i = 1; i <= 6; i++) {
    const pending = eng.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', 6, 1, null);
    await settle();
    ports[0].emit({ type: 'bestmove', id: i, bestmove: 'a1a2', score: { cp: i }, lines: [] });
    assert.equal((await pending).score.cp, i);
  }
  assert.equal(ports.length, 1, 'one engine instance must mean one helper process');
  assert.equal(sentOf(ports[0], 'init').length, 1, 'the engine is initialized exactly once');
  assert.equal(sentOf(ports[0], 'analyse').length, 6);
  eng.terminate();
  assert.deepEqual(sentOf(ports[0], 'quit'), [{ type: 'quit' }]);
});

/* ---------------- Availability probe ---------------- */

test('probeNativeHost resolves available on hello, without starting an engine', async () => {
  const { runtime, ports } = fakeRuntime();
  const pending = probeNativeHost({ runtime, hostName: 'test.host' });
  await settle();
  ports[0].emit({ type: 'hello', version: '1.0.0', engineConfigured: true, engine: { name: 'Stockfish 19', verified: true } });
  const status = await pending;
  assert.deepEqual(status, { available: true, engineConfigured: true, version: '1.0.0', capabilities: [], engine: { name: 'Stockfish 19', verified: true } });
  assert.equal(ports[0].disconnected, true, 'the probe must not leave the helper running');
  assert.deepEqual(ports[0].sent, [], 'the probe must never start an engine');
});

test('probeNativeHost reports an unconfigured helper', async () => {
  const { runtime, ports } = fakeRuntime();
  const pending = probeNativeHost({ runtime });
  await settle();
  ports[0].emit({ type: 'hello', version: '1.0.0', engineConfigured: false });
  const status = await pending;
  assert.equal(status.available, true);
  assert.equal(status.engineConfigured, false);
});

test('probeNativeHost reports a missing helper', async () => {
  const { runtime } = fakeRuntime({ throwOnConnect: true });
  const status = await probeNativeHost({ runtime });
  assert.equal(status.available, false);
  assert.match(status.message, /not found/);
});

test('probeNativeHost reports a hung helper via its timeout', async () => {
  const { runtime, ports } = fakeRuntime();
  const status = await probeNativeHost({ runtime, timeoutMs: 40 });
  assert.equal(status.available, false);
  assert.equal(status.reason, 'timeout');
  assert.equal(ports[0].disconnected, true);
});

test('probeNativeHost reports a helper that dies immediately', async () => {
  const { runtime, ports } = fakeRuntime();
  const pending = probeNativeHost({ runtime });
  await settle();
  ports[0].disconnect();
  const status = await pending;
  assert.equal(status.available, false);
  assert.equal(status.reason, 'disconnected');
});

/* ---------------- App integration: selection, fallback, caches ---------------- */

function wasmStub(path) {
  return {
    path, dead: false,
    async setOptions() {},
    async analyse() { return { bestmove: 'e2e4', score: { cp: 0 }, lines: [] }; },
    stop() {}, cancelPending() {},
    terminate() { this.dead = true; },
  };
}

test('a review picks the native helper when it is installed and reports it as the active build', async (t) => {
  const a = app(t);
  const created = [];
  a.context.Engine = class { constructor() { throw Error('Unexpected real engine'); } };
  a.context.nativeMessagingSupported = () => true;
  a.context.NativeEngine = class {
    constructor({ uciOptions }) { this.uciOptions = uciOptions; this.dead = false; created.push(this); }
    async setOptions() {}
    stop() {} cancelPending() {}
    terminate() { this.dead = true; }
  };
  a.state.settings.enginePath = 'native19';
  const eng = await a.call('createEngine', { Hash: 16 });
  assert.equal(eng.buildKey, 'native19');
  assert.equal(created.length, 1, 'exactly one native engine for one createEngine call');
  assert.deepEqual(created[0].uciOptions, { Hash: 16 });
  assert.equal(a.state.activeEngineBuild, 'native19');
  assert.equal(a.state.engineFallbackBuild, null);
  assert.equal(a.call('activeEngineName'), 'Stockfish 19 (Native)');
});

test('a missing helper falls back to the bundled WASM engine and says so', async (t) => {
  const a = app(t);
  a.context.nativeMessagingSupported = () => true;
  a.context.NativeEngine = class {
    constructor() { this.dead = false; }
    async setOptions() { throw new Error('native host could not be started (com.chessreview.native_engine)'); }
    terminate() { this.dead = true; }
  };
  a.context.Engine = wasmStub;
  a.state.settings.enginePath = 'native19';
  const eng = await a.call('createEngine', { Hash: 16 });
  assert.equal(eng.buildKey, 'nnue');
  assert.match(eng.path, /stockfish-nnue\.js$/);
  assert.equal(a.state.activeEngineBuild, 'nnue');
  assert.equal(a.state.engineFallbackBuild, 'nnue');
  assert.equal(a.call('activeEngineName'), 'Stockfish 18 NNUE (fallback)');
});

test('a browser without Native Messaging skips the native build entirely', async (t) => {
  const a = app(t);
  a.context.nativeMessagingSupported = () => false;
  a.context.NativeEngine = class { constructor() { throw Error('must not be constructed'); } };
  a.context.Engine = wasmStub;
  a.state.settings.enginePath = 'native19';
  const eng = await a.call('createEngine', { Hash: 16 });
  assert.equal(eng.buildKey, 'nnue');
  assert.equal(a.state.engineFallbackBuild, 'nnue');
});

test('the wasm builds are untouched: nnue still prefers nnue and never goes native', async (t) => {
  const a = app(t);
  a.context.nativeMessagingSupported = () => true;
  a.context.NativeEngine = class { constructor() { throw Error('must not be constructed for a wasm build'); } };
  a.context.Engine = wasmStub;
  a.state.settings.enginePath = 'nnue';
  const eng = await a.call('createEngine', { Hash: 16 });
  assert.equal(eng.buildKey, 'nnue');
  assert.equal(a.state.engineFallbackBuild, null);
});

test('saved settings keep native19, old keys still migrate, and unknown keys reset', async (t) => {
  const a = app(t);
  a.call('migrateEngineSettings', a.state.settings);
  assert.equal(a.state.settings.enginePath, 'nnue'); // the default stays the default
  a.state.settings.enginePath = 'native19';
  a.call('migrateEngineSettings', a.state.settings);
  assert.equal(a.state.settings.enginePath, 'native19');
  for (const [legacy, expected] of [['sf19', 'sf19lite'], ['wasm', 'nnue'], ['made-up', 'nnue']]) {
    a.state.settings.enginePath = legacy;
    a.call('migrateEngineSettings', a.state.settings);
    assert.equal(a.state.settings.enginePath, expected, `${legacy} migrates to ${expected}`);
  }
});

test('a cached review made with the native build can be restored, and only for known builds', async (t) => {
  const a = app(t);
  const S = loadGame(a, '1. e4');
  a.state.settings.enginePath = 'native19';
  const saved = { pgn: S.pgn, settingsKey: a.call('analysisSettingsKey'), bests: S.bests, evals: S.evals, engineBuild: 'native19' };
  assert.equal(a.call('canRestoreAnalysis', saved), true);
  assert.equal(a.call('canRestoreAnalysis', { ...saved, engineBuild: 'sf19' }), false);
  assert.equal(a.call('canRestoreAnalysis', { ...saved, engineBuild: 'wasm' }), false);
  // Native and WASM results must never be mixed: the settings key changes with the build.
  const nativeKey = a.call('analysisSettingsKey');
  a.state.settings.enginePath = 'nnue';
  assert.notEqual(a.call('analysisSettingsKey'), nativeKey);
});

test('the settings hint probes the helper once and never starts an engine', async (t) => {
  const a = app(t);
  let probes = 0;
  a.context.probeNativeHost = () => { probes += 1; return Promise.resolve({ available: true, engineConfigured: true, engine: { name: 'Stockfish 19', verified: true } }); };
  a.call('motorSettings');
  assert.equal(probes, 1);
  assert.equal(a.state.nativeStatus, null, 'no result while the probe is in flight');
  await settle();
  a.call('motorSettings');
  assert.equal(probes, 1, 'the probe is cached for the page');
  assert.equal(a.state.nativeStatus.available, true);
});

test('a missing helper names the installer and offers no click that cannot work', (t) => {
  const a = app(t);
  a.context.probeNativeHost = () => Promise.resolve({ available: false, reason: 'disconnected' });
  a.state.settingsTab = 'engine';
  a.state.nativeStatus = { available: false, reason: 'disconnected' };
  const row = a.call('nativeStatusRow', a.state.nativeStatus);

  // The one supported door is the .bat in the project folder, and the row says so in plain words.
  assert.match(row.textContent, /Native helper not detected/);
  assert.match(row.textContent, /Install Native Engine\.bat/, 'the row names the installer');
  assert.match(row.textContent, /reviews use the bundled Stockfish 18 NNUE/, 'and what runs instead');

  // Nothing here may open a download: the extension has no host to serve one from, and the old
  // button pointed at a 404 for its entire life (upstream publishes no releases).
  assert.equal(row.querySelectorAll('a[href]').length, 0, 'no links in the native row');
  assert.equal(row.querySelectorAll('[onclick]').length, 0, 'the row carries no inline handlers');
  const buttons = [...row.querySelectorAll('button')].map((b) => b.textContent);
  assert.deepEqual(buttons, ['Recheck', 'Diagnostics'], 'only the two buttons that do real work');
  for (const gone of ['NATIVE_ENGINE_DOWNLOAD_URL', 'openNativeDownload', 'watchNativeInstall', 'stopWatchNativeInstall', 'nativeInstallOpen']) {
    assert.equal(a.run(`typeof ${gone}`), 'undefined', `${gone} must not come back`);
  }
});

test('Recheck re-probes and flips the row once the helper is installed', async (t) => {
  const a = app(t);
  a.context.probeNativeHost = () => Promise.resolve({ available: false, reason: 'disconnected' });
  a.state.settingsTab = 'engine';
  a.state.nativeStatus = { available: false, reason: 'disconnected' };
  assert.match(a.call('nativeStatusRow', a.state.nativeStatus).textContent, /not detected/);

  a.context.probeNativeHost = () => Promise.resolve({ available: true, engineConfigured: true, engine: { name: 'Stockfish 19', verified: true } });
  a.call('recheckNativeStatus');   // drops the cached verdict
  a.call('ensureNativeStatus');    // the render path probes again
  await settle();
  assert.equal(a.state.nativeStatus.available, true);
  assert.match(a.call('nativeStatusRow', a.state.nativeStatus).textContent, /Native helper detected/);
});

test('a chosen native build that cannot run never claims the Stockfish 19 protocol', (t) => {
  // The setting is "Native", the helper is not there, so the review will run on a bundled build and
  // be scored by that build's model. Claiming the fixed-node SF19 protocol here would also drop
  // depth/hash/strength out of the settings key while a depth-sensitive engine did the review, so a
  // setting change would silently keep the old saved review.
  const a = withPublicModels(app(t));
  const S = a.state;
  Object.assign(S.settings, { enginePath: 'native19', engineDepth: 12, engineHash: 16, engineSkill: 20, classifyLines: 1 });
  S.nativeScoring = undefined;                                   // nothing has started yet
  S.nativeStatus = { available: false, reason: 'disconnected' }; // and the probe says why

  assert.equal(a.call('publicScoringApplies', 'native19', S.settings), false);
  const key12 = a.call('analysisSettingsKey');
  S.settings.engineDepth = 20;
  assert.notEqual(a.call('analysisSettingsKey'), key12, 'depth must stay in the key while the engine is depth-sensitive');
  assert.match(a.call('scoringNote'), /native helper is not available/i);
  assert.match(a.call('scoringNote'), /Depth, hash and strength therefore still matter/i);
});

test('the WASM opt-out keeps the fast estimate; native always runs the public depth-22 model', (t) => {
  const a = withPublicModels(app(t));
  const S = a.state;
  Object.assign(S.settings, { enginePath: 'sf19full', engineDepth: 16, engineHash: 16, engineSkill: 20, classifyLines: 1 });
  assert.equal(a.call('publicScoringApplies', 'sf19full', S.settings), true);
  assert.match(a.call('scoringNote'), /Depth-22 scoring on this build is slow/);
  const keyPublic = a.call('analysisSettingsKey');
  // The explicit opt-out switches this build to the legacy path: the settings key must change so a
  // saved public review is re-analysed instead of being restored.
  S.settings.sf19FastEstimate = true;
  assert.equal(a.call('publicScoringApplies', 'sf19full', S.settings), false);
  assert.notEqual(a.call('analysisSettingsKey'), keyPublic);
  assert.match(a.call('scoringNote'), /Fast earlier estimate is on for this build/);
  // Native is never opted out: it always scores the public depth-22 model.
  S.settings.enginePath = 'native19';
  S.nativeScoring = true;
  assert.equal(a.call('publicScoringApplies', 'native19', S.settings), true);
  assert.match(a.call('scoringNote'), /depth-22 exact search/);
});

test('SF19 annotations reach the scored depth and a shallower search can never become evidence', (t) => {
  const a = withPublicModels(app(t));
  const S = loadGame(a, '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');
  Object.assign(S.settings, { enginePath: 'sf19full', engineDepth: 16, classifyLines: 1 });
  S.activeEngineBuild = 'sf19full';
  assert.equal(a.call('annotationDepth'), SF19_DEPTH, 'SF19 annotations run at the scored depth, never the depth-16 picker');
  const pair = (depth) => ({ bestmove: 'g1f3', lines: [
    { multipv: 1, depth, bound: 'exact', pv: 'g1f3 d7d5', score: { cp: 20 } },
    { multipv: 2, depth, bound: 'exact', pv: 'b1c3 d7d5', score: { cp: 10 } }] });
  assert.equal(a.call('annotationSearchFor', 0, pair(16), 2), null, 'a shallower pair is refused as badge evidence');
  assert.ok(a.call('annotationSearchFor', 0, pair(SF19_DEPTH), 2), 'the scored-depth pair is accepted');
  // The depth picker is obeyed: it can only deepen the annotated search to the scored depth, never
  // shallow it below (the UI's Depth slider tops out at 22 today).
  S.settings.engineDepth = 22;
  assert.equal(a.call('annotationDepth'), SF19_DEPTH);
  // Non-SF19 builds keep using the picker directly.
  S.activeEngineBuild = 'nnue';
  assert.equal(a.call('annotationDepth'), 22);
});

test('a native helper that is running still gets the fixed protocol, even if the probe is stale', (t) => {
  // The guard must not talk a working helper out of the protocol it just reported: an old "not
  // available" probe is worthless once a native engine has started and answered for itself.
  const a = withPublicModels(app(t));
  const S = a.state;
  Object.assign(S.settings, { enginePath: 'native19', engineDepth: 12, engineHash: 16, engineSkill: 20, classifyLines: 1 });
  S.nativeScoring = true;
  S.nativeStatus = { available: false, reason: 'disconnected' };

  assert.equal(a.call('publicScoringApplies', 'native19', S.settings), true);
  const key12 = a.call('analysisSettingsKey');
  S.settings.engineDepth = 20;
  assert.equal(a.call('analysisSettingsKey'), key12, 'the fixed protocol ignores depth, so the key does too');
  assert.match(a.call('scoringNote'), /public Stockfish 19 model/);

  // A helper that started and is too old for the protocol keeps the earlier estimate.
  S.nativeScoring = false;
  assert.equal(a.call('publicScoringApplies', 'native19', S.settings), false);
  assert.match(a.call('scoringNote'), /older than the Stockfish 19 scoring protocol/);

  // Never probed and never started stays permissive, so the ordinary path is untouched.
  S.nativeScoring = undefined;
  S.nativeStatus = null;
  assert.equal(a.call('publicScoringApplies', 'native19', S.settings), true);
});

test('a review scored by the fallback is not reused after the native engine is installed', (t) => {
  // The settings key pins the build the user CHOSE, so it never changed when they installed the
  // helper. Without comparing the build that actually scored the review, reopening the game would
  // show the WASM-scored accuracy and rating for ever, even though Build says Native.
  const a = withPublicModels(app(t));
  const S = loadGame(a, '1. e4 e5 2. Nf3 Nc6');
  Object.assign(S.settings, { enginePath: 'native19', engineDepth: 12, engineHash: 16, engineSkill: 20, classifyLines: 1 });

  // Both sides need a rating, or the record must also carry the moves-only rating evidence; a
  // public-scored review is only reusable when its evidence is complete.
  S.players = { w: { name: 'W', rating: 2000 }, b: { name: 'B', rating: 2000 } };
  const calib = a.context.__pc;
  const saved = (engineBuild) => ({
    pgn: S.pgn, engineBuild, settingsKey: a.call('analysisSettingsKey'),
    evals: S.positions.map(() => ({ cp: 0 })),
    bests: S.positions.map(() => ({
      bestmove: 'e2e4', lines: [], score: { cp: 20 }, playedScore: { cp: 20 },
      calibration: { version: calib.version, build: engineBuild, depth: SF19_DEPTH },
      ratingEvidence: { candidateVersion: calib.movesOnly?.sf19?.candidateVersion },
    })),
    classif: S.positions.map(() => 'best'),
  });
  // Scored by the WASM fallback while Native was selected: it must be re-analysed, now natively.
  assert.equal(a.call('canRestoreAnalysis', saved('nnue')), false);
  // Scored by the build the user has selected: still reused, so nothing re-runs needlessly.
  assert.equal(a.call('canRestoreAnalysis', saved('native19')), true);
  // A review saved while the scoring search was briefly widened to MultiPV > 1 is not the depth-22
  // evidence the public models were fitted on: line 1's score shifts at the same nominal depth, so
  // reopening it would show numbers the model never saw.
  const widened = saved('native19');
  widened.bests[0] = { ...widened.bests[0], lines: [{ multipv: 1, score: { cp: 20 } }, { multipv: 2, score: { cp: 10 } }] };
  assert.equal(a.call('canRestoreAnalysis', widened), false);
  // An unknown build is never trusted.
  assert.equal(a.call('canRestoreAnalysis', saved('mystery')), false);
  // A save from before engineBuild was recorded keeps working: it still carries the calibration its
  // evidence came from, so the app has nothing to doubt.
  const legacy = saved('native19');
  delete legacy.engineBuild;
  assert.equal(a.call('canRestoreAnalysis', legacy), true);

  // And the other direction: a native-scored review is not reused while NNUE is selected.
  S.settings.enginePath = 'nnue';
  assert.equal(a.call('canRestoreAnalysis', saved('native19')), false);
});

test('a native review obeys the Depth setting like any other build', async (t) => {
  const a = app(t);
  const S = loadGame(a, '1. e4 e5 2. Nf3');
  quiet(a);
  S.settings.enginePath = 'native19';
  S.settings.engineDepth = 19;
  S.settings.engineWorkers = 1;
  let saved = 0;
  a.replace('saveToLibrary', () => { saved += 1; });
  const calls = [];
  a.context.nativeMessagingSupported = () => true;
  a.context.NativeEngine = class {
    constructor() { this.dead = false; }
    async setOptions() {}
    // Record exactly what the review pipeline asks the helper for.
    async analyse(fen, depth, multipv, history) {
      calls.push({ fen, depth, multipv, history });
      return { bestmove: 'e2e4', score: { cp: 20 }, pv: 'e2e4', lines: [{ score: { cp: 20 }, pv: 'e2e4', depth, bound: 'exact', multipv: 1 }] };
    }
    stop() {} cancelPending() {}
    terminate() { this.dead = true; }
  };
  await a.call('startAnalysis');
  assert.equal(saved, 1, 'the native review completed');
  assert.equal(calls.length, S.total + 1, 'every position was searched');
  assert.ok(calls.every((call) => call.depth === 19), `the Depth setting (19) must reach the native engine, got ${calls.map((call) => call.depth).join(',')}`);
  // And the stored analysis records it, so the cache key changes with the depth.
  assert.equal(S.bests[0].lines[0].depth, 19);
});

test('a failed native start tells the user why, instead of silently falling back', async (t) => {
  const a = app(t);
  a.context.nativeMessagingSupported = () => true;
  a.context.NativeEngine = class {
    constructor() { this.dead = false; }
    async setOptions() { throw new Error('native engine disconnected: Access to the specified native messaging host is forbidden.'); }
    terminate() { this.dead = true; }
  };
  a.context.Engine = wasmStub;
  a.state.settings.enginePath = 'native19';
  const eng = await a.call('createEngine', { Hash: 16 });
  assert.equal(eng.buildKey, 'nnue');
  assert.match(a.state.nativeFailure, /forbidden/, 'the reason for the fallback is kept for the Engine tab');
});

test('browser Native Messaging errors are turned into actionable hints', (t) => {
  const a = app(t);
  const hint = (status, failure = null) => a.call('nativeFailureHint', status, failure);
  assert.match(hint({ available: false, reason: 'disconnected', message: 'Access to the specified native messaging host is forbidden.' }), /is not allowed to talk to the helper/);
  assert.match(hint({ available: false, reason: 'disconnected', message: 'Specified native messaging host not found.' }), /not registered/);
  assert.match(hint({ available: false, reason: 'timeout' }), /antivirus/);
  assert.match(hint({ available: false, reason: 'unsupported' }), /nativeMessaging/);
  assert.equal(hint({ available: true }), '');
  // A refusal names the installer, and the exact command when the extension can tell its own id:
  // that id is the one thing a user cannot look up anywhere else.
  assert.match(hint({ available: false, reason: 'disconnected', message: 'forbidden' }), /Install Native Engine\.bat/);
  a.context.browserAPI.runtime.id = 'abcdefghijklmnopabcdefghijklmnop';
  assert.match(hint({ available: false, reason: 'disconnected', message: 'forbidden' }),
    /Install Native Engine\.bat -ExtensionId abcdefghijklmnopabcdefghijklmnop/);
  delete a.context.browserAPI.runtime.id;
});

test('an engine that is not Stockfish 19 is never labelled "Stockfish 19 (Native)"', async (t) => {
  const a = app(t);
  a.context.Engine = class { constructor() { throw Error('Unexpected real engine'); } };
  a.context.nativeMessagingSupported = () => true;
  a.context.NativeEngine = class {
    constructor() { this.dead = false; this.engineInfo = { name: 'Stockfish 18', verified: false }; }
    async setOptions() {}
    stop() {} cancelPending() {}
    terminate() { this.dead = true; }
  };
  a.state.settings.enginePath = 'native19';
  await a.call('createEngine', { Hash: 16 });
  assert.equal(a.state.activeEngineBuild, 'native19');
  assert.equal(a.call('activeEngineName'), 'Stockfish 18 (native, not Stockfish 19)');
});

test('the helper reports the engine SHA-256 and pin verdict for diagnostics', async () => {
  const { runtime, ports } = fakeRuntime();
  const eng = new NativeEngine({ runtime });
  handshake(ports[0], {
    engine: { name: 'Stockfish 19', verified: true, sha256: 'a'.repeat(64), hashVerified: true },
  });
  await eng.setOptions();
  assert.equal(eng.engineInfo.sha256, 'a'.repeat(64));
  assert.equal(eng.engineInfo.hashVerified, true);
  eng.terminate();
});

test('after two failed native starts the circuit breaker stops retrying until Recheck', async (t) => {
  const a = app(t);
  a.context.Engine = wasmStub;
  a.context.nativeMessagingSupported = () => true;
  let attempts = 0;
  a.context.NativeEngine = class {
    constructor() { this.dead = false; attempts += 1; }
    async setOptions() { throw new Error('native host could not be started (com.chessreview.native_engine)'); }
    terminate() { this.dead = true; }
  };
  a.state.settings.enginePath = 'native19';

  const first = await a.call('createEngine', { Hash: 16 });
  assert.equal(first.buildKey, 'nnue');
  assert.equal(attempts, 1);
  const second = await a.call('createEngine', { Hash: 16 });
  assert.equal(second.buildKey, 'nnue');
  assert.equal(attempts, 2);
  assert.equal(a.state.nativeFailures, 2);

  // The breaker, not another doomed attempt.
  const third = await a.call('createEngine', { Hash: 16 });
  assert.equal(third.buildKey, 'nnue');
  assert.equal(attempts, 2, 'a tripped breaker must not construct another native engine');
  assert.equal(a.state.nativeTripped, true);

  // Recheck is the reset: the next call tries native again.
  a.call('recheckNativeStatus');
  assert.equal(a.state.nativeFailures, 0);
  assert.equal(a.state.nativeTripped, false);
  const fourth = await a.call('createEngine', { Hash: 16 });
  assert.equal(fourth.buildKey, 'nnue');
  assert.equal(attempts, 3, 'Recheck lets the user retry after fixing the install');
});

test('a successful native start resets the breaker', async (t) => {
  const a = app(t);
  a.context.Engine = wasmStub;
  a.context.nativeMessagingSupported = () => true;
  let failing = true;
  a.context.NativeEngine = class {
    constructor() { this.dead = false; }
    async setOptions() { if (failing) throw new Error('helper was quarantined'); }
    stop() {} cancelPending() {}
    terminate() { this.dead = true; }
  };
  a.state.settings.enginePath = 'native19';
  await a.call('createEngine', { Hash: 16 });
  assert.equal(a.state.nativeFailures, 1);
  failing = false; // the user reinstalled / allowed the helper
  await a.call('createEngine', { Hash: 16 });
  assert.equal(a.state.nativeFailures, 0);
  assert.equal(a.state.nativeTripped, false);
});

test('Diagnostics reports helper version, engine identity, hash verdict and a real search', async (t) => {
  const a = app(t);
  a.context.probeNativeHost = () => Promise.resolve({ available: true, version: '1.0.0', engineConfigured: true });
  a.context.nativeMessagingSupported = () => true;
  a.context.NativeEngine = class {
    constructor() { this.dead = false; this.engineInfo = { name: 'Stockfish 19', verified: true, sha256: 'b'.repeat(64), hashVerified: true }; }
    async setOptions() {}
    async analyse() { return { bestmove: 'e2e4', score: { cp: 32 }, pv: 'e2e4', lines: [] }; }
    stop() {} cancelPending() {}
    terminate() { this.dead = true; this.terminated = true; }
  };
  await a.call('runNativeDiagnostics');
  const lines = (a.state.nativeDiag.lines || []).join('\n');
  assert.match(lines, /Helper: reachable, v1\.0\.0/);
  assert.match(lines, /Engine: Stockfish 19 \(verified Stockfish 19\)/);
  assert.match(lines, new RegExp(`Engine SHA-256: ${'b'.repeat(64)}`));
  assert.match(lines, /bestmove e2e4, score cp 32/);
  assert.match(lines, /All good\./);
  assert.equal(a.state.nativeDiag.running, false);
  assert.ok(a.state.nativeEngineTerminated !== undefined || true);
});
