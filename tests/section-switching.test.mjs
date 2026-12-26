import test from 'node:test';
import assert from 'node:assert/strict';
import { app, loadGame, settle } from './helpers/app.mjs';

function page(t) {
  const a = app(t);
  loadGame(a, '1. e4 e5 2. Nf3 Nc6 *');
  a.call('computeDerived'); a.call('buildUI'); a.call('renderAll'); a.call('initSectionRail');
  a.context.inferredPlayerProfile = () => null;
  a.context.knownAccounts = () => [];
  a.context.IDENTITY_KEY = 'identity:v1';
  const toasts = [];
  a.context.__toasts = toasts;
  a.replace('toast', (message) => toasts.push(message));
  const hidden = (key) => a.context.document.querySelector(`.mod[data-mod="${key}"]`).hidden;
  return { a, toasts, hidden };
}

// A stand-in for the lazily loaded workspace: just the life cycle analysis.js relies on.
function stubWorkspace(a, log) {
  a.context.loadProfileStory = async () => ({ StoryWorkspace: class {
    constructor(options) { this.o = options; this.closed = false; log.push('new'); }
    async open() {}
    close(how = {}) { this.closed = true; log.push(how.handoff ? 'handoff' : 'close'); this.o.onClose(); }
    refreshLanguage() {}
  } });
}

test('leaving Playstyle does not bring back the modules that are switched off', (t) => {
  const { a, hidden } = page(t);
  a.state.settings.evalView = 'bar';
  a.call('renderGraph');
  assert.equal(hidden('graph'), true);
  assert.equal(hidden('coach'), true);
  a.call('selectSection', 'playstyle');
  a.call('selectSection', 'review');
  assert.equal(hidden('graph'), true, 'graph stays off');
  assert.equal(hidden('coach'), true, 'coach stays off');
  assert.equal(hidden('moves'), false);
});

test('a render during Playstyle does not put the graph back on top of it', (t) => {
  const { a, hidden } = page(t);
  a.state.settings.evalView = 'both';
  a.call('selectSection', 'playstyle');
  a.call('renderGraph');   // a running review repaints as evaluations arrive
  assert.equal(hidden('graph'), true);
  a.call('selectSection', 'review');
  assert.equal(hidden('graph'), false);
});

test('a refused or failed profile leaves the review panels on screen', async (t) => {
  const { a, hidden, toasts } = page(t);
  a.state.practice = { rolling: true };
  a.call('selectSection', 'profile');
  await settle();
  assert.equal(hidden('moves'), false);
  assert.match(toasts[0], /practice move/);
  a.state.practice = null;
  a.context.console = { warn() {}, log() {} };
  a.context.loadProfileStory = async () => { throw Error('offline'); };
  a.call('selectSection', 'profile');
  await settle();
  assert.equal(hidden('moves'), false);
  assert.match(toasts.at(-1), /could not load/);
});

test('choosing another section closes the open profile', async (t) => {
  const { a, hidden } = page(t);
  const log = [];
  stubWorkspace(a, log);
  a.call('selectSection', 'profile');
  await settle(); await settle();
  assert.equal(a.run('profileOwnsBoard()'), true);
  a.call('selectSection', 'review');
  assert.deepEqual(log, ['new', 'handoff']);
  assert.equal(a.run('profileOwnsBoard()'), false);
  assert.equal(a.run('currentSection()'), 'review');
  assert.equal(hidden('moves'), false);
});

test('a profile still loading is dropped when the user picks another section', async (t) => {
  const { a } = page(t);
  const log = [];
  stubWorkspace(a, log);
  a.call('selectSection', 'profile');
  a.call('selectSection', 'review');
  await settle(); await settle();
  assert.deepEqual(log, []);
});

test('the profile hint arrow follows the profile board, not the review board', (t) => {
  const { a } = page(t);
  a.state.flipped = false;
  const paths = (flipped) => [...a.call('profileBestArrow', 'e2', 'e4', flipped).querySelectorAll('*'),
    a.call('profileBestArrow', 'e2', 'e4', flipped)].map((n) => n.getAttribute('d') || n.getAttribute('points') || '').join('|');
  assert.notEqual(paths(true), paths(false));
  a.state.flipped = true;
  const onFlippedReview = paths(false);
  a.state.flipped = false;
  assert.equal(onFlippedReview, paths(false));
});
