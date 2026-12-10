import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {LearningWorkspace} from '../lib/learning/workspace.js';
import {app, loadGame} from './helpers/app.mjs';

function memoryStorage(seed) {
  const values = structuredClone(seed), writes = [];
  return {
    values, writes,
    async get(key) { return typeof key === 'string' ? {[key]: values[key]} : {...values}; },
    async set(update) { writes.push(structuredClone(update)); Object.assign(values, structuredClone(update)); },
  };
}

function workspace(storage, document) {
  return new LearningWorkspace({
    document, storage, makePiece: () => document.createElement('img'), url: path => path,
    fetcher: async () => ({ok: true, json: async () => ({schema: 1, puzzles: [{
      id: 'fixture', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      solution: ['e2e4', 'e7e5'], rating: 1200, themes: ['opening'], source: {url: 'https://lichess.org/training/fixture'},
    }]})}),
    settings: () => ({pieceStyle: 'image', sound: true, uiAnim: false}),
  });
}

test('standalone Learn opens and closes as a modal without attaching to review UI', async t => {
  const dom = new JSDOM('<div id="root"><div class="app" id="background"></div></div>', {pretendToBeVisual: true});
  const storage = memoryStorage({settings: {sound: true}, library: [{id: 'review'}]});
  const learn = workspace(storage, dom.window.document);
  t.after(() => dom.window.close());
  await learn.open();
  assert.equal(learn.ready, true, 'standalone Learn must load its puzzle library before showing the workspace');
  assert.equal(learn.loadError, null);
  assert.equal(learn.puzzles.length, 1);
  assert.ok(dom.window.document.querySelector('.learning-workspace[role="dialog"][aria-modal="true"]'));
  assert.equal(dom.window.document.querySelector('#background').inert, true);
  await learn.close();
  assert.equal(dom.window.document.querySelector('.learning-workspace'), null);
  assert.equal(dom.window.document.querySelector('#background').inert, false);
  assert.equal(dom.window.document.body.style.overflow, '');
});

test('learning writes stay in learning:v1 and leave review records, settings and library untouched', async t => {
  const seed = {
    settings: {practice: {active: true}, enginePath: 'native19'},
    library: [{id: 'saved-review', pgn: '1. e4 *'}],
    'analysis:saved-review': {engineBuild: 'native19', settingsKey: 'depth:22'},
    'learning:v1': {schema: 1, lessons: {}, openings: {}, puzzles: {}},
  };
  const storage = memoryStorage(seed);
  const dom = new JSDOM('<div id="root"><div class="app"></div></div>', {pretendToBeVisual: true});
  const learn = workspace(storage, dom.window.document);
  t.after(() => dom.window.close());
  await learn.open();
  await learn.startLesson('development');
  await learn.close();
  assert.deepEqual(storage.writes.map(value => Object.keys(value)), [['learning:v1']]);
  for (const key of ['settings', 'library', 'analysis:saved-review']) {
    assert.deepEqual(storage.values[key], seed[key], `${key} must remain unchanged`);
  }
  assert.equal(storage.values['learning:v1'].lessons.development.status, 'in progress');
});

test('a completed puzzle can open display-only analysis with its own engine adapter', async t => {
  const dom = new JSDOM('<div id="root"><div class="app"></div></div>', {pretendToBeVisual: true});
  const storage = memoryStorage({});
  const calls = [];
  const puzzle = {id: 'analysis-fixture', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    solution: ['e2e4'], rating: 1200, themes: ['opening'], source: {url: 'https://lichess.org/training/fixture'}};
  const learn = workspace(storage, dom.window.document);
  learn.createAnalysisEngine = async () => ({
    dead: false,
    async analyse(fen, depth, lines, history) { calls.push({fen, depth, lines, history}); return {score: {cp: 120}, bestmove: 'e2e4'}; },
    cancelPending() {}, stop() {}, terminate() { this.dead = true; },
  });
  t.after(() => dom.window.close());
  await learn.open();
  learn.puzzles = [puzzle];
  await learn.startPuzzleSelection([puzzle]);
  await learn.submitPuzzle('e2e4');
  assert.equal(learn.feedback.status, 'completed');
  learn.startPuzzleAnalysis();
  await learn.analysisRequest;
  assert.deepEqual(calls.map(call => [call.depth, call.lines]), [[16, 1]]);
  assert.equal(calls[0].fen, puzzle.fen, 'free analysis starts from the original puzzle position');
  assert.equal(learn.puzzleAnalysis.score.cp, 120, 'the engine result is oriented to White');
  assert.equal(learn.puzzleAnalysis.best, 'e2e4');
  const engine = learn.analysisEngine;
  await learn.close();
  assert.equal(engine.dead, true, 'closing Learn releases its analysis engine');
});

test('Learn leaves the actual review practice session and #explore route intact', async t => {
  const a = app(t, {url: 'https://extension.test/analysis.html#explore'});
  const S = loadGame(a, '1. e4 e5');
  a.call('computeDerived'); a.call('buildUI'); a.call('renderAll');
  const practice = {spots: [1], i: 0, solving: true, busy: false, rolling: false, demoing: false};
  S.practice = practice;
  a.store.library = [{id: 'review'}];
  a.store['analysis:review'] = {engineBuild: 'nnue'};
  const learn = new LearningWorkspace({
    document: a.dom.window.document,
    storage: a.context.browserAPI.storage.local,
    makePiece: () => a.dom.window.document.createElement('img'),
    url: path => path,
    fetcher: async () => ({ok: true, json: async () => ({schema: 1, puzzles: [{
      id: 'fixture', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      solution: ['e2e4', 'e7e5'], rating: 1200, themes: ['opening'], source: {url: 'https://lichess.org/training/fixture'},
    }]})}),
    settings: () => ({pieceStyle: 'image', sound: false, uiAnim: false}),
  });
  await learn.open();
  assert.equal(S.practice, practice, 'opening Learn does not replace the live review practice state');
  assert.equal(a.dom.window.location.hash, '#explore');
  await learn.startLesson('development');
  await learn.close();
  assert.equal(S.practice, practice, 'closing Learn leaves the live review practice session unchanged');
  assert.equal(a.dom.window.location.hash, '#explore');
  assert.deepEqual(a.writes.map(write => Object.keys(write)), [['learning:v1']]);
  assert.deepEqual(a.store.library, [{id: 'review'}]);
  assert.deepEqual(a.store['analysis:review'], {engineBuild: 'nnue'});
});
