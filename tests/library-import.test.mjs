import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {collectImportGames, createLibraryImport, importPayload, rangeSince, guessWorkerMs, speedKey, IMPORT_STORE_KEY, SPEED_STORE_KEY} from '../lib/library-import.js';
import {LIBRARY_LIMIT, trimLibrary, importRoom, displacedBy} from '../lib/library-capacity.js';
import {app} from './helpers/app.mjs';
import {PLAYER_HISTORY_KEY} from '../lib/player-history.js';

const pgn = (white, black, date = '2026.12.01') => `[Event "Rated Blitz game"]\n[Date "${date}"]\n[White "${white}"]\n[Black "${black}"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0`;
const game = (id, {white = 'Player', black = `Opponent${id}`, date = '2026-12-01T12:00:00.000Z', result = '1-0'} = {}) => ({
  source: 'chesscom', gameId: String(id), url: `https://www.chess.com/game/live/${id}`, pgn: pgn(white, black),
  white, black, playedAt: date, result, timeClass: 'blitz',
});
const tick = () => new Promise(resolve => setImmediate(resolve));
// The import queue waits on real timers (retry delays and gaps of 0 ms still take a timer turn), so
// after a burst of immediate ticks keep yielding to the timer queue instead of giving up early.
const timerTurn = () => new Promise(resolve => setTimeout(resolve, 1));
async function until(check, label) {
  for (let n = 0; n < 3000; n++) { if (check()) return; await (n < 200 ? tick() : timerTurn()); }
  assert.fail(`Timed out waiting for ${label}`);
}
function harness(t, {rows = [], openGame, current, library = [], createPager, settings = {enginePath: 'nnue', engineDepth: 16}, storageValues = {username: 'TrackedHandle'}, now = Date.UTC(2026, 11, 10), native} = {}) {
  const dom = new JSDOM('<!doctype html><body></body>', {pretendToBeVisual: true});
  const doc = dom.window.document;
  const el = (tag, attrs = {}, ...children) => {
    const node = doc.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
      else if (key in node) node[key] = value;
      else if (value != null && value !== false) node.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat()) if (child != null) node.append(child.nodeType ? child : doc.createTextNode(String(child)));
    return node;
  };
  const stored = structuredClone(storageValues), writes = [];
  const storage = {
    async get(keys) { const list = Array.isArray(keys) ? keys : [keys]; return Object.fromEntries(list.filter(k => k in stored).map(k => [k, stored[k]])); },
    async set(values) { writes.push(structuredClone(values)); Object.assign(stored, structuredClone(values)); },
  };
  const opened = [], restored = [];
  let libraryOpen = false;
  let progress = {pgn: '', completed: 0, total: 0, analyzing: false, complete: false};
  let controller;
  const hooks = {
    settings: () => settings,
    workers: () => 1,
    ...(native === undefined ? {} : {nativeAvailable: async () => native}),
    library: () => library,
    username: () => '',
    openGame: async payload => {
      opened.push(payload); progress = {...progress, pgn: payload.pgn, analyzing: true, complete: false};
      if (openGame) return openGame(payload, {controller, opened, restored, setProgress: value => { progress = value; }});
      await controller.analysisDone({pgn: payload.pgn, positions: 12, ms: 1200, workers: 1,
        settings: {enginePath: 'nnue', engineDepth: payload.meta.importDepth}, saved: Promise.resolve(true)});
      progress = {...progress, analyzing: false, complete: true};
    },
    progress: () => progress,
    savedId: () => opened.at(-1)?.meta.gameId,
    current: () => current || {pgn: 'previous-game', meta: {gameId: 'previous'}},
    openSaved: async id => restored.push({id}),
    restore: async value => restored.push(value),
    closeGame: () => restored.push(null),
    setOpen(open) { libraryOpen = !!open; },
    now: () => now,
    previewDelay: 0,
    gap: 0,
    createPager: createPager || (() => ({loadMore: async () => ({games: rows, done: true})})),
  };
  controller = createLibraryImport({el, storage, hooks, doc});
  doc.body.append(controller.button, controller.panel);
  t.after(() => { controller.destroy(); dom.window.close(); });
  return {controller, dom, doc, hooks, storage, stored, writes, opened, restored,
    get libraryOpen() { return libraryOpen; }, get progress() { return progress; }};
}
async function openForm(h, account = 'Player') {
  h.controller.button.click();
  await until(() => h.controller.panel.dataset.state === 'form', 'the import form');
  const input = h.doc.querySelector('.li-input');
  input.value = account;
  input.dispatchEvent(new h.dom.window.Event('input', {bubbles: true}));
  await until(() => !h.doc.querySelector('.li-go').disabled && h.doc.querySelector('.li-go').textContent.startsWith('Import'), 'the game count');
}

