// The popup's interface-language slice: the picker, the stored `language` key (its own key, never
// inside `settings`), and the real translation engine (createWorkspaceLocalization + the real
// catalog) rendering the real popup.html/popup.js in JSDOM. Everything asserts through the DOM
// and storage.local exactly the way a click would — popup.js has no exports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { popup, game } from './helpers/popup.mjs';
import { LANGUAGE_STORAGE_KEY, LANGUAGES } from '../lib/i18n/languages.js';

const FR = {
  analyze: 'Analyser cette partie',
  live: 'Plateau live',
  manualSetup: 'Import manuel',
  usernamePlaceholder: 'Nom d’utilisateur Chess.com',
  save: 'Enregistrer',
  recentGames: 'Parties récentes',
  oneGameLoaded: 'Seule partie chargée. Clique dessus pour l’analyser.',
  win: 'Victoire',
};

test('a stored language renders the popup in that language, attributes included', async t => {
  const p = await popup(t, { storage: { [LANGUAGE_STORAGE_KEY]: 'fr' } });
  await p.flush(() => p.$('analyzeCurrent').textContent === FR.analyze);
  assert.equal(p.$('analyzeCurrent').textContent, FR.analyze);
  assert.equal(p.$('liveMode').textContent, FR.live);
  assert.equal(p.$('progressMode').textContent, 'Ma progression');
  assert.equal(p.$('saveUser').textContent, FR.save);
  assert.equal(p.$('analyzeManual').textContent, 'Analyser le texte collé');
  assert.equal(p.$('username').getAttribute('placeholder'), FR.usernamePlaceholder);
  assert.equal(p.$('recentSaved').getAttribute('aria-label'), 'Noms d’utilisateur déjà consultés');
  const summaries = [...p.document.querySelectorAll('details > summary')].map(node => node.textContent.trim());
  assert.ok(summaries.includes(FR.manualSetup), `manual summary translated: ${JSON.stringify(summaries)}`);
  assert.ok(summaries.includes(FR.recentGames), `recent summary translated: ${JSON.stringify(summaries)}`);
  assert.equal(p.$('languagePicker').value, 'fr');
  assert.equal(p.document.documentElement.lang, 'fr');
  assert.equal(p.$('languageFlag').getAttribute('src'), 'flags/FR.svg');
});

test('the picker lists every language, English is the default, and choosing one stores + re-renders at once', async t => {
  const p = await popup(t, {});
  await p.flush(() => p.$('languagePicker').options.length === LANGUAGES.length);
  assert.deepEqual([...p.$('languagePicker').options].map(option => option.value), LANGUAGES.map(lang => lang.id));
  // Native names identify the language and are never translated (the row is translate="no").
  assert.deepEqual([...p.$('languagePicker').options].map(option => option.textContent), LANGUAGES.map(lang => lang.nativeName));
  assert.equal(p.$('analyzeCurrent').textContent, 'Analyze this game');
  assert.equal(p.$('languagePicker').value, 'en');
  const picker = p.$('languagePicker');
  picker.value = 'de';
  picker.dispatchEvent(new p.win.Event('change', { bubbles: true }));
  await p.flush(() => p.$('liveMode').textContent === 'Live-Brett');
  assert.equal(p.$('liveMode').textContent, 'Live-Brett');
  assert.equal(p.store[LANGUAGE_STORAGE_KEY], 'de', 'the choice is stored under its own key');
  assert.equal(p.$('languageFlag').getAttribute('src'), 'flags/DE.svg');
});

test('an unknown stored language leaves the popup in English', async t => {
  const p = await popup(t, { storage: { [LANGUAGE_STORAGE_KEY]: 'xx' } });
  await p.flush(() => p.$('languagePicker').options.length === LANGUAGES.length);
  await p.flush(() => false, 50); // give a failed load its turns; nothing may change
  assert.equal(p.$('analyzeCurrent').textContent, 'Analyze this game');
  assert.equal(p.$('languagePicker').value, 'en');
});

test('a language change from another context re-renders this popup', async t => {
  const p = await popup(t, {});
  await p.flush(() => p.$('languagePicker').options.length === LANGUAGES.length);
  p.fireStorageChanges({ [LANGUAGE_STORAGE_KEY]: 'es' });
  await p.flush(() => p.$('liveMode').textContent === 'Partida en vivo');
  assert.equal(p.$('liveMode').textContent, 'Partida en vivo');
  assert.equal(p.$('analyzeCurrent').textContent, 'Analizar esta partida');
});

test('the partial-load status pluralizes a single game (regression: it said "1 games loaded")', async t => {
  const p = await popup(t, {
    storage: { [LANGUAGE_STORAGE_KEY]: 'en' },
    pager: { games: [game({ source: 'lichess', result: '1-0', white: 'ana', black: 'bob' })], done: false },
  });
  await p.flush(() => p.$('analyzeCurrent').textContent === 'Analyze this game');
  await p.pickUser('ana');
  await p.flush(() => p.$('recentStatus').textContent.includes('game') && p.$('recentStatus').textContent.includes('loaded'));
  assert.equal(p.$('recentStatus').textContent, '1 game loaded. Click one to review it.');
});

test('fetched game rows translate through catalog templates (pluralization is source-driven)', async t => {
  const p = await popup(t, {
    storage: { [LANGUAGE_STORAGE_KEY]: 'fr' },
    // white/black carry the players so describeEntry can decide whose result the badge shows.
    pager: { games: [game({ source: 'lichess', result: '1-0', white: 'ana', black: 'bob' })], done: true },
  });
  await p.flush(() => p.$('analyzeCurrent').textContent === FR.analyze);
  await p.pickUser('ana');
  await p.flush(() => p.$('recentStatus').textContent === FR.oneGameLoaded);
  assert.equal(p.$('recentStatus').textContent, FR.oneGameLoaded);
  const badge = p.$('recentList').querySelector('.badge');
  assert.equal(badge.textContent, FR.win, 'the result badge comes from the catalog row');
});