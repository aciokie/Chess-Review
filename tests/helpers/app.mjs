import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { Chess } from '../../lib/chess.js';
import { flagCodeForCountryId, countryNameForId } from '../../flags.js';
import { canonicalGameId, analysisCacheKey, simpleHash } from '../../gameid.js';
import { publicGameAccuracy, sf19GameAccuracy, expectedPoints, SF19_OUTCOME } from '../../lib/public-scoring.js';
import { moveGrade, gradeSvg, BADGE_APPEARANCES, BADGE_FONTS } from '../../lib/move-grades.js';
import { CATEGORY_SYMBOLS, CATEGORY_SYMBOL_OPTIONS, categoryBadgeSymbol, cleanBadgeSymbols } from '../../lib/category-badges.js';
import { calibratedReview, scoringEvidenceComplete } from '../../lib/calibrated-review.js';
import { analyseCalibratedPosition } from '../../lib/calibrated-search.js';
import { isSf19Build, SF19_DEPTH } from '../../lib/scoring-builds.js';
import { NATIVE_SCORING_CAPABILITY } from '../../engine/native.js';
import { CHECKMATE_BADGES, checkmateBadgeSvg, matedKingSquare, mateMark } from '../../lib/mate-mark.js';
import { createReviewEffects } from '../../lib/review-effects.js';
import { assertReviewableVariant, gameVariant } from '../../lib/variant.js';
import { createReviewArchive } from '../../lib/review-archive.js';
import { createTranslator, loadLanguage, LANGUAGES, DEFAULT_LANGUAGE, LANGUAGE_STORAGE_KEY, isSupportedLanguage } from '../../lib/i18n/index.js';
import { createWorkspaceLocalization } from '../../lib/i18n/workspace.js';
import { rememberAnalyzedGame, historyGame, inferredPlayer, PLAYER_HISTORY_KEY } from '../../lib/player-history.js';
import { identityForGame } from '../../lib/identity.js';
import { libraryFlip } from '../../lib/library-seat.js';
import { fullHdReferenceLayout, panelScale } from '../../lib/full-hd-layout.js';
import { panelGroupBounds, scalePanelGroup, movePanelGroup } from '../../lib/panel-layout.js';
import { createAccuracyNavigation } from '../../lib/accuracy-navigation.js';
import { createSectionRail } from '../../lib/section-rail.js';
import { computePlaystyleStats } from '../../lib/playstyle.js';
import { phasePerformance, PHASE_PERFORMANCE_BANDS } from '../../lib/phase-performance.js';
import { createOverviewReveal } from '../../lib/overview-reveal.js';
import { createMovePreview } from '../../lib/move-preview.js';
import { PANEL_DESIGNS, panelDesign, normalizePanelDesigns } from '../../lib/panel-designs.js';
import { UI_SETUPS } from '../../lib/ui-setups.js';
import { BUTTON_PREVIEW_VERSION } from '../../lib/button-preview.js';
import { isComparableBuild, scoreText } from '../../lib/engine-comparison.js';
import { createLibraryImport } from '../../lib/library-import.js';
import { trimLibrary } from '../../lib/library-capacity.js';
import { explainMove, explanationPv } from '../../lib/move-explanation.js';
import { gameStatistics, gamePhases } from '../../lib/game-statistics.js';
import { createLibraryStore } from '../../lib/library-store.js';
import { MISTAKE_TRAINING_KEY,collectReviewMistakes,mergeReviewMistakes } from '../../lib/learning/mistake-training.js';

// Execute the real application in a DOM, stubbing only browser/engine boundaries.
// Automatic startup and imports are omitted; production needs no test exports.
const raw = fs.readFileSync(new URL('../../analysis.js', import.meta.url), 'utf8');
const startup = raw.indexOf('(async function main()');
if (startup < 0) throw Error('Application startup marker missing');
const source = raw.slice(0, startup).replace(/^import .*;\r?\n/gm, '');