test('range boundaries use UTC and exclude duplicate, unfinished, unrelated and out-of-range games before counting', async () => {
  const now = new Date(Date.UTC(2026, 11, 10));
  assert.equal(rangeSince({days: 7}, now), Date.UTC(2026, 11, 3) / 1000);
  assert.equal(rangeSince({year: true}, now), Date.UTC(2026, 0, 1) / 1000);
  const entries = [
    game('new', {date: '2026-12-09T12:00:00.000Z'}),
    game('duplicate', {date: '2026-12-08T12:00:00.000Z'}),
    game('old', {date: '2026-11-01T12:00:00.000Z'}),
    game('other', {white: 'Rival', date: '2026-12-08T12:00:00.000Z'}),
    {...game('unfinished'), result: '*'},
  ];
  const found = await collectImportGames({account: 'Player', site: 'chesscom', rangeId: 'week', now,
    library: [{id: 'duplicate'}], createPager: () => ({loadMore: async () => ({games: entries, done: true})})});
  assert.deepEqual(found.map(row => row.gameId), ['new']);
  assert.equal(found[0].plies, 4);
});

test('a date range stops paging at its boundary instead of downloading the whole history', async () => {
  const now = new Date(Date.UTC(2026, 11, 10));
  const pages = [
    [game('a', {date: '2026-12-09T12:00:00.000Z'})],
    [game('b', {date: '2026-12-05T12:00:00.000Z'}), game('c', {date: '2026-11-01T12:00:00.000Z'})],
    [game('d', {date: '2026-10-01T12:00:00.000Z'})],
  ];
  let loaded = 0;
  const found = await collectImportGames({account: 'Player', site: 'chesscom', rangeId: 'week', now,
    createPager: () => ({loadMore: async () => ({games: pages[loaded++], done: loaded === pages.length})})});
  assert.deepEqual(found.map(row => row.gameId), ['a', 'b']);
  assert.equal(loaded, 2, 'nothing older than the range is requested');
});

test('duration estimates reflect the fork SF19 protocols and distinguish fast-estimate depth keys', () => {
  assert.equal(guessWorkerMs({enginePath: 'native19'}), 1100, 'native depth-22 review is about 1–2 min per 80-ply game');
  assert.equal(guessWorkerMs({enginePath: 'sf19full'}), 10000, 'WASM depth-22 review is about 10–20 min per game');
  assert.equal(speedKey({enginePath: 'sf19full', engineDepth: 12}), speedKey({enginePath: 'sf19full', engineDepth: 22}));
  assert.notEqual(speedKey({enginePath: 'sf19full', engineDepth: 12, sf19FastEstimate: true}),
    speedKey({enginePath: 'sf19full', engineDepth: 22, sf19FastEstimate: true}));
  assert.ok(guessWorkerMs({enginePath: 'sf19full', engineDepth: 16, sf19FastEstimate: true})
    < guessWorkerMs({enginePath: 'sf19full'}), 'the explicit fast estimate uses the selected search depth');
});

test('the import form reuses the last Lichess username without changing identity and defaults to that site', async t => {
  const h = harness(t, {storageValues: {
    username: 'TrackedHandle', 'recentUser:lichess': 'LichessName', 'recentUser:chesscom': 'ChessComName',
  }});
  assert.equal(h.controller.panel.hidden, true, 'the closed form does not clutter the hover sidebar');
  h.controller.button.click();
  await until(() => h.controller.panel.dataset.state === 'form', 'the import form');
  assert.equal(h.controller.panel.hidden, false);
  assert.equal(h.doc.querySelector('.li-sites [data-site="lichess"]').getAttribute('aria-pressed'), 'true');
  assert.equal(h.doc.querySelector('.li-input').placeholder, 'Lichess username');
  assert.equal(h.doc.querySelector('.li-input').value, 'LichessName');
  assert.equal(h.stored.username, 'TrackedHandle');
  h.controller.button.click();
  assert.equal(h.controller.panel.hidden, true, 'closing the form removes it from the sidebar');
});

