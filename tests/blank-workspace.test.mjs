// The blank workspace + review archive (upstream's launch mode, adopted 2026-12-22): opening the
// analysis page with no game shows the archive instead of an error. Upstream's own archive suite
// is harness-coupled (its start()/close-game/reveal-moves architecture), so this suite covers the
// fork's flow natively (loadJob → showBlankWorkspace → setBlankWorkspace → renders) and the
// archive SOURCE at unit level with mocked fetch (mapping, filtering, 404 vs empty month,
// streaming, own-account identity) — upstream's portable tests (monthStart, the Lichess stream,
// ownAccount) come over verbatim.
import test from 'node:test';
import assert from 'node:assert/strict';
import { app } from './helpers/app.mjs';
import { monthStart, playerArchive } from '../lib/review-archive-source.js';
import { ownAccount } from '../lib/review-archive.js';
import { ProfileAccountNotFoundError } from '../lib/profile/sources.js';

const pgn = '[White "Opponent"]\n[Black "River"]\n[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 0-1';
const tick = () => new Promise(resolve => setImmediate(resolve));

/* ---------------- The fork's blank-workspace flow ---------------- */

test('a launch without a job yields the blank payload instead of an error', async t => {
  const a = app(t, { url: 'https://extension.test/analysis.html' });
  const payload = await a.call('loadJob');
  assert.equal(payload.source, 'blank');
  assert.equal(payload.analysis, null);
});

test('showBlankWorkspace resets to an empty board and mounts the archive', t => {
  const a = app(t);
  a.call('buildUI');
  a.call('showBlankWorkspace');
  const doc = a.dom.window.document;
  assert.equal(a.state.blank, true);
  assert.equal(a.state.pgn, '');
  assert.equal(a.state.total, 0);
  assert.equal(a.state.positions.length, 1);
  assert.equal(doc.title, 'Chess Review');
  // The search form lives in the insight panel; the Moves panel body becomes the game list.
  assert.ok(doc.querySelector('.insight-panel .archive-form'), 'the search form is in the insight panel');
  assert.ok(doc.querySelector('#movesBody.archive-list'), 'the moves body is the archive list');
  assert.ok(doc.querySelector('.archive-sites'), 'the site selector is present');
});

test('setBlankWorkspace(false) retires the archive', t => {
  const a = app(t);
  a.call('buildUI');
  a.call('showBlankWorkspace');
  a.call('setBlankWorkspace', false);
  const doc = a.dom.window.document;
  assert.equal(a.state.blank, false);
  assert.equal(doc.querySelector('.archive-form'), null, 'the form is removed');
  assert.equal(doc.querySelector('#movesBody.archive-list'), null, 'the list class is gone');
});

test('renders stay safe while blank and keep the form across re-renders', t => {
  const a = app(t);
  a.call('buildUI');
  a.call('showBlankWorkspace');
  a.call('renderReview');
  a.call('renderControls');   // syncControls returns false without a month: normal controls render
  const doc = a.dom.window.document;
  assert.ok(doc.querySelector('.insight-panel .archive-form'), 'the form survives a re-render');
});

/* ---------------- month boundaries ---------------- */

test('monthStart walks whole UTC months, including year boundaries', () => {
  assert.equal(monthStart(new Date('2026-01-18T22:40:00Z'), -1).toISOString(), '2025-12-01T00:00:00.000Z');
  assert.equal(monthStart(new Date('2026-01-18T22:40:00Z')).toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(monthStart(new Date('2026-12-05T00:00:00Z'), 1).toISOString(), '2027-01-01T00:00:00.000Z');
});

/* ---------------- the Chess.com source ---------------- */

const apiGame = (id, rules, endTime, over = {}) => ({
  pgn, end_time: endTime, time_class: 'rapid', rules,
  white: { username: 'Opponent' }, black: { username: 'River' },
  url: 'https://www.chess.com/game/live/' + id, ...over,
});

test('the Chess.com source keeps standard AND 960 games, drops the rest, and maps the shape', async t => {
  const now = new Date();
  const y = now.getUTCFullYear(), mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes(`/games/${y}/${mm}`)) {
      return Response.json({ games: [
        apiGame('12345', 'chess', 1700000000),
        apiGame('98765', 'chess960', 1700100000),
        apiGame('22222', 'bughouse', 1700200000),                       // unplayable variant
        apiGame('33333', 'chess', 1700300000, { pgn: '[White "Opponent"]\n\n1. e4 e5 *' }), // no Result
        apiGame('44444', 'chess', 1700400000, { pgn: '' }),              // no PGN
      ] });
    }
    if (url.endsWith('/archives')) return Response.json({ archives: [] });
    throw new Error('unexpected fetch: ' + url);
  });
  const month = monthStart(now);
  const batches = [];
  await playerArchive('chesscom', 'River')(month, new AbortController().signal, batch => batches.push(batch));
  const games = batches.flat();
  assert.equal(games.length, 2, 'only the chess and chess960 games survive');
  // Newest first (1700100000 before 1700000000).
  assert.equal(games[0].meta.gameId, '98765');
  assert.equal(games[1].meta.gameId, '12345');
  assert.equal(games[0].pgn, pgn, "the provider's PGN rides along untouched");
  assert.equal(games[0].result, 'b', '0-1 maps to black');
  assert.equal(games[0].white, 'Opponent');
  assert.equal(games[0].black, 'River');
  assert.equal(games[0].speed, 'rapid');
});

