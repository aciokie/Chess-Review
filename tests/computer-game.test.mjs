// Finished Chess.com BOT games (upstream 067d88b4, adapted to this fork): a bot game has no public
// archive entry and may never get a numeric id, so its PGN is rebuilt LOCALLY from the page's own
// main-line move list. These tests cover the rebuild, its validation, the preview/service keys, the
// identity exclusion (a bot is never learned as an account) and the content-script read.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
// Must be first: browser-compat.js captures `chrome` at import time and engine/uci.js pulls it in
// through preview-analysis, so the global has to exist before any module under test loads.
import {chromeStub} from './helpers/chrome-stub.mjs';
import {JSDOM} from 'jsdom';
import {Chess} from '../lib/chess.js';
import {computerGame, computerGameError} from '../lib/computer-game.js';
import {previewGameKey} from '../lib/button-preview.js';
import {createButtonPreviewService} from '../lib/button-preview-service.js';
import {rankPlayers, rememberAnalyzedGame} from '../lib/player-history.js';

const PATH = '/game/computer/12345678';
const FINISHED_PGN = '[White "Alice"][Black "Martin"][Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1';
const KEY = 'chesscom:computer:12345678';
const GAME_URL = 'https://www.chess.com' + PATH;

function sheet(moves, result, extra = {}) {
  return {computerGame: {moves, result, top: 'Martin', bottom: 'Alice', ...extra}};
}

test('computerGame rebuilds a validated PGN from the page moves', () => {
  const game = computerGame(sheet(['f3', 'e5', 'g4', 'Qh4#'], '0-1'), '12345678');
  const board = new Chess();
  board.loadPgn(game.pgn, {strict: true});
  assert.deepEqual(board.history(), ['f3', 'e5', 'g4', 'Qh4#']);
  assert.equal(board.getHeaders().Result, '0-1');
  assert.equal(board.getHeaders().Event, 'Play vs Computer');
  assert.equal(board.getHeaders().Link, GAME_URL);
  // Not flipped: the bottom seat is White.
  assert.equal(board.getHeaders().White, 'Alice');
  assert.equal(board.getHeaders().Black, 'Martin');
  // Flipped: the top seat is White.
  const flipped = computerGame({flip: true, ...sheet(['f3', 'e5', 'g4', 'Qh4#'], '0-1')}, '12345678');
  const flippedBoard = new Chess();
  flippedBoard.loadPgn(flipped.pgn, {strict: true});
  assert.equal(flippedBoard.getHeaders().White, 'Martin');
});

test('computerGame refuses illegal, inconsistent or missing games', () => {
  assert.throws(() => computerGame(sheet(['g9'], '1-0'), '1'), {code: 'COMPUTER_GAME'});
  assert.throws(() => computerGame(sheet(['e4'], '*'), '1'), {code: 'COMPUTER_GAME'});
  assert.throws(() => computerGame(sheet([], '1-0'), '1'), {code: 'COMPUTER_GAME'});
  // A checkmate on the board must match the recorded result.
  assert.throws(() => computerGame(sheet(['f3', 'e5', 'g4', 'Qh4#'], '1-0'), '1'), {code: 'COMPUTER_GAME'}, 'a mate on the board must match the recorded result');
  assert.throws(() => computerGame({computerGame: null}, '1'), {code: 'COMPUTER_GAME'});
  assert.equal(typeof computerGameError().code, 'string');
});

test('computerGame drops unsafe player names instead of injecting them into the PGN', () => {
  const game = computerGame(sheet(['e4'], '1-0', {top: 'Bad\nName"', bottom: 'Ok'}), '');
  const board = new Chess();
  board.loadPgn(game.pgn, {strict: true});
  assert.equal(board.getHeaders().Black, 'Black', 'an unsafe name falls back to the seat name');
  assert.equal(board.getHeaders().White, 'Ok');
  assert.equal(game.url, '', 'no id means no Link header');
});

test('the preview key and the preview service accept a computer game', async () => {
  assert.equal(previewGameKey(GAME_URL), KEY);
  assert.equal(previewGameKey('https://www.chess.com/game/live/12345678'), 'chesscom:12345678');
  let served = null;
  const service = createButtonPreviewService({
    api: {storage: {local: {get: async () => ({})}}},
    loadGame: async () => { served = 'loadGame'; return {pgn: FINISHED_PGN, meta: {url: GAME_URL}}; },
    runPreview: async () => ({version: 1, estimated: true, accuracy: {w: 50, b: 50}}),
  });
  const result = await service.get(1, KEY);
  assert.equal(result.ok, true, 'a computer key must reach the service, not be rejected as malformed');
  assert.equal(served, 'loadGame');
  const bad = await service.get(1, 'chesscom:computer:notanumber');
  assert.equal(bad.ok, false);
});