test('an invalid saved Engine depth falls back to a valid recommended import depth', async t => {
  const h = harness(t, {settings: {enginePath: 'nnue', engineDepth: 4}});
  h.controller.button.click();
  await until(() => h.controller.panel.dataset.state === 'form', 'the import form');
  const depth = h.doc.querySelector('.li-select[aria-label="Review depth"]');
  assert.equal(depth.value, '16');
  assert.ok([...depth.options].every(option => Number(option.value) >= 8 && Number(option.value) <= 22));
});

test('500k library capacity only evicts identified non-owner games and protects legacy/unknown rows', () => {
  assert.equal(LIBRARY_LIMIT, 500000);
  const games = [
    {id: 'new-other', ownerStatus: 'other'},
    {id: 'owner', ownerStatus: 'owned'},
    {id: 'old-other', ownerStatus: 'other'},
    {id: 'legacy', ownerStatus: 'unknown'},
    {id: 'favorite-other', ownerStatus: 'other', fav: true},
  ];
  const {library, dropped, overLimit} = trimLibrary(games, 3);
  assert.equal(library.length, 3);
  assert.equal(overLimit, 0);
  assert.deepEqual(dropped.map(record => record.id), ['old-other', 'new-other']);
  assert.deepEqual(library.map(record => record.id), ['owner', 'legacy', 'favorite-other']);
  assert.equal(importRoom(games, 3), 1, 'owner and unknown records are protected; a non-owner favorite can be displaced last');
  assert.equal(displacedBy(games, 5, 3), 3);
  const protectedOnly = trimLibrary([{id: 'owner', ownerStatus: 'owned'}, {id: 'legacy'}], 1);
  assert.equal(protectedOnly.library.length, 2, 'preserve owner and unidentified games over the soft ceiling');
  assert.equal(protectedOnly.overLimit, 1);
});

test('selected review depth is job-scoped and imported identity contains no perspective claim', () => {
  const payload = importPayload(game('42', {white: 'Opponent', black: 'Player'}), 'player', 12);
  assert.equal(payload.meta.flip, true);
  assert.equal(payload.meta.importDepth, 12);
  assert.equal(payload.meta.imported, true);
  assert.equal(payload.meta.playerKnown, false);
  assert.equal(payload.ownerStatus, 'owned');
  assert.equal(payload.ownerSource, 'explicit-import-account');
  assert.equal(payload.meta.myName, '');
  assert.equal('perspective' in payload.meta, false);
  assert.equal(payload.pgn.includes('[White "Opponent"]'), true);
});

test('the importer counts first, reviews each selected game to completion, and does not alter saved Engine depth', async t => {
  const rows = [game('42'), game('41', {date: '2026-12-02T12:00:00.000Z'})];
  const h = harness(t, {rows});
  await openForm(h);
  const depth = h.doc.querySelector('.li-select[aria-label="Review depth"]');
  depth.value = '12'; depth.dispatchEvent(new h.dom.window.Event('change', {bubbles: true}));
  h.doc.querySelector('.li-form').requestSubmit();
  await until(() => h.controller.panel.dataset.state === 'done', 'the import to complete');
  assert.deepEqual(h.opened.map(payload => payload.meta.gameId), ['42', '41']);
  assert.ok(h.opened.every(payload => payload.meta.importDepth === 12));
  assert.ok(h.opened.every(payload => !('perspective' in payload.meta)));
  assert.equal(h.stored.settings, undefined, 'the importer never writes Engine settings');
  assert.equal(h.stored.username, 'TrackedHandle', 'the tracked account handle is read-only during import');
  assert.equal(h.stored[IMPORT_STORE_KEY].depth, 12);
  assert.equal(h.doc.querySelector('.li-head').textContent, '2 of 2 reviewed');
});