export function app(t, { url = 'https://extension.test/analysis.html#explore', hardware } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url, pretendToBeVisual: true });
  if (hardware) Object.defineProperties(dom.window.navigator, {
    hardwareConcurrency: { configurable: true, value: hardware.hardwareConcurrency },
    deviceMemory: { configurable: true, value: hardware.deviceMemory },
  });
  const store = {}, writes = [], timers = new Set();
  const browserAPI = {
    runtime: { getURL: p => `https://extension.test/${p}` },
    storage: { local: {
      async get(key) { return typeof key === 'string' ? { [key]: store[key] } : { ...store }; },
      async set(values) { writes.push(structuredClone(values)); Object.assign(store, structuredClone(values)); },
      async remove(key) { for (const k of Array.isArray(key) ? key : [key]) delete store[k]; },
    } },
  };
  const context = vm.createContext({
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    location: dom.window.location, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement,
    innerWidth: dom.window.innerWidth, innerHeight: dom.window.innerHeight,
    DOMParser: dom.window.DOMParser,
    getComputedStyle: dom.window.getComputedStyle, performance, structuredClone,
    URL, TextEncoder, btoa, console, Chess, flagCodeForCountryId, countryNameForId, browserAPI,
    canonicalGameId, analysisCacheKey, simpleHash,
    publicGameAccuracy, sf19GameAccuracy, calibratedReview, scoringEvidenceComplete, analyseCalibratedPosition,
    isSf19Build, SF19_DEPTH, NATIVE_SCORING_CAPABILITY, expectedPoints, SF19_OUTCOME, moveGrade, gradeSvg,
BADGE_APPEARANCES, BADGE_FONTS, CATEGORY_SYMBOLS, CATEGORY_SYMBOL_OPTIONS, categoryBadgeSymbol, cleanBadgeSymbols,
     LIBRARY_LIMIT: 1000, ANALYSIS_CACHE_LIMIT: 1000,
    CHECKMATE_BADGES, checkmateBadgeSvg, matedKingSquare, mateMark, createReviewEffects,
assertReviewableVariant, gameVariant, createReviewArchive,
createTranslator, loadLanguage, LANGUAGES, DEFAULT_LANGUAGE, LANGUAGE_STORAGE_KEY, isSupportedLanguage, createWorkspaceLocalization,
    rememberAnalyzedGame, historyGame, inferredPlayer, PLAYER_HISTORY_KEY, identityForGame, libraryFlip,
    fullHdReferenceLayout, panelScale, panelGroupBounds, scalePanelGroup, movePanelGroup, createAccuracyNavigation,
    createSectionRail,
    computePlaystyleStats, phasePerformance, PHASE_PERFORMANCE_BANDS, createOverviewReveal, createMovePreview,
    PANEL_DESIGNS, panelDesign, normalizePanelDesigns, UI_SETUPS, BUTTON_PREVIEW_VERSION,
    isComparableBuild, scoreText, createLibraryImport, trimLibrary, explainMove, explanationPv, gameStatistics, gamePhases,
     createLibraryStore: options => createLibraryStore({...options, localOnly: true}),
    MISTAKE_TRAINING_KEY,collectReviewMistakes,mergeReviewMistakes,
    Engine: class { constructor() { throw Error('Unexpected real engine'); } },
    fetch: async () => { throw Error('Unexpected network access'); },
    requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    setTimeout(fn, ms) { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); return id; },
    clearTimeout(id) { clearTimeout(id); timers.delete(id); }, setInterval, clearInterval,
  });
  vm.runInContext(source, context, { filename: 'analysis.js' });
  const run = code => vm.runInContext(code, context);
  const state = run('S');
  Object.assign(state.settings, { sound: false, moveAnim: false, coach: '', showThreat: false, engineDepth: 4 });
  run('BOOK = {}; CALIB = { winK: 0.003001472674915567, clsWp: { good: 2, inacc: 5, mistake: 10, blunder: 20 } };');
  const replace = (name, fn) => { context.__replacement = fn; run(`${name} = __replacement`); delete context.__replacement; };
  t.after(() => { for (const id of timers) clearTimeout(id); dom.window.close(); });
  return { run, state, context, dom, store, writes, replace, call: (name, ...args) => run(name)(...args) };
}

export function loadGame(a, pgn, evals) {
  const S = a.state;
  S.pgn = pgn; S.meta = {}; S.headers = {}; S.openingHeader = null;
  S.positions = a.call('buildPositions', pgn); S.total = S.positions.length - 1;
  S.evals = evals || S.positions.map(() => ({ cp: 0 }));
  S.bests = S.positions.map(() => ({ bestmove: 'a1a1', score: { cp: 0 }, lines: [] }));
  S.players = { w: { name: 'White' }, b: { name: 'Black' } };
  S._sacCache = []; S._forcedCache = []; S.analyzing = false; S.progress = S.total;
  return S;
}

export function branch(a, ply = 0, idx = a.state.total - ply) {
  const S = a.state;
  S.analysisMode = true;
  S.variation = { branchIdx: ply, idx,
    positions: S.positions.slice(ply).map((p, i) => ({ ...p, eval: S.evals[ply + i], best: S.bests[ply + i] })),
  };
  return S.variation;
}

export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

export async function settle() { for (let i = 0; i < 12; i++) await Promise.resolve(); }

export function fakeEngine(analyse = async () => ({ score: { cp: 0 }, bestmove: 'e2e4', lines: [] })) {
  return { dead: false, analyse, stop() {}, cancelPending() {}, terminate() { this.dead = true; } };
}
