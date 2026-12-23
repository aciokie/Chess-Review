// The interface-language wiring (upstream's, ported 2026-12-22): the top-bar flag beside
// Settings, in-place switching, the storage follow from the popup's picker, and the startup
// load. The catalogs themselves are locked by tests/i18n.test.mjs; this suite covers the
// analysis-page wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { app, loadGame } from './helpers/app.mjs';

function built(t, pgn = '1. e4 e5 2. Nf3 Nc6 *') {
  const a = app(t);
  loadGame(a, pgn);
  a.call('computeDerived');
  a.call('buildUI');
  a.call('renderAll');
  return a;
}

const flagOf = (a, id) => a.context.LANGUAGES.find(language => language.id === id).flag;

test('the top bar carries the language flag beside Settings', t => {
  const a = built(t);
  const doc = a.dom.window.document;
  const toggle = doc.querySelector('[data-language-toggle]');
  assert.ok(toggle, 'the flag toggle exists');
  assert.equal(toggle.querySelector('img').getAttribute('src'), 'flags/' + flagOf(a, 'en') + '.svg');
  assert.match(toggle.getAttribute('aria-label'), /Language: English/);
  // It sits right after the Settings gear in the top-bar cluster.
  const gear = doc.querySelector('.icon-btn[aria-label="Settings"]');
  assert.equal(gear?.nextElementSibling, toggle);
});

test('loadUiLanguage switches in place and updates the flag', async t => {
  const a = built(t);
  const doc = a.dom.window.document;
  assert.equal(a.run('i18n.language'), 'en');
  assert.equal(await a.call('loadUiLanguage', 'de'), true);
  assert.equal(a.run('i18n.language'), 'de');
  const toggle = doc.querySelector('[data-language-toggle]');
  assert.equal(toggle.querySelector('img').getAttribute('src'), 'flags/' + flagOf(a, 'de') + '.svg');
  // The German catalog's title is "Sprache"; the native name stays "Deutsch".
  assert.match(toggle.getAttribute('aria-label'), /Sprache: Deutsch/);
  // The workspace localization engine is mounted for non-English languages.
  assert.ok(a.run('workspaceLocalization'), 'the DOM translator is mounted');
  // An unknown language is refused — and the fail-safe lands on English rather than a stuck
  // half-loaded state (upstream's loadUiLanguage applies the default when a catalog cannot
  // load). The guarded choice path never moves the UI at all.
  assert.equal(await a.call('loadUiLanguage', 'zz'), false);
  assert.equal(a.run('i18n.language'), 'en');
  assert.equal(await a.call('chooseUiLanguage', 'zz'), false);
  assert.equal(a.run('i18n.language'), 'en');
});

test('chooseUiLanguage saves under its own key and the storage follow applies it', async t => {
  const a = built(t);
  assert.equal(await a.call('chooseUiLanguage', 'fr'), true);
  assert.equal(a.store.language, 'fr', 'the choice lives under its own key, never inside settings');
  assert.equal(a.run('i18n.language'), 'fr');
  assert.equal(await a.call('chooseUiLanguage', 'nope'), false);
  assert.equal(a.store.language, 'fr', 'a refused choice writes nothing');
  // The popup (or another tab) writes the same key: languageStorageChanged follows it.
  await a.call('languageStorageChanged', { language: { newValue: 'es' } }, 'local');
  assert.equal(a.run('i18n.language'), 'es');
  // Non-local areas and junk values are ignored.
  await a.call('languageStorageChanged', { language: { newValue: 'de' } }, 'session');
  assert.equal(a.run('i18n.language'), 'es');
  await a.call('languageStorageChanged', { language: { newValue: 'klingon' } }, 'local');
  assert.equal(a.run('i18n.language'), 'es');
});

test('the language menu opens under the flag, Escape closes it, nav keys close it and continue', async t => {
  const a = built(t);
  const doc = a.dom.window.document;
  doc.querySelector('[data-language-toggle]').click();
  const menu = doc.querySelector('.lang-menu');
  assert.ok(menu, 'the menu is in the document');
  assert.equal(menu.querySelectorAll('.lang-option').length, a.context.LANGUAGES.length);
  assert.equal(menu.querySelector('[aria-checked="true"]').dataset.language, 'en');
  assert.equal(doc.querySelector('[data-language-toggle]').getAttribute('aria-expanded'), 'true');
  // Escape closes the menu (dispatched for real, so the global keydown hook is what runs —
  // a bare `escape` identifier inside a.run() would resolve to the global escape() function).
  doc.dispatchEvent(new a.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(doc.querySelector('.lang-menu'), null);
  assert.equal(doc.querySelector('[data-language-toggle]').getAttribute('aria-expanded'), 'false');
  // A navigation key closes the menu too (the key itself then navigates, as designed).
  doc.querySelector('[data-language-toggle]').click();
  assert.ok(doc.querySelector('.lang-menu'));
  doc.dispatchEvent(new a.dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  assert.equal(doc.querySelector('.lang-menu'), null);
  // Choosing a language closes the menu and keeps the game.
  doc.querySelector('[data-language-toggle]').click();
  doc.querySelector('.lang-option[data-language="it"]').click();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(doc.querySelector('.lang-menu'), null, 'the menu closes after a choice');
  assert.equal(a.store.language, 'it');
  assert.equal(a.state.pgn, '1. e4 e5 2. Nf3 Nc6 *', 'the game stays exactly as it was');
});