test('the import form starts from the saved Engine settings and lets each engine option be chosen', async t => {
  const h = harness(t, {rows: [game('44'), game('45')], native: true,
    settings: {enginePath: 'nnue', engineDepth: 16, engineWorkers: 3, engineHash: 32, sf19FastEstimate: false}});
  await openForm(h);
  const select = label => h.doc.querySelector(`.li-select[aria-label="${label}"]`);
  const field = label => select(label).closest('.li-field');
  const choose = (label, value) => { select(label).value = value; select(label).dispatchEvent(new h.dom.window.Event('change', {bubbles: true})); };
  assert.equal(select('Engine').value, 'nnue');
  assert.equal(select('Workers').value, '3');
  assert.equal(select('Hash').value, '32');
  assert.equal(field('Scoring').hidden, true, 'the depth-22 vs fast choice only exists for the WASM SF19 builds');
  assert.match(h.doc.querySelector('.li-depth-note').textContent, /earlier estimate/, 'Hash 32 leaves the public SF18 model');
  choose('Engine', 'sf19lite');
  assert.equal(field('Scoring').hidden, false);
  assert.equal(field('Review depth').hidden, true, 'the calibrated SF19 search has a fixed depth');
  assert.equal(field('Hash').hidden, true);
  choose('Scoring', 'fast');
  assert.equal(field('Review depth').hidden, false, 'the fast estimate runs at the chosen depth');
  choose('Review depth', '14'); choose('Workers', '2'); choose('Hash', '64');
  h.doc.querySelector('.li-form').requestSubmit();
  await until(() => h.controller.panel.dataset.state === 'done', 'the import to complete');
  const expected = {enginePath: 'sf19lite', engineDepth: 14, engineWorkers: 2, engineHash: 64, sf19FastEstimate: true};
  assert.ok(h.opened.every(payload => JSON.stringify(payload.meta.importEngine) === JSON.stringify(expected)));
  assert.ok(h.opened.every(payload => payload.meta.importDepth === 14));
  assert.deepEqual(h.stored[IMPORT_STORE_KEY].engine, expected, 'the choices are remembered for the next import');
  assert.equal(h.stored.settings, undefined, 'the importer never writes Engine settings');
});

test('remembered import engine choices are restored and a missing native helper is marked', async t => {
  const engine = {enginePath: 'native19', engineDepth: 18, engineWorkers: 4, engineHash: 128, sf19FastEstimate: false};
  const h = harness(t, {native: false, storageValues: {[IMPORT_STORE_KEY]: {site: 'lichess', range: 'last10', engine, accounts: {}}}});
  h.controller.button.click();
  await until(() => h.controller.panel.dataset.state === 'form', 'the import form');
  const engineSelect = h.doc.querySelector('.li-select[aria-label="Engine"]');
  await until(() => /not installed/.test(engineSelect.querySelector('option[value="native19"]').textContent), 'the native probe');
  assert.equal(engineSelect.value, 'native19', 'a remembered choice stays selected even when the helper is missing');
  assert.match(h.doc.querySelector('.li-depth-note').textContent, /fall back/);
  assert.equal(h.doc.querySelector('.li-select[aria-label="Workers"]').value, '4');
  engineSelect.value = 'nnue'; engineSelect.dispatchEvent(new h.dom.window.Event('change', {bubbles: true}));
  assert.equal(engineSelect.querySelector('option[value="native19"]').disabled, true, 'an unavailable helper cannot be newly chosen');
  assert.equal(h.doc.querySelector('.li-select[aria-label="Review depth"]').value, '18');
  assert.equal(h.doc.querySelector('.li-select[aria-label="Hash"]').value, '128');
});

test('the drawer stays pinned through the import result and unpins when dismissed', async t => {
  const h = harness(t, {rows: [game('43')]});
  await openForm(h);
  h.doc.querySelector('.li-form').requestSubmit();
  await until(() => h.controller.panel.dataset.state === 'done', 'the import result');
  assert.equal(h.libraryOpen, true, 'the result remains visible after the final game');
  h.doc.querySelector('.li-dismiss').click();
  assert.equal(h.controller.panel.dataset.state, 'idle');
  assert.equal(h.libraryOpen, false, 'closing the result releases the pinned sidebar');
});

test('a failed count stays recoverable and a later retry reviews the new count', async t => {
  let fail = true;
  const h = harness(t, {rows: [game('51')], createPager: () => ({loadMore: async () => {
    if (fail) throw new Error('network down');
    return {games: [game('51')], done: true};
  }})});
  h.controller.button.click(); await until(() => h.controller.panel.dataset.state === 'form', 'the form');
  const input = h.doc.querySelector('.li-input'); input.value = 'Player'; input.dispatchEvent(new h.dom.window.Event('input', {bubbles: true}));
  await until(() => h.doc.querySelector('.li-error').textContent.includes('network down'), 'the failed count');
  fail = false; input.dispatchEvent(new h.dom.window.Event('input', {bubbles: true}));
  await until(() => h.doc.querySelector('.li-go').textContent === 'Import 1 game', 'the retry count');
  h.doc.querySelector('.li-form').requestSubmit();
  await until(() => h.controller.panel.dataset.state === 'done', 'the retry to finish');
  assert.equal(h.opened.length, 1);
});

