// The interface-translation core (lib/i18n/index.js, ported from upstream with two fork
// adaptations: the not-yet-ported per-language settings catalogs load optionally, and the
// engine-explanation phrasebooks resolve to null). These lock the contract the whole popup
// slice relies on: English is built in and never goes through a catalog, a missing or broken
// catalog can never affect English, and every uncovered string falls back to its English source.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createTranslator, loadLanguage, fillPlaceholders, isLanguageLoaded } from '../lib/i18n/index.js';
import { DEFAULT_LANGUAGE, LANGUAGE_STORAGE_KEY, LANGUAGES, WORKSPACE_LANGUAGES } from '../lib/i18n/languages.js';

test('English is built in and never translates', () => {
  const en = createTranslator(DEFAULT_LANGUAGE);
  assert.equal(en.hasWorkspace, false);
  assert.equal(en.text('Analyze this game'), 'Analyze this game');
  assert.equal(en.workspace('Live board'), 'Live board');
  assert.equal(en.language, 'en');
  assert.equal(LANGUAGE_STORAGE_KEY, 'language', 'the choice lives under its own storage key');
  assert.equal(LANGUAGES.length, 16);
  assert.equal(WORKSPACE_LANGUAGES.length, 15, 'every non-English language has a workspace column');
});

test('loadLanguage resolves a real catalog; unknown languages stay false', async () => {
  assert.equal(await loadLanguage('fr'), true);
  assert.equal(isLanguageLoaded('fr'), true);
  assert.equal(await loadLanguage('xx'), false);
  assert.equal(isLanguageLoaded('xx'), false);
});

test('a broken catalog import leaves the language unloaded instead of crashing', async () => {
  const warn = console.warn;
  let warned = '';
  console.warn = (...args) => { warned += String(args[0]); };
  try {
    assert.equal(await loadLanguage('da', () => Promise.reject(new Error('synthetic failure'))), false);
    assert.equal(isLanguageLoaded('da'), false);
  } finally {
    console.warn = warn;
  }
  assert.match(warned, /could not be loaded/);
  // The failure is not cached: the real load still works afterwards.
  assert.equal(await loadLanguage('da'), true);
});

test('workspace() translates exact rows, templates and preserves surrounding whitespace', async () => {
  assert.equal(await loadLanguage('fr'), true);
  const fr = createTranslator('fr');
  assert.equal(fr.hasWorkspace, true);
  assert.equal(fr.workspace('Analyze this game'), 'Analyser cette partie');
  assert.equal(fr.workspace('Live board'), 'Plateau live');
  assert.equal(fr.workspace('  Live board  '), '  Plateau live  ');
  assert.equal(fr.workspace("Fetching ana's games from Lichess …"), 'Récupération des parties de ana depuis Lichess…');
  assert.equal(fr.workspace('All 5 games loaded. Click one to review it.'),
    'Les 5 parties sont toutes chargées. Clique-en une pour l’analyser.');
  assert.equal(fr.workspace('All 1 game loaded. Click one to review it.'),
    'Seule partie chargée. Clique dessus pour l’analyser.');
  // Uncovered text stays English — the fallback that makes partial coverage safe.
  assert.equal(fr.workspace('Some string the catalog never had'), 'Some string the catalog never had');
  assert.equal(fr.workspace('12345'), '12345');
  // The settings catalogs were ported 2026-12-22: text() resolves real translations, and a row
  // no catalog covers still falls back to its English source.
  assert.equal(fr.text('Reset layout'), 'Réinitialiser la disposition');
  assert.equal(fr.text('Some string no catalog ever had'), 'Some string no catalog ever had');
});

test('the engine-explanation phrasebooks load with the catalog (English stays null)', async () => {
  assert.equal(createTranslator('en').explanations, null, 'English is the built-in source');
  assert.equal(await loadLanguage('de'), true);
  const de = createTranslator('de');
  assert.ok(de.explanations, 'the German phrasebook loaded');
  assert.equal(typeof de.explanations.label, 'function', 'the phrasebook exposes the label selector explainMove uses');
  assert.ok(de.explanations.m && typeof de.explanations.m === 'object', 'and its phrase map');
  assert.equal(typeof de.explanations.say, 'function', 'the phrase map and say() are the explanation surface');
});

