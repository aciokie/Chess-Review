// The coach-panel badge settings UI (ported from upstream's badge-settings block, 2026-12-22):
// the three keys (badgeAppearance / badgeFont / badgeSymbols), their load-time migration, the
// Review & Coach section that edits them, and the promise the whole slice makes — the coach
// panel's disc follows the settings, every other badge surface keeps its static icon.
import test from 'node:test';
import assert from 'node:assert/strict';
import { app, loadGame } from './helpers/app.mjs';
import { CATEGORY_SYMBOL_OPTIONS } from '../lib/category-badges.js';

test('migrateBadgeSettings validates the three keys at load', t => {
  const a = app(t);
  const saved = { badgeAppearance: 'sparkly', badgeFont: 'comic-sans',
    badgeSymbols: { brilliant: 'flame', great: 'nope', book: 'book', miss: 'target' } };
  a.call('migrateBadgeSettings', saved);
  assert.equal(saved.badgeAppearance, 'solid');
  assert.equal(saved.badgeFont, 'spacemono');
  // great/'nope' is not a great emblem and book/'book' is the redundant default: both drop.
  assert.deepEqual(saved.badgeSymbols, { brilliant: 'flame', miss: 'target' });
  const fresh = {};
  a.call('migrateBadgeSettings', fresh);
  assert.deepEqual(fresh, { badgeAppearance: 'solid', badgeFont: 'spacemono', badgeSymbols: {}, checkmateBadge: 'rounded', reviewMode: 'normal' });
});

test('the Review & Coach category carries the coach-badge section', t => {
  const a = app(t);
  const panel = a.call('reviewSettings');
  const text = panel.textContent;
  assert.ok(text.includes('Coach panel badge'), 'section title present');
  assert.ok(text.includes('Ink & mineral'), 'appearance seg shows the friendly labels');
  assert.ok(text.includes('Number notation (default)'), 'symbol picker options present');
  // One preview cell and one picker row per category (QUALITY_ORDER = 11).
  assert.equal(panel.querySelectorAll('.badge-category-preview').length, 11);
  assert.equal(panel.querySelectorAll('.badge-symbol-row').length, 11);
  // The font picker shows while any category uses numerals (all but none do by default).
  assert.ok(panel.querySelector('.badge-font-dropdown'), 'number font picker present');
  // Every preview cell renders a disc.
  for (const cell of panel.querySelectorAll('.badge-preview-item')) {
    assert.ok(cell.querySelector('svg'), 'preview cell has an svg');
  }
});

test('setCategoryBadgeSymbol stores only valid overrides', async t => {
  const a = app(t);
  loadGame(a, '1. e4 e5 2. g4 *');
  a.call('buildUI'); // setSetting -> renderReview needs the review panel mounted
  await a.call('setSetting', 'badgeSymbols', { brilliant: 'flame' });
  // structuredClone: the stored objects are built inside the vm context (a different realm),
  // and deepStrictEqual refuses to compare across realms even when the structure matches.
  await a.call('setCategoryBadgeSymbol', 'great', 'key');
  assert.deepEqual(structuredClone(a.state.settings.badgeSymbols), { brilliant: 'flame', great: 'key' });
  // A symbol the category does not offer is refused — the override disappears, nothing else changes.
  await a.call('setCategoryBadgeSymbol', 'great', 'crown');
  assert.deepEqual(structuredClone(a.state.settings.badgeSymbols), { brilliant: 'flame' });
  // book: a real alternative sticks; the redundant book/book removes the override.
  await a.call('setCategoryBadgeSymbol', 'book', 'scroll');
  assert.equal(a.state.settings.badgeSymbols.book, 'scroll');
  await a.call('setCategoryBadgeSymbol', 'book', 'book');
  assert.equal(a.state.settings.badgeSymbols.book, undefined);
  // The fork-only forced category has no emblems upstream — the setter refuses it outright.
  await a.call('setCategoryBadgeSymbol', 'forced', 'flame');
  assert.equal(a.state.settings.badgeSymbols.forced, undefined);
});

test('the coach disc follows the badge settings; nothing else changes', t => {
  const a = app(t);
  loadGame(a, '1. e4 e5 2. g4 *');
  a.call('computeDerived');
  let ply = -1;
  for (let i = 1; i < a.state.classif.length; i++) {
    if (a.state.classif[i] && Number.isFinite(a.state.moveGrades?.[i])) { ply = i; break; }
  }
  assert.ok(ply > 0, 'the test game classifies a graded move');
  a.state.idx = ply;
  const cls = a.state.classif[ply];
  const head = () => a.call('renderMoveComment').querySelector('.ip-head');

  a.state.settings.badgeFont = 'lato';
  assert.ok(head().querySelector('.ip-grade-badge svg').innerHTML.includes('Badge Lato'), 'the numeral font follows');

  a.state.settings.badgeFont = 'spacemono';
  a.state.settings.badgeAppearance = 'enamel';
  const enamel = head().querySelector('.ip-grade-badge svg');
  assert.ok(enamel.innerHTML.includes('r="46"') && enamel.innerHTML.includes('stroke-width="7"'), 'the enamel disc follows');

  a.state.settings.badgeAppearance = 'solid';
  const options = CATEGORY_SYMBOL_OPTIONS[cls];
  assert.ok(options?.length, 'the classified category offers emblems');
  a.state.settings.badgeSymbols = { [cls]: options[0] };
  const marked = head().querySelector('.ip-grade-badge svg');
  assert.ok(marked.innerHTML.includes(`data-symbol="${options[0]}"`), 'the emblem replaces the numeral');
  assert.ok(!marked.innerHTML.includes('grade-numeral'), 'no numeral beside an emblem');

  // The static icon is untouched by all of it.
  assert.ok(head().querySelector('.ip-badge'), 'the static category icon stays');
});