test('stop cancels the remaining queue, restores the previous review, and keeps completed saves', async t => {
  let release;
  const current = {pgn: 'before', meta: {gameId: 'before'}};
  const h = harness(t, {rows: [game('61'), game('62')], current, openGame: async (payload, ctx) => {
    if (payload.meta.gameId === '61') {
      await ctx.controller.analysisDone({pgn: payload.pgn, positions: 12, ms: 1200, workers: 1,
        settings: {enginePath: 'nnue', engineDepth: 16}, saved: Promise.resolve(true)});
      return;
    }
    await new Promise(resolve => { release = resolve; });
  }});
  await openForm(h);
  h.doc.querySelector('.li-form').requestSubmit();
  await until(() => h.opened.length === 2, 'the second review');
  h.doc.querySelector('.li-stop').click();
  await until(() => h.controller.panel.dataset.state === 'done', 'the stopped import');
  assert.deepEqual(h.restored, [{id: '61'}], 'the last successfully saved review remains open');
  assert.equal(h.doc.querySelector('.li-game').textContent, 'Stopped.');
  release?.();
});

test('a completed imported review persists through the protected library saver without claiming the tracked handle', async t => {
  const a = app(t);
  const S = a.state;
  a.replace('renderLibrary', () => {});
  S.pgn = pgn('Opponent', 'Player');
  S.meta = {gameId: 'saved-import', imported: true, playerKnown: false, myName: '', flip: true};
  S.username = 'TrackedHandle'; S.playerKnown = false; S.meSide = 'b';
  S.ownerStatus = 'owned'; S.ownerSource = 'explicit-import-account';
  S.positions = a.call('buildPositions', S.pgn); S.total = S.positions.length - 1;
  S.evals = S.positions.map(() => ({cp: 0}));
  S.bests = S.positions.map(() => ({score: {cp: 0}, bestmove: 'e2e4', lines: []}));
  S.analyzing = false; S.analysisError = null; S.blank = false;
  a.call('computeDerived');
  assert.equal(await a.call('saveToLibrary'), true);
  const record = a.store.library[0];
  assert.equal(record.id, 'saved-import');
  assert.equal(record.meta.imported, true);
  assert.equal(record.meta.playerKnown, false);
  assert.equal(record.ownerStatus, 'owned', 'explicit import account proves ownership without claiming page identity');
  assert.equal('perspective' in record.meta, false);
  assert.notEqual(record.myName, 'TrackedHandle');
  assert.equal(a.store.username, undefined, 'saving imported games never writes account identity');
});

test('analysis applies the import depth only in memory and restores normal depth on the next game', async t => {
  const a = app(t);
  a.state.settings.engineDepth = 16;
  a.replace('startAnalysis', async () => {});
  a.replace('renderLibrary', () => {});
  a.replace('renderEngineCurrent', () => {});
  a.call('buildUI');
  await a.call('applyGame', {pgn: pgn('Other', 'Player'), meta: {
    gameId: 'imported-depth', imported: true, playerKnown: false, myName: '', flip: true, importDepth: 12,
  }});
  assert.equal(a.state.settings.engineDepth, 12);
  assert.equal(a.state.meSide, 'b', 'board seating follows the archive selection without identifying its owner');
  assert.equal(a.state.playerKnown, false);
  assert.equal(a.store.settings, undefined, 'job depth never reaches persistent user settings');
  assert.equal(a.call('settingsForStorage').engineDepth, 16);
  assert.equal(a.store[PLAYER_HISTORY_KEY], undefined, 'imported games never enter learned account history');
  await a.call('setSetting', 'showCoords', false);
  assert.equal(a.store.settings.engineDepth, 16, 'unrelated settings writes preserve the saved Engine depth');
  a.replace('scheduleReanalyze', () => {});
  const depthSlider = a.call('engineSlider', 'Depth', 'engineDepth', 8, 22, 1).querySelector('input');
  depthSlider.value = '18'; depthSlider.dispatchEvent(new a.dom.window.Event('input'));
  assert.equal(a.store.settings.engineDepth, 18, 'an explicit Engine-tab depth change becomes the saved preference');
  a.call('restoreImportDepth');
  assert.equal(a.state.settings.engineDepth, 18);
  await a.call('applyGame', {pgn: pgn('Other', 'Player'), meta: {gameId: 'ordinary-game'}});
  assert.equal(a.state.settings.engineDepth, 18, 'the chosen Engine preference is restored for ordinary reviews');
  assert.equal(a.store.settings.engineDepth, 18);
  await a.call('applyGame', {pgn: pgn('Other', 'Player'), meta: {
    gameId: 'invalid-import-depth', imported: true, playerKnown: false, myName: '', importDepth: 12.5,
  }});
  assert.equal(a.state.settings.engineDepth, 18, 'fractional import depths cannot override the Engine setting');

  const b = app(t); b.state.settings.engineDepth = 16;
  b.replace('startAnalysis', async () => {}); b.replace('renderEngineCurrent', () => {}); b.replace('renderLibrary', () => {});
  b.call('buildUI');
  await b.call('applyGame', {pgn: pgn('Other', 'Player'), meta: {
    gameId: 'imported-depth-reset', imported: true, playerKnown: false, myName: '', importDepth: 12,
  }});
  b.replace('resetLiveEngine', () => {}); b.replace('invalidateVariationEvals', () => {}); b.replace('scheduleReanalyze', () => {});
  await b.call('resetEngineSettings');
  assert.equal(b.store.settings.engineDepth, 16, 'Reset Engine persists the new normal depth during an import');
  b.call('restoreImportDepth');
  assert.equal(b.state.settings.engineDepth, 16, 'the imported depth does not overwrite the explicit reset');
});

