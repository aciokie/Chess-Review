// The ported scored-badge art (upstream, 2026-12-22): lib/category-badges.js + lib/badge-enamel.js
// are upstream's files verbatim; lib/move-grades.js grew the upstream badge layer (BADGE_APPEARANCES
// / BADGE_FONTS / gradeSvg) around the fork's own grade config. Locked here: the symbol rules,
// the three appearances, the fork-only `forced` category (upstream has none — the enamel palette
// has no forced entry and gradeSvg must fall back instead of throwing), escaping, and the coach
// panel integration (the disc replaces the old .ip-grade pill; the static icon stays).
import test from 'node:test';
import assert from 'node:assert/strict';
import { CATEGORY_SYMBOLS, CATEGORY_SYMBOL_OPTIONS, categoryBadgeSymbol, cleanBadgeSymbols } from '../lib/category-badges.js';
import { ENAMEL_PALETTE, enamelBadgeDisc } from '../lib/badge-enamel.js';
import { gradeSvg, gradeLabel, BADGE_APPEARANCES, BADGE_FONTS, MOVE_GRADE_CONFIG } from '../lib/move-grades.js';
import { app, loadGame } from './helpers/app.mjs';

test('category symbols: per-category menus, defaults and sanitising', () => {
  // Every listed symbol exists, and every category's default is the numbers mark.
  for (const [category, symbols] of Object.entries(CATEGORY_SYMBOL_OPTIONS)) {
    assert.ok(symbols.length > 0, category);
    for (const symbol of symbols) assert.ok(CATEGORY_SYMBOLS[symbol], `${category}:${symbol}`);
    if (category !== 'book') assert.equal(categoryBadgeSymbol(category, {}), 'numbers', category);
  }
  // Book is the exception by design: its default mark IS the book emblem (cleanBadgeSymbols
  // even filters a redundant book/book override as empty).
  assert.equal(categoryBadgeSymbol('book', {}), 'book');
  // A valid override wins; anything else falls back.
  assert.equal(categoryBadgeSymbol('brilliant', { badgeSymbols: { brilliant: 'flame' } }), 'flame');
  assert.equal(categoryBadgeSymbol('brilliant', { badgeSymbols: { brilliant: 'crown' } }), 'numbers', 'cross-category symbol rejected');
  assert.equal(categoryBadgeSymbol('nonsense', { badgeSymbols: { nonsense: 'flame' } }), 'numbers');
  // cleanBadgeSymbols keeps only valid entries (and never the redundant book/book).
  const cleaned = cleanBadgeSymbols({ brilliant: 'flame', great: 'not-a-symbol', book: 'book', miss: 'target' });
  assert.deepEqual(cleaned, { brilliant: 'flame', miss: 'target' });
  assert.deepEqual(cleanBadgeSymbols(null), {});
  assert.deepEqual(cleanBadgeSymbols([]), {});
});

test('enamel palette covers every grade category except the fork-only forced', () => {
  for (const category of Object.keys(MOVE_GRADE_CONFIG)) {
    if (category === 'forced') continue; // upstream data, verbatim: no forced entry (gradeSvg guards)
    assert.ok(ENAMEL_PALETTE[category], category);
    assert.ok(enamelBadgeDisc(category).includes('circle'), category);
  }
});

test('gradeSvg: solid disc with the grade numeral, aria-labelled', () => {
  const svg = gradeSvg('mistake', 2.5, 'Mistake');
  assert.ok(svg.startsWith('<svg'), 'a full svg document');
  assert.ok(svg.includes(`fill="${MOVE_GRADE_CONFIG.mistake.color}"`), 'the category colour');
  assert.ok(svg.includes('>2.5</text>'), 'one-decimal numeral');
  assert.ok(svg.includes('aria-label="Mistake, score 2.5"'), 'the accessible label');
  assert.equal(gradeSvg('nonsense', 5, 'Nope'), '', 'unknown category renders nothing');
});