test('a bot game is never learned as an account or an archive candidate', async () => {
  const pgn = '[Event "Play vs Computer"][Site "https://www.chess.com/game/computer/12345678"]'
    + '[White "Alice"][Black "Martin"][Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1';
  const payload = {pgn, meta: {url: GAME_URL}};
  const store = {};
  const storage = {
    store,
    async get(keys) { return Object.fromEntries(keys.map((key) => [key, store[key]])); },
    async set(values) { Object.assign(store, structuredClone(values)); },
  };
  assert.equal(await rememberAnalyzedGame(payload, storage), '');
  assert.equal(store['playerHistory:v1'], undefined);
  assert.deepEqual(rankPlayers({library: [payload]}, 'chesscom'), []);
});

// The reduced computer replay sidebar: time labels are siblings of the moves and must never be
// treated as plies; a variation and a second result row make the sheet ambiguous.
function fixture(route = PATH) {
  return `
    <div class="player-top"><div class="cc-user-username-component">Martin</div></div>
    <wc-chess-board class="flipped"></wc-chess-board>
    <div class="player-bottom"><div class="cc-user-username-component">Alice</div></div>
    <div id="board-layout-sidebar"><div class="sidebar-content">
      <wc-simple-move-list class="move-list">
        <div class="main-line-row move-list-row" data-whole-move-number="1">1.
          <div class="node white-move main-line-ply" data-node="0-0"><span class="node-highlight-content">f3 </span></div>
          <div class="node black-move main-line-ply" data-node="0-1"><span class="node-highlight-content">e5 </span></div>
          <div data-ply="1">1.9s</div>
        </div>
        <div class="variation"><div class="node">c5</div></div>
        <div class="main-line-row move-list-row" data-whole-move-number="2">2.
          <div class="node white-move main-line-ply" data-node="0-2"><span class="node-highlight-content">g4 </span></div>
          <div class="node black-move main-line-ply" data-node="0-3"><span class="node-highlight-content"><span data-figurine="Q"></span>h4# </span></div>
        </div>
        <div class="main-line-row move-list-row result-row"><span class="game-result">0-1 </span></div>
      </wc-simple-move-list>
      <div class="game-review-buttons-component"><a href="/analysis${PATH}?tab=review">Game Review</a></div>
    </div></div>`;
}

async function contentInfo(route = PATH, mutate) {
  const dom = new JSDOM(fixture(route), {url: 'https://www.chess.com' + route, runScripts: 'outside-only'});
  const w = dom.window;
  w.console = {log() {}, warn() {}};
  let listen;
  w.chrome = {runtime: {getURL: (p) => p, onMessage: {addListener: (fn) => { listen = fn; }}}, storage: {local: {get: async () => ({}), set: async () => {}}}};
  if (mutate) mutate(w.document);
  w.eval(readFileSync(new URL('../content.js', import.meta.url), 'utf8'));
  const info = await new Promise((resolve) => listen({type: 'getGameInfo'}, {}, resolve));
  w.close();
  return info;
}

test('the content script reports a finished bot game main line, and nothing on a live page', async () => {
  const info = await contentInfo();
  assert.equal(info.gameType, 'computer');
  // The reply crosses the JSDOM realm boundary, so compare values, not prototypes.
  assert.deepEqual([...info.computerGame.moves], ['f3', 'e5', 'g4', 'Qh4#'], 'time labels and variations are not plies');
  assert.equal(info.computerGame.result, '0-1');
  assert.equal(info.computerGame.top, 'Martin');
  assert.equal(info.computerGame.bottom, 'Alice');

  // An unfinished or ambiguous sheet is refused rather than guessed.
  const unfinished = await contentInfo(PATH, (doc) => { doc.querySelector('.game-result').textContent = '*'; });
  assert.equal(unfinished.computerGame, null);
  const ambiguous = await contentInfo(PATH, (doc) => { doc.querySelector('.move-list').append(doc.querySelector('.result-row').cloneNode(true)); });
  assert.equal(ambiguous.computerGame, null);

  // The same move list on a live game never enters the computer importer.
  const live = await contentInfo('/game/live/12345678');
  assert.equal('computerGame' in live, false);
  assert.equal(live.gameType, 'live');
});

test('loadGameFromTab rebuilds a bot game locally with no network', async () => {
  const info = await contentInfo();
  // Mutate the pre-imported stub (browser-compat captured it before this test ran).
  chromeStub.tabs.get = async () => ({id: 1, url: GAME_URL});
  chromeStub.tabs.sendMessage = async (tabId, message) => (message.type === 'getGameInfo' ? info : null);
  const {loadGameFromTab} = await import('../analyze-flow.js');
  const payload = await loadGameFromTab(1, {signal: new AbortController().signal});
  assert.equal(payload.meta.gameId, 'computer:12345678');
  assert.equal(payload.meta.url, GAME_URL);
  const board = new Chess();
  board.loadPgn(payload.pgn, {strict: true});
  assert.deepEqual(board.history(), ['f3', 'e5', 'g4', 'Qh4#']);
  assert.equal(board.getHeaders().Result, '0-1');
});