test('an imported engine profile runs in memory only and the saved Engine settings come back', async t => {
  const a = app(t);
  Object.assign(a.state.settings, {enginePath: 'nnue', engineDepth: 16, engineWorkers: 3, engineHash: 16, sf19FastEstimate: false});
  a.replace('startAnalysis', async () => {});
  a.replace('renderLibrary', () => {});
  a.replace('renderEngineCurrent', () => {});
  a.call('buildUI');
  const importEngine = {enginePath: 'sf19full', engineDepth: 12, engineWorkers: 2, engineHash: 64, sf19FastEstimate: true};
  await a.call('applyGame', {pgn: pgn('Other', 'Player'), meta: {
    gameId: 'imported-engine', imported: true, playerKnown: false, myName: '', importDepth: 12, importEngine,
  }});
  for (const [key, value] of Object.entries(importEngine)) assert.equal(a.state.settings[key], value, `${key} applies to the imported review`);
  const saved = a.call('settingsForStorage');
  assert.deepEqual([saved.enginePath, saved.engineDepth, saved.engineWorkers, saved.engineHash, saved.sf19FastEstimate],
    ['nnue', 16, 3, 16, false], 'storage only ever sees the saved Engine settings');
  await a.call('setSetting', 'showCoords', false);
  assert.equal(a.store.settings.enginePath, 'nnue');
  assert.equal(a.store.settings.engineHash, 16);
  a.call('restoreImportDepth');
  assert.deepEqual([a.state.settings.enginePath, a.state.settings.engineWorkers, a.state.settings.engineHash, a.state.settings.sf19FastEstimate],
    ['nnue', 3, 16, false]);

  await a.call('applyGame', {pgn: pgn('Other', 'Player'), meta: {
    gameId: 'imported-bad-engine', imported: true, playerKnown: false, myName: '',
    importEngine: {enginePath: 'stockfish99', engineWorkers: 40, engineHash: 4096, sf19FastEstimate: 'yes'},
  }});
  assert.deepEqual([a.state.settings.enginePath, a.state.settings.engineWorkers, a.state.settings.engineHash, a.state.settings.sf19FastEstimate],
    ['nnue', 3, 16, false], 'invalid profile values never override the Engine settings');
  await a.call('applyGame', {pgn: pgn('Other', 'Player'), meta: {gameId: 'not-imported', importEngine}});
  assert.equal(a.state.settings.enginePath, 'nnue', 'only imported games carry a job-scoped engine profile');
});