test('explainMove words its output in the phrasebook language', async () => {
  const { explainMove } = await import('../lib/move-explanation.js');
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const afterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const input = {
    beforeFen: start, afterFen: afterE4, category: 'best', earlierFens: [], viewerSide: null,
    beforeScore: { cp: 20 }, afterScore: { cp: 30 }, beforePv: null, afterPv: null,
  };
  const english = explainMove(input);
  const de = createTranslator('de');
  const german = explainMove({ ...input, language: de.explanations });
  assert.ok(english?.summary, 'the English explanation renders');
  assert.ok(german?.summary, 'the German explanation renders');
  assert.notEqual(english.summary, german.summary, 'the phrasebook changes the wording');
});

test('an unloaded language gives the English translator', async () => {
  // 'pt-BR' was never loaded in this process; createTranslator must fall back, not throw.
  const translator = createTranslator('pt-BR');
  assert.equal(translator.language, 'en');
  assert.equal(translator.workspace('Live board'), 'Live board');
});

test('fillPlaceholders inserts by index and keeps missing arguments literal', () => {
  assert.equal(fillPlaceholders('a {0} b', ['x']), 'a x b');
  assert.equal(fillPlaceholders('{1} {0}', ['first', 'second']), 'second first');
  assert.equal(fillPlaceholders('no args {0}', []), 'no args {0}');
});

test('move-grade names are never catalog rows (they must match the review badges)', () => {
  const content = fs.readFileSync(new URL('../lib/i18n/workspace-messages.js', import.meta.url), 'utf8');
  const sources = new Set(content.split(/\r?\n/)
    .filter(line => line && !line.startsWith('#') && !line.startsWith('`'))
    .map(line => line.split('|')[0]));
  for (const grade of ['Brilliant', 'Great', 'Best', 'Excellent', 'Good', 'Book', 'Inaccuracy', 'Mistake', 'Miss', 'Blunder']) {
    assert.equal(sources.has(grade), false, `"${grade}" must stay an untranslated badge name`);
  }
});

test('every catalog row is a 16-column line with a non-empty English source', () => {
  const content = fs.readFileSync(new URL('../lib/i18n/workspace-messages.js', import.meta.url), 'utf8');
  const template = content.slice(content.indexOf('String.raw`') + 'String.raw`'.length, content.lastIndexOf('\n`;'));
  let rows = 0;
  for (const line of template.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const fields = line.split('|');
    assert.equal(fields.length, 16, `row has ${fields.length} columns: ${line.slice(0, 60)}`);
    assert.ok(fields[0].trim(), 'row has an empty English source');
    rows++;
  }
  assert.ok(rows > 1000, `expected the full catalog, saw ${rows} rows`);
});

test('no duplicate English sources — the parser is last-wins, so a duplicate silently kills a translation', () => {
  const content = fs.readFileSync(new URL('../lib/i18n/workspace-messages.js', import.meta.url), 'utf8');
  const template = content.slice(content.indexOf('String.raw`') + 'String.raw`'.length, content.lastIndexOf('\n`;'));
  const seen = new Set();
  const dupes = [];
  template.split(/\r?\n/).forEach((line, i) => {
    if (!line || line.startsWith('#') || line.startsWith('`')) return;
    const source = line.split('|')[0];
    if (seen.has(source)) dupes.push(`line ${i}: ${JSON.stringify(source.slice(0, 60))}`);
    else seen.add(source);
  });
  assert.deepEqual(dupes, [], 'duplicate catalog sources (the later row wins, the earlier translation is dead): ' + dupes.join('; '));
});

test('font NAMES are never catalog rows (proper nouns — a row would rename the font in the badge picker)', async () => {
  const { BADGE_FONTS } = await import('../lib/move-grades.js');
  const content = fs.readFileSync(new URL('../lib/i18n/workspace-messages.js', import.meta.url), 'utf8');
  const template = content.slice(content.indexOf('String.raw`') + 'String.raw`'.length, content.lastIndexOf('\n`;'));
  const rowSources = new Set(template.split(/\r?\n/)
    .filter(line => line && !line.startsWith('#') && !line.startsWith('`'))
    .map(line => line.split('|')[0]));
  for (const font of Object.values(BADGE_FONTS)) {
    assert.equal(rowSources.has(font.name), false,
      `font name "${font.name}" must stay an untranslated proper noun (it renders in the badge number-font picker)`);
  }
});