test('a missing Chess.com player is distinguishable from a quiet month', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/archives')) return new Response('', { status: 404 });
    return Response.json({ games: [] });
  });
  const load = playerArchive('chesscom', 'Missing');
  await assert.rejects(
    () => load(monthStart(new Date()), new AbortController().signal, () => {}),
    error => error instanceof ProfileAccountNotFoundError && /Chess\.com has no player called Missing\./.test(error.message));
});

/* ---------------- the Lichess source (upstream's streaming test, verbatim shape) ---------------- */

test('Lichess streams tagged PGNs inside the selected UTC month, including a year boundary', async t => {
  const january = new Date('2026-01-18T22:40:00Z'), month = monthStart(january, -1);
  assert.equal(month.toISOString(), '2025-12-01T00:00:00.000Z');
  const data = { id: 'abcdefgh', variant: 'standard', winner: 'black', status: 'mate', moves: 'e4 e5 Nf3 Nc6', pgn,
    createdAt: +month, players: { white: { user: { name: 'Opponent' } }, black: { user: { name: 'River' } } } };
  const stream = new TransformStream(), writer = stream.writable.getWriter(), first = deferred();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const params = new URL(url).searchParams;
    assert.equal(+params.get('since'), +month); assert.equal(+params.get('until'), +monthStart(january) - 1);
    assert.equal(params.get('tags'), 'true'); assert.equal(params.get('pgnInJson'), 'true');
    assert.equal(options.headers.Accept, 'application/x-ndjson');
    return new Response(stream.readable);
  });
  const loading = playerArchive('lichess', 'River')(month, new AbortController().signal, batch => first.resolve(batch));
  await writer.write(new TextEncoder().encode(JSON.stringify(data) + '\n'));
  const [row] = await first.promise;
  assert.equal(row.meta.gameId, data.id); assert.equal(row.pgn, pgn); assert.equal(row.result, 'b');
  await writer.close(); await loading;
});

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

test('a missing Lichess player is refused before any collection', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 404 }));
  const load = playerArchive('lichess', 'Missing');
  await assert.rejects(
    () => load(monthStart(new Date()), new AbortController().signal, () => {}),
    error => error instanceof ProfileAccountNotFoundError && error.site === 'lichess');
});

/* ---------------- own-account identity (upstream's test, verbatim) ---------------- */

const signedIn = (site, ...names) => ({ chesscom: { accounts: [] }, lichess: { accounts: [] },
  [site]: { accounts: names.map((name, i) => ({ name, seenAt: Date.now() - i * 1000 })) } });
const history = (site, me, opponents) => opponents.map((opponent, i) => ({ site, id: 'g' + i, white: me, black: opponent }));

test('the own account is used only when the identity layers are sure of it', () => {
  assert.equal(ownAccount({}, 'chesscom'), '');
  assert.equal(ownAccount({ 'identity:v1': signedIn('chesscom', 'Me') }, 'chesscom'), 'Me');
  assert.equal(ownAccount({ 'identity:v1': signedIn('chesscom', 'Me') }, 'lichess'), '');
  // Two remembered sign-ins are ambiguous until the game history picks one of them.
  assert.equal(ownAccount({ 'identity:v1': signedIn('chesscom', 'Newer', 'Older') }, 'chesscom'), '');
  const games = { 'playerHistory:v1': { chesscom: history('chesscom', 'Older', ['Ann', 'Bob', 'Cid']) } };
  assert.equal(ownAccount({ ...games, 'identity:v1': signedIn('chesscom', 'Newer', 'Older') }, 'chesscom'), 'Older');
  assert.equal(ownAccount(games, 'chesscom'), 'Older');
  // One friend played over and over is not enough to say who you are.
  assert.equal(ownAccount({ 'playerHistory:v1': { chesscom: history('chesscom', 'Me', ['Friend', 'Friend', 'Friend']) } }, 'chesscom'), '');
});