test('failed game opening is skipped and later reviews still complete', async t => {
  const h = harness(t, {rows: [game('71'), game('72')], openGame: async (payload, ctx) => {
    if (payload.meta.gameId === '71') throw new Error('could not open');
    await ctx.controller.analysisDone({pgn: payload.pgn, positions: 12, ms: 1200, workers: 1,
      settings: {enginePath: 'nnue', engineDepth: 16}, saved: Promise.resolve(true)});
  }});
  await openForm(h); h.doc.querySelector('.li-form').requestSubmit();
  await until(() => h.controller.panel.dataset.state === 'done', 'the queue after a failed game');
  assert.deepEqual(h.opened.map(payload => payload.meta.gameId), ['71', '72']);
  assert.equal(h.doc.querySelector('.li-head').textContent, '1 of 2 reviewed');
  assert.match(h.doc.querySelector('.li-game').textContent, /could not be reviewed/);
});

test('an engine failure is retried on the same game and the import carries on', async t => {
  let attempts = 0;
  const h = harness(t, {rows: [game('81'), game('82')], openGame: async (payload, ctx) => {
    if (payload.meta.gameId === '81' && ++attempts < 3) {
      ctx.controller.analysisFailed({pgn: payload.pgn, message: 'the engine stopped responding.', engine: true});
      ctx.setProgress({pgn: payload.pgn, analyzing: false, complete: false, error: 'the engine stopped responding.'});
      return;
    }
    await ctx.controller.analysisDone({pgn: payload.pgn, positions: 12, ms: 1200, workers: 1,
      settings: {enginePath: 'nnue', engineDepth: 16}, saved: Promise.resolve(true)});
  }});
  h.hooks.engineRetryDelays = [0, 0, 0];
  await openForm(h); h.doc.querySelector('.li-form').requestSubmit();
  await until(() => h.controller.panel.dataset.state === 'done', 'the queue after engine retries');
  assert.deepEqual(h.opened.map(p => p.meta.gameId), ['81', '81', '81', '82']);
  assert.equal(h.doc.querySelector('.li-head').textContent, '2 of 2 reviewed');
});

test('a game whose engine keeps dying is skipped, but repeated engine loss stops the import', async t => {
  const dies = (payload, ctx) => {
    ctx.controller.analysisFailed({pgn: payload.pgn, message: 'the engine stopped responding.', engine: true});
    ctx.setProgress({pgn: payload.pgn, analyzing: false, complete: false, error: 'the engine stopped responding.'});
  };
  const h = harness(t, {rows: [game('91'), game('92'), game('93'), game('94')], openGame: async (payload, ctx) => {
    if (payload.meta.gameId !== '94') return dies(payload, ctx);
    await ctx.controller.analysisDone({pgn: payload.pgn, positions: 12, ms: 1200, workers: 1,
      settings: {enginePath: 'nnue', engineDepth: 16}, saved: Promise.resolve(true)});
  }});
  h.hooks.engineRetryDelays = [0];
  await openForm(h); h.doc.querySelector('.li-form').requestSubmit();
  await until(() => h.controller.panel.dataset.state === 'done', 'the stopped queue');
  assert.deepEqual([...new Set(h.opened.map(p => p.meta.gameId))], ['91', '92', '93'], 'game 94 is never reached');
  assert.match(h.doc.querySelector('.li-game').textContent, /^Stopped: the engine stopped responding/);
});

test('a game whose own position crashes the engine is retried once, skipped, and never stops the import', async t => {
  const rows = [game('a1'), game('a2'), game('a3'), game('a4'), game('a5')];
  const h = harness(t, {rows, openGame: async (payload, ctx) => {
    if (payload.meta.gameId !== 'a5') {
      ctx.controller.analysisFailed({pgn: payload.pgn, message: 'the engine crashed on position 3 of this game.', engine: true, poisoned: true});
      ctx.setProgress({pgn: payload.pgn, analyzing: false, complete: false, error: 'x'});
      return;
    }
    await ctx.controller.analysisDone({pgn: payload.pgn, positions: 12, ms: 1200, workers: 1,
      settings: {enginePath: 'nnue', engineDepth: 16}, saved: Promise.resolve(true)});
  }});
  h.hooks.engineRetryDelays = [0, 0, 0];
  await openForm(h); h.doc.querySelector('.li-form').requestSubmit();
  await until(() => h.controller.panel.dataset.state === 'done', 'the queue with bad games');
  assert.equal(h.opened.length, 4 * 2 + 1, 'each bad game is opened twice, the good one once');
  assert.equal(h.doc.querySelector('.li-head').textContent, '1 of 5 reviewed');
  assert.match(h.doc.querySelector('.li-game').textContent, /4 games could not be reviewed/);
});