test('gradeSvg: the fork-only forced category grades and renders like its own colour', () => {
  const svg = gradeSvg('forced', 9, 'Forced');
  assert.ok(svg.includes(`fill="${MOVE_GRADE_CONFIG.forced.color}"`), 'the forced colour');
  assert.ok(svg.includes('>9.0</text>'), 'forced shows its fixed grade');
  // No enamel entry upstream — the guard must fall back to the solid disc, not throw.
  assert.doesNotThrow(() => gradeSvg('forced', 9, 'Forced', false, { badgeAppearance: 'enamel' }));
  assert.ok(gradeSvg('forced', 9, 'Forced', false, { badgeAppearance: 'enamel' }).includes(MOVE_GRADE_CONFIG.forced.color),
    'forced enamel falls back to solid');
  // ink-mineral has the fork's own tint entry.
  assert.doesNotThrow(() => gradeSvg('forced', 9, 'Forced', false, { badgeAppearance: 'ink-mineral' }));
});

test('gradeSvg: book renders its emblem, symbols override numerals, names escape', () => {
  const book = gradeSvg('book', null, 'Book move');
  assert.ok(book.includes('data-symbol') || book.includes(CATEGORY_SYMBOLS.book.svg), 'the book emblem');
  assert.ok(book.includes('aria-label="Book move"'), 'book has no score in its label');
  const marked = gradeSvg('brilliant', 10, 'Brilliant', false, { badgeSymbols: { brilliant: 'flame' } });
  assert.ok(marked.includes('data-symbol="flame"'), 'the chosen emblem replaces the numeral');
  assert.ok(!marked.includes('grade-numeral'), 'no numeral beside an emblem');
  const nasty = gradeSvg('blunder', 1, '<script>alert(1)</script>');
  assert.ok(!nasty.includes('<script>'), 'the name is escaped into the aria-label');
  assert.ok(nasty.includes('&lt;script&gt;'));
});

test('gradeSvg: every appearance and font option renders without throwing', () => {
  for (const appearance of Object.keys(BADGE_APPEARANCES)) {
    for (const font of Object.keys(BADGE_FONTS)) {
      for (const category of Object.keys(MOVE_GRADE_CONFIG)) {
        const svg = gradeSvg(category, 4.2, 'Category', false, { badgeAppearance: appearance, badgeFont: font });
        if (category === 'book') assert.ok(svg.includes('svg'), 'book still renders');
        else assert.ok(svg.startsWith('<svg'), `${category}/${appearance}/${font}`);
      }
    }
  }
  // An unknown font id falls back to Space Mono rather than emitting a bogus family.
  assert.ok(gradeSvg('best', 9, 'Best', false, { badgeFont: 'comic-sans' }).includes('Badge Space Mono'));
});

test('gradeLabel: symbols replace the score wording; example shows the range', () => {
  assert.equal(gradeLabel('great', 9.7, 'Great move'), 'Great move, score 9.7');
  assert.equal(gradeLabel('great', 9.7, 'Great move', false, { badgeSymbols: { great: 'bolt' } }), 'Great move');
  assert.equal(gradeLabel('great', null, 'Great move', true), 'Great move, score range 9.5 to 9.9');
  assert.equal(gradeLabel('book', null, 'Book move'), 'Book move');
});

test('the coach panel head carries the disc and keeps the static icon', t => {
  const a = app(t);
  loadGame(a, '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *');
  a.call('computeDerived');
  // Find a classified, graded ply (not book, not null grade).
  let ply = -1;
  for (let i = 1; i < a.state.classif.length; i++) {
    if (a.state.classif[i] && Number.isFinite(a.state.moveGrades?.[i])) { ply = i; break; }
  }
  assert.ok(ply > 0, 'the test game classifies at least one move');
  a.state.idx = ply;
  const body = a.call('renderMoveComment');
  const head = body.querySelector('.ip-head');
  assert.ok(head.querySelector('.ip-grade-badge svg'), 'the scored disc renders');
  assert.ok(head.querySelector('.ip-badge'), 'the static category icon stays');
  assert.ok(!head.querySelector('.ip-grade'), 'the old plain pill is gone');
  const cls = a.state.classif[ply];
  const svg = head.querySelector('.ip-grade-badge svg');
  assert.ok(svg.outerHTML.includes(MOVE_GRADE_CONFIG[cls].color), 'the disc uses the category colour');
});