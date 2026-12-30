// analysis.js — Chess Review analysis page (vanilla port of "Design 2.0").
// Parses the PGN, runs Stockfish through the game and fills every panel with real
// data: eval bar/graph, accuracy, mistake classification, engine lines (MultiPV),
// opening (from the PGN), player/clock/result. Board + 2 piece styles + theme are selectable.

import { Chess } from "./lib/chess.js";
import { Engine } from "./engine/uci.js";
import { CHECKMATE_BADGES, checkmateBadgeSvg, matedKingSquare, mateMark } from "./lib/mate-mark.js";
import { createReviewEffects } from "./lib/review-effects.js";
import { mountLearningAnnouncement } from "./lib/learning-announcement.js";
import { assertReviewableVariant, gameVariant } from "./lib/variant.js";
import { createReviewArchive } from "./lib/review-archive.js";
import { createTranslator, loadLanguage, LANGUAGES, DEFAULT_LANGUAGE, LANGUAGE_STORAGE_KEY, isSupportedLanguage } from "./lib/i18n/index.js";
import { createWorkspaceLocalization } from "./lib/i18n/workspace.js";
// The Player profile is ~1 MB of UI loaded on first use, never on the review startup path.
import { loadProfileStory } from "./lib/profile-loader.js";
import { NativeEngine, nativeMessagingSupported, probeNativeHost, NATIVE_SCORING_CAPABILITY } from "./engine/native.js";
import { flagCodeForCountryId, countryNameForId } from "./flags.js";
import { browserAPI } from "./browser-compat.js";
import { canonicalGameId, analysisCacheKey } from "./gameid.js";
import { publicGameAccuracy, sf19GameAccuracy, expectedPoints, SF19_OUTCOME } from "./lib/public-scoring.js";
import { calibratedReview, scoringEvidenceComplete } from "./lib/calibrated-review.js";
import { analyseCalibratedPosition } from "./lib/calibrated-search.js";
import { isSf19Build, SF19_DEPTH } from "./lib/scoring-builds.js";
import { moveGrade, gradeSvg, BADGE_APPEARANCES, BADGE_FONTS } from "./lib/move-grades.js";
import { CATEGORY_SYMBOLS, CATEGORY_SYMBOL_OPTIONS, categoryBadgeSymbol, cleanBadgeSymbols } from "./lib/category-badges.js";
import { gameStatistics, gamePhases } from "./lib/game-statistics.js";
import { detectMotifs, MOTIF_TYPES } from "./lib/tactical-motifs.js";
import { rememberAnalyzedGame, historyGame, inferredPlayer, inferredPlayerProfile, PLAYER_HISTORY_KEY } from "./lib/player-history.js";
import { identityForGame, knownAccounts, IDENTITY_KEY } from "./lib/identity.js";
import { libraryFlip } from "./lib/library-seat.js";
import { fullHdReferenceLayout, panelScale } from "./lib/full-hd-layout.js";
import { panelGroupBounds, scalePanelGroup, movePanelGroup } from "./lib/panel-layout.js";
import { createAccuracyNavigation } from "./lib/accuracy-navigation.js";
import { createSectionRail, SECTIONS } from "./lib/section-rail.js";
import { computePlaystyleStats, playstylePercent, playstyleAcc, playstyleElo } from "./lib/playstyle.js";
import { phasePerformance } from "./lib/phase-performance.js";
import { createOverviewReveal } from "./lib/overview-reveal.js";
import { createMovePreview } from "./lib/move-preview.js";
import { explainMove, explanationPv } from "./lib/move-explanation.js";
import { compareEngines, scoreText, isComparableBuild } from "./lib/engine-comparison.js";
import { PANEL_DESIGNS, panelDesign, normalizePanelDesigns, migrateModernAccuracyDesign } from "./lib/panel-designs.js";
import { UI_SETUPS } from "./lib/ui-setups.js";
import { BUTTON_PREVIEW_VERSION } from "./lib/button-preview.js";
import { createLibraryImport } from "./lib/library-import.js";
import { LIBRARY_LIMIT } from "./lib/library-capacity.js";
import { createLibraryStore, LIBRARY_REVISION_KEY, ANALYSIS_CACHE_LIMIT } from "./lib/library-store.js";
import { MISTAKE_TRAINING_KEY, collectReviewMistakes, mergeReviewMistakes } from "./lib/learning/mistake-training.js";

// Development-only diagnostics for game identity / cache routing. Silent in production; enable by
// opening the page with ?debug (analysis.html?debug#<job>) or setting globalThis.CHESS_REVIEW_DEBUG.
const DEBUG = (() => {
  try { return /[?&#]debug\b/.test(location.href) || globalThis.CHESS_REVIEW_DEBUG === true; }
  catch { return false; }
})();
function dbg(...args) { if (DEBUG) console.log("[Chess Review]", ...args); }

/* ---------------- Screen-size preview (screen-preview.html) ----------------
   The viewer page renders THIS app in an iframe sized to a chosen screen, so it must show the real
   thing but save nothing. ?viewport-preview=1 therefore swaps storage for a memory copy, seeded
   once from the launch snapshot (the game, layout and preferences the preview was opened from) and
   from the real stored values. Nothing else in the app has to know: every read and write continues
   to go through browserAPI.storage.local. */
const VIEWPORT_PREVIEW = (() => { try { return /[?&]viewport-preview\b/.test(location.search); } catch { return false; } })();
function screenPreviewSnapshot() {
  try { return JSON.parse(window.sessionStorage.getItem("screen-size-preview")) || null; } catch { return null; }
}
// Opened without a snapshot (screen-preview.html directly): a short sample game keeps every panel
// meaningful. Its review runs with whatever settings are stored and is never saved anywhere.
const PREVIEW_SAMPLE = {
  pgn: `[Event "Screen preview"]\n[Site "Preview"]\n[White "Preview White"]\n[Black "Preview Black"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 *`,
  meta: { gameId: "screen-preview", source: "preview" },
};
function previewMemoryStorage(seed = {}) {
  const values = structuredClone(seed);
  return {
    async get(keys = null) {
      if (typeof keys === "string") return { [keys]: values[keys] };
      if (Array.isArray(keys)) return Object.fromEntries(keys.map((key) => [key, values[key]]));
      return structuredClone(values);
    },
    async set(data) { Object.assign(values, structuredClone(data)); },
    async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete values[key]; },
    async clear() { for (const key of Object.keys(values)) delete values[key]; },
  };
}
async function installPreviewStorage() {
  let stored = {};
  try {
    stored = (await browserAPI.storage.local.get(["settings", "username", "layout", "layoutMode", "layoutVersion", "library", PLAYER_HISTORY_KEY])) || {};
  } catch { /* a refused seed just means the preview starts from defaults */ }
  const snapshot = screenPreviewSnapshot();
  const values = { ...stored, ...(snapshot?.preferences || {}) };
  // The preview is about the layout: keep it silent and leave the CPU a single review worker.
  if (values.settings) values.settings = { ...values.settings, sound: false, engineWorkers: 1 };
  try { browserAPI.storage.local = previewMemoryStorage(values); } catch { /* real storage stays if the swap is refused */ }
}

/* ---------------- Opening book ----------------
 * Offline lookup table built from lichess-org/chess-openings (bundled in data/book.json).
 * Key = "epd" (the first 4 FEN fields: board, side, castling, en passant) → either
 * [eco, name] for a named theory position or 0 for "known, but unnamed".
 * Used for true book detection and opening naming in computeDerived(). */
let BOOK = null;
function epdOf(fen) { return fen.split(" ").slice(0, 4).join(" "); }
/** Look up a position in the book. Returns [eco, name] | 0 | undefined (not in book). */
function bookLookup(fen) { return BOOK ? BOOK[epdOf(fen)] : undefined; }
async function loadBook() {
  if (BOOK) return BOOK;
  try {
    const res = await fetch(browserAPI.runtime.getURL("data/book.json"));
    BOOK = (await res.json()).epd || {};
  } catch {
    BOOK = {}; // book missing/unreadable → fall back to pure engine classification
  }
  return BOOK;
}

/* ---------------- Calibration (scoring models) ----------------
 * Two sets of scoring parameters live side by side:
 *
 *  - PUBLIC_CALIB (data/calibration.json): the public, reproducible per-engine models — accuracy,
 *    recorded-rating context and moves-only rating — fitted by tools/calibration. They exist for
 *    Stockfish 18 NNUE (depth 16, Hash 16, Skill 20) and the Stockfish 19 family (depth 22) only, and
 *    drive review accuracy and estimated rating for those builds (see lib/calibrated-review.js).
 *  - CALIB (data/calibration-legacy.json): the earlier tuned win%/aggregation parameters. Builds
 *    without a public model (Stockfish 19 Full, the native build, or a changed depth/hash/skill)
 *    keep using this path, so those reviews behave exactly as before. It is also what move
 *    classification reads. Absent/invalid → the original behaviour, so this is always safe.
 *
 * Categories are annotations; they never change the numerical accuracy or rating. */
let CALIB = null;
let PUBLIC_CALIB = null;
let _calibrationPromise = null;
function validPublicCalibration(data) {
  return data?.schema === "chess-review-public-calibration-v1" && typeof data.version === "string" && !!data.version
    && data.quality?.outcome?.schema === "human-outcome-v1" && Number.isFinite(data.quality.outcome.slopePerPawn) && data.quality.outcome.slopePerPawn > 0
    && data.quality?.choice?.schema === "human-choice-v1" && !!data.quality.candidateVersion
    && data.context?.model?.schema === "fullgame-equivalent-context-v1" && !!data.context.candidateVersion
    && data.context?.sf19?.model?.schema === "fullgame-equivalent-context-v1" && !!data.context.sf19.candidateVersion
    && ["sf18", "sf19"].every(build => data.movesOnly?.[build]?.model && !!data.movesOnly[build].candidateVersion);
}
async function loadJson(path) {
  const response = await fetch(browserAPI.runtime.getURL(path));
  if (!response.ok) throw Error(`${path} failed to load`);
  return response.json();
}
async function loadCalibration() {
  if (CALIB && PUBLIC_CALIB) return CALIB;
  if (!_calibrationPromise) _calibrationPromise = (async () => {
    // Legacy parameters: a failure leaves the original built-in defaults in force.
    try { CALIB = await loadJson("data/calibration-legacy.json"); } catch { CALIB = {}; }
    // Public models: a failure disables the public path (reviews fall back to the legacy scoring).
    try {
      const data = await loadJson("data/calibration.json");
      PUBLIC_CALIB = validPublicCalibration(data) ? data : null;
      if (!PUBLIC_CALIB) console.warn("[Chess Review] public calibration data is invalid; using legacy scoring");
    } catch (error) { PUBLIC_CALIB = null; console.warn("[Chess Review] public calibration unavailable; using legacy scoring", error); }
  })();
  const pending = _calibrationPromise;
  try { await pending; } finally { if (_calibrationPromise === pending) _calibrationPromise = null; }
  return CALIB;
}
// Can the native build run the Stockfish 19 scoring protocol right now? A helper that has started
// answers for itself: S.nativeScoring is true when it reported the capability and false when it is
// too old for it. Before any native start we only have the availability probe — and that must be
// believed, because choosing Native without a helper means the review falls back to a bundled build,
// which is scored by ITS OWN model. Treating "never started" as "can score" is what silently kept
// depth/hash/strength out of the settings key while a WASM build (whose scores do depend on them)
// actually did the review.
function nativeScoringPossible() {
  if (S.nativeScoring === false) return false;   // started, and too old for the protocol
  if (S.nativeScoring === true) return true;     // started and reported the capability
  // Never started: believe a probe that says the helper is not there. A working helper that has not
  // been probed stays "possible", so the common path is unchanged.
  return !(S.nativeStatus && S.nativeStatus.available === false);
}
// The public models exist for exactly these protocols. Anything else is scored by the legacy path.
function publicScoringApplies(build, settings = S.settings) {
  if (!PUBLIC_CALIB) return false;
  // Every Stockfish 19 build (Full, Lite, Native) is scored by the same depth-22 protocol
  // (lib/calibrated-search.js), so depth/hash/strength do not affect its scores. That is only true
  // of a native build that can actually run.
  if (isSf19Build(build)) {
    // Explicit opt-out for the WASM builds: depth 22 on one WASM thread costs 10-20 minutes per
    // game, so a user can choose the fast earlier estimate instead (the legacy path at their own
    // Analysis depth). Native is never opted out - it reaches the same depth in a minute or two.
    if (build !== NATIVE_BUILD && settings.sf19FastEstimate === true) return false;
    return build !== NATIVE_BUILD || nativeScoringPossible();
  }
  return build === "nnue" && settings.engineDepth === 16 && settings.engineHash === 16
    && settings.engineSkill === 20 && (settings.classifyLines || 1) === 1;
}
// The depth every annotation search must reach: the scored protocol's depth for SF19 builds, the
// user's setting otherwise. Great/Brilliant must never compare a depth-22 runner-up with a shallower
// scored pair, and a shallower warmed/panel search must never be stored as annotation evidence (see
// annotationSearchFor, which enforces the same minimum before storing).
function annotationDepth() {
  return isSf19Build(S.activeEngineBuild || S.settings.enginePath)
    ? Math.max(S.settings.engineDepth, SF19_DEPTH) : S.settings.engineDepth;
}
// True once any analyzed root carries a public-scoring observation (data-driven, so it also holds
// for restored reviews and while a streaming review is still filling in).
function reviewUsesPublicScoring(state = S) {
  return !!PUBLIC_CALIB && Array.isArray(state.bests) && state.bests.some(root => root?.calibration);
}
// A rating is wanted in the "moves only" mode, or when a recorded rating is missing for either side.
function needsMovesOnlyEvidence(settings = S.settings, players = S.players) {
  return settings.ratingMode === "moves" || !Number(players?.w?.rating) || !Number(players?.b?.rating);
}
function calWinK() { return CALIB?.winK ?? 0.00368208; }
function calMoveAcc() { return CALIB?.moveAcc ?? { a: 103.1668, b: 0.04354, c: 3.1669 }; }
// Rating-dependent multiplier on the accuracy drop (default 1 = no-op). Mirrors score-core.
function calAccMult(rating) {
  const ar = CALIB?.accRating; if (!ar?.on) return 1;
  const r = Number(rating); if (!Number.isFinite(r) || r <= 0) return 1;
  return Math.max(ar.min, Math.min(ar.max, 1 + (ar.center - r) * ar.slope));
}
// Per-rating-band additive correction on the DISPLAYED accuracy (mirrors score-core applyAccBias).
// Removes the structured residual tilt vs the reference values (we under-rate ~1200-1600, over-rate 1600+).
// Applied to S.acc only — the Elo path (S.accElo / sideAccuracies) is intentionally untouched.
function calAccBias(acc, rating) {
  const ab = CALIB?.accBias; if (acc == null || !ab?.on) return acc;
  const r = Number(rating); if (!Number.isFinite(r) || r <= 0) return acc;
  let idx = ab.edges.length; for (let i = 0; i < ab.edges.length; i++) if (r < ab.edges[i]) { idx = i; break; }
  return Math.max(0, Math.min(100, acc - (ab.bias[idx] || 0)));
}

/* ---------------- Configuration ---------------- */
const GLYPH = { K: "♚", Q: "♛", R: "♜", B: "♝", N: "♞", P: "♟" };  // used for the move-list piece icons

const BOARD_THEMES = {
  green:   ["#e9edcc", "#6f9c54"],
  walnut:  ["#efd8b6", "#b48764"],
  slate:   ["#dfe3e9", "#8a97a8"],
  ocean:   ["#dbe7f3", "#6f8fb4"],
  ink:     ["#b9bdc6", "#474c57"],
  // Four extra professional palettes.
  maple:   ["#e8cfa0", "#a4703c"],   // warm maple wood
  emerald: ["#e4ead4", "#46683f"],   // deep forest green
  coral:   ["#f7dfca", "#c8835a"],   // warm terracotta
};
// Display names are separate from persisted keys so existing board preferences keep working.
const BOARD_THEME_LABEL = { green: "Meadow", walnut: "Hazel", slate: "Mist", ocean: "Harbor",
  ink: "Graphite", maple: "Honeywood", emerald: "Forest", coral: "Terracotta" };
const ACCENTS = {
  "#7fb45f": { accent: "#7fb45f", strong: "#6aa14a", ink: "#11210a" },
  "#5a8bef": { accent: "#5a8bef", strong: "#4574db", ink: "#06122e" },
  "#d9a544": { accent: "#d9a544", strong: "#c4902f", ink: "#2a1c05" },
  "#c77edb": { accent: "#c77edb", strong: "#aa5fc1", ink: "#260d30" },
};
// Display names are independent of stored classification keys and scoring rules.
// Each classification has a color (CSS variable), a
// short symbol (fallback) and an SVG badge icon in icons/<icon>.svg.
// Chess.com-style: Brilliant(!!), Great(!), Best(★), Excellent(✓), Good(✓), Book(📖), Inaccuracy(?!), Mistake(?), Miss(✕), Blunder(??)
const QUALITY = {
  brilliant: { sym: "!!", name: "Brilliant", color: "var(--q-brilliant)", icon: "brilliant" },
  great:     { sym: "!",  name: "Great",     color: "var(--q-great)",     icon: "great" },
  best:      { sym: "★",  name: "Best",      color: "var(--q-best)",      icon: "best" },
  // Forced: only one legal move was available, so there was nothing to choose. It gets its own
  // badge rather than being shown as Best, and it stays out of the accuracy breakdown.
  forced:    { sym: "→",  name: "Forced",    color: "var(--q-forced)",    icon: "forced" },
  excellent: { sym: "✓",  name: "Excellent", color: "var(--q-excellent)", icon: "excellent" },
  good:      { sym: "✓",  name: "Good",      color: "var(--q-good)",      icon: "good" },
  book:      { sym: "📖", name: "Book",      color: "var(--q-book)",      icon: "book" },
  inacc:     { sym: "?!", name: "Inaccuracy", color: "var(--q-inacc)", icon: "inaccuracy" },
  mistake:   { sym: "?",  name: "Mistake",   color: "var(--q-mistake)", icon: "mistake" },
  miss:      { sym: "✕",  name: "Miss",      color: "var(--q-miss)", icon: "miss" },
  blunder:   { sym: "??", name: "Blunder",   color: "var(--q-blunder)", icon: "blunder" },
};
const QUALITY_ORDER = ["brilliant","great","best","forced","excellent","good","book","inacc","mistake","miss","blunder"];
// Accuracy breakdown: compact (default) vs. full list (expanded via the expander arrow). Forced is
// deliberately absent from both: only one legal move was available, so there was no decision to
// score, and adding a row would resize the accuracy panel and shift the saved desktop canvas. Its
// count is still tracked in S.counts; only the badge shows it.
const QBREAK_SUMMARY = ["brilliant","great","best","mistake","miss","blunder"];
const QBREAK_FULL = ["brilliant","great","book","best","excellent","good","inacc","mistake","miss","blunder"];
const QUALITY_LABEL = {
  brilliant: "Brilliant!", great: "Great move!", best: "Best move", forced: "Forced",
  excellent: "Excellent", good: "Good move", book: "Book move",
  inacc: "Inaccuracy", mistake: "Mistake", miss: "Miss", blunder: "Blunder",
};
const NOTEWORTHY = new Set(["brilliant","great","inacc","mistake","miss","blunder"]);
// Explanation for each category (shown as a tooltip in the accuracy panel). The classifier
// (computeDerived → classifyMove) works on the engine's eval in PAWNS: "loss" is how much the
// eval drops after your move vs. the best continuation; a "sacrifice" is a real, voluntary
// give-up of material (not a recapture/trade), detected on the board.
const QUALITY_DESC = {
  brilliant: "A sound sacrifice: you give up material for a strong move (typically punishing the opponent's slip, or to start/keep a forced mate). Real sacrifices only — never a plain trade.",
  great:     "An only-good move that capitalises on the opponent's mistake or blunder.",
  best:      "Exactly the engine's top move — the best possible move in the position (a position with only one legal move is shown as Forced, not Best).",
  forced:    "Only one legal move was available, so there was nothing to choose. It is neither a strength nor a mistake, and it is left out of the accuracy breakdown.",
  excellent: "Not the top move, but nearly as strong (loses well under half a pawn), or a move that begins or keeps a forced mate.",
  good:      "A solid move (loses roughly half to one pawn), or one that delays an unavoidable mate.",
  book:      "A known opening move — the position is in the opening book (theory from a large game dataset).",
  inacc:     "Inaccuracy: a move that loses about 1–4 pawns of eval.",
  mistake:   "Mistake: a move that throws away a clear (≥2 pawn) advantage, or hands the opponent one.",
  miss:      "Miss: the opponent erred and you failed to punish it — or you let a forced mate slip.",
  blunder:   "Blunder: a move that loses ~4+ pawns of eval, or walks into a forced mate.",
};
// Explanations for the accuracy and elo numbers (shown as a tooltip like the categories).
const ACCURACY_INFO = "Accuracy (0–100) is an estimate calculated from local Stockfish evaluations using this extension's scoring rules. Higher scores indicate more accurate play. Scores depend on engine settings and scoring parameters and are not official platform scores.";
const ELO_INFO_PUBLIC = "A rough estimate of the rating you played at in this game, from the public scoring model for this engine. With Use recorded rating it compares your accuracy with public players near the rating saved in the game; with Moves only it ignores that rating and estimates a blitz rating level from your moves alone. It is not an official rating — only an indication based on this single game, and needs enough non-forced moves to be shown.";
const ELO_INFO = "A rough estimate of the rating you played at in this game. It anchors on your actual rating and adjusts up or down by how accurately you played this game (when no rating is known it falls back to accuracy alone). It's not an official rating — only an indication based on this single game.";
// Explanations for the engine settings (shown on hover, same tooltip as the accuracy panel).
const ENGINE_INFO = {
  engineLines:   "How many candidate moves (lines) the engine panel shows for the position you're viewing. Extra lines are searched on demand — changing this doesn't re-analyze the game.",
  classifyLines: "Lines searched per position during the analysis batch. 1 is fastest and is all the move classification needs; raising it measures your move in the same search (steadier accuracy/Elo) and pre-fills the panel. Re-analyzes the game.",
  engineDepth:   "How many plies (half-moves) deep Stockfish searches its own live queries - the engine panel, suggestions and practice hints. Higher depth is more accurate but takes longer. The scored review protocol follows the selected build instead: Stockfish 18 scores at depth 16 and the Stockfish 19 builds at their fixed depth 22, because the public accuracy and rating models are fitted for exactly those searches.",
  engineWorkers: "Number of Stockfish instances analysing positions in parallel. The default uses available CPU cores, up to four workers. Your selection is respected; if a worker fails to start, the review continues with the workers that did start. Search depth and scoring settings stay the same.",
  fastAnalysis:  "Trades quality for speed: the classification pass uses fewer engine lines. ~1.3×/1.6× faster, but evals shift slightly and clean games can pick up a few false inaccuracies.",
  enginePath:    "Stockfish 18 NNUE is the default. Stockfish 19 Full is the strongest bundled build. Stockfish 19 Lite uses a smaller evaluation network for a compact alternative. Stockfish 19 (Native) runs a Stockfish 19 executable you installed on Windows through a small local helper — faster than WASM, and it falls back to the bundled builds if the helper isn't installed.",
  ratingMode:    "Use recorded rating compares how you played with public players near the rating saved in the game. Moves only ignores that rating and estimates a blitz rating level from your moves alone. Both use the public per-engine models; builds without a public model keep the older estimate.",
  engineSkill:   "Caps the engine's playing strength (Stockfish 'Skill Level'). Max (20) = full strength. Lower values play deliberately weaker — useful for more human-like suggestions.",
  engineHash:    "Recommended: 16 MB for most reviews (the default). Try 32–64 MB for deeper analysis if your computer has spare memory. Each parallel worker uses its own hash table, so memory use is roughly Hash × Workers.",
  clsGood:       "A move that loses at least this much eval (in pawns) can be no better than \"Good\". Below it, the move is \"Excellent\". Lower = stricter.",
  clsInacc:      "A move that loses at least this much eval (pawns) is flagged \"Inaccuracy\". Lower = more inaccuracies.",
  clsBlunder:    "A move that loses at least this much eval (pawns) is a \"Blunder\". Lower = more blunders.",
  clsClearAdv:   "How many pawns counts as a \"clear advantage\". Used to decide Mistakes (you threw away a clear advantage), Misses, and the context for Great moves.",
  clsMistakeLoss:"Minimum eval lost (pawns) for a move to qualify as a Mistake, and for a slip to be \"punishable\" (enabling a Great move or Miss on the reply).",
  clsMissTol:    "How close to giving back the whole advantage still counts as a Miss rather than a clean punish. Higher = more misses.",
};
// Slider value formatters reused by the Engine-tab classification/accuracy knobs.
const pawnsFmt = (v) => (+v).toFixed(2).replace(/\.00$/, "") + " pawns";
const ptsFmt = (v) => v + " pts";
// URL to a classification badge (SVG).
const qIcon = (cls) => _url("icons/" + (QUALITY[cls]?.icon || cls) + ".svg");
const PIECE_STYLES = ["image","merida"];
// Persisted "image" selects Cburnett; both remaining sets are bundled GPLv2+ SVGs.
const PIECE_STYLE_LABEL = { image: "Cburnett", merida: "Merida" };
// Board frames (Visual - Board / Pieces). The frame is a transparent CSS border on .board painted by
// a background gradient, so the playing area itself is untouched (see .board.framed in styles.css).
const BOARD_FRAMES = ["off", "wood", "accent"];
const COORD_FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];
const COORD_RANKS = [8, 7, 6, 5, 4, 3, 2, 1];
const CATEGORY_NAME_LIMIT = 24;
function cleanCategoryName(value) {
  return typeof value === "string"
    ? Array.from(value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ")).slice(0, CATEGORY_NAME_LIMIT).join("")
    : "";
}
function categoryName(cls) {
  return cleanCategoryName(S.settings.categoryNames?.[cls]) || QUALITY[cls]?.name || "";
}
// Replace category vocabulary before filling coach tokens, so user names never become tokens.
// A single pass also prevents one custom name from being replaced by another category's alias.
function categoryText(text) {
  const names = QUALITY_ORDER.filter(k => categoryName(k) !== QUALITY[k].name);
  if (!names.length) return text;
  const byName = new Map(names.map(k => [QUALITY[k].name.toLowerCase(), categoryName(k)]));
  const pattern = names.map(k => QUALITY[k].name).sort((a, b) => b.length - a.length).join("|");
  return text.replace(new RegExp("\\b(" + pattern + ")\\b", "gi"), match => byName.get(match.toLowerCase()));
}
// "image" = real piece images (cburnett). Filenames per piece+color (l=white, d=black).
// Bundled high-quality SVG piece sets (from Lichess; GPLv2+). Maps a piece-style key to its folder
// under pieces-img/<set>/<code>.svg, where <code> is e.g. wK / bN (white King, black kNight). SVG =
// crisp at any board size.
const BUNDLED_PIECE_SETS = { image: "cburnett", merida: "merida" };
// Retired board preferences migrate to retained flat-color boards.
const REMOVED_BOARD_THEMES = {
  chesscom: "maple", // The retired source-matched option returns to Honeywood.
  kada_green: "green", kada_sand: "walnut", kada_amber: "maple",
  kada_clay: "coral", kada_wood: "maple",
};
function migrateVisualAssetSettings(settings) {
  let changed = false;
  if (!PIECE_STYLES.includes(settings.pieceStyle)) {
    settings.pieceStyle = "image";
    changed = true;
  }
  const replacement = REMOVED_BOARD_THEMES[settings.boardTheme];
  if (replacement) {
    settings.boardTheme = replacement;
    changed = true;
  }
  if (!BOARD_FRAMES.includes(settings.boardFrame)) {
    settings.boardFrame = DEFAULT_SETTINGS.boardFrame;
    changed = true;
  }
  // Remove source artwork metadata retained by older versions.
  for (const key of ["ccPieceSet", "ccPieceUrlTemplate", "ccPieceUrlMap", "ccBoardTheme", "ccBoardUrl"]) {
    if (Object.hasOwn(settings, key)) {
      delete settings[key];
      changed = true;
    }
  }
  return changed;
}

// Preserve the original CPU-based default and explicit worker choices. Missing or
// approximate memory hints do not prove that a working pool needs shrinking; recover
// from actual startup failures below instead of preemptively slowing the review.
function engineWorkerCount(requested = null, positions = Infinity,
  hardware = typeof navigator === "undefined" ? {} : navigator) {
  const cores = Number(hardware.hardwareConcurrency);
  const defaults = Math.max(1, Math.min(4,
    (Number.isFinite(cores) && cores >= 1 ? Math.floor(cores) : 4) - 1));
  const value = requested == null ? defaults : Number(requested);
  const desired = Number.isFinite(value) ? Math.max(1, Math.min(8, Math.floor(value))) : defaults;
  return Math.max(1, Math.min(desired, positions));
}

const DEFAULT_SETTINGS = {
  categoryNames: {},
  // Player profile (stage 7): the workspace's own defaults, mirroring upstream. Read with
  // fallbacks everywhere (lib/profile/filters.js, workspace.js), so an older save behaves the
  // same; none of these belong in analysisSettingsKey — a profile preference must never
  // re-analyse a saved review.
  profilePeriod: "year", profileBudget: "standard", profileIncludeBots: false,
  // Which games the profile counts (the gear in its header, lib/profile/filters.js): one colour,
  // rated only, no games under 10 moves, and opponents left out per account.
  profileColor: "all", profileRatedOnly: false, profileSkipShort: false, profileExcludedOpponents: {},
  // Accuracy check that runs by itself after a profile is built: depth and which games.
  profileDepth: "fast", profileSample: "all",
  theme: "dark", accent: "#7fb45f", accentCustom: "#9b72d0", density: "compact",
  evalView: "both", mlStyle: "rows", badgeStyle: "icon", badgeScale: 1,
  // Eval-graph look (see renderGraph), eval-BAR look (see renderEvalBar) and the Insight-panel text size (px).
  graphStyle: "area", barStyle: "flat2", insightFont: 18,
  // Panel design choices (lib/panel-designs.js) and which premade setup last selected them: picking
  // an individual design (or importing a layout) marks the setup "Custom".
  ...Object.fromEntries(PANEL_DESIGNS.map((design) => [design.setting, design.default])),
  uiSetup: "custom",
  // Panel area width as a percentage of the board in the automatic layout (two columns). 75 keeps
  // the board dominant; raising it lets the panels take the window's leftover width.
  panelSizePct: 75,
  // Snap grid for Reorganize drags/resizes (px): 16 = Standard, 8 = Fine, 2 = Extra fine. Chosen
  // from the layout toolbar and validated through layoutGridSize().
  layoutGridSize: 16,
  // Board coordinate labels (the a–h / 1–8 ticks in the squares' corners): on/off + size in px.
  showCoords: true, coordSize: 12,
  // App background: "color" (a tone picked with the HSL sliders), a bundled preset (slate / olive
  // = "Dark", a fixed near-black tone), or "custom" (uploaded). bgFit is "cover" (stretched) or "tile" (repeated
  // at bgTile size). bgCustom holds the uploaded data URL. bgHue/Sat/Light define the "color" tone.
  // Default = a near-black neutral colour tone (HSL 0/0/11).
  bg: "color", bgFit: "tile", bgTile: "large", bgCustom: null,
  bgHue: 0, bgSat: 0, bgLight: 11,
  // Commentary coach (data/coaches/<id>.json) — drives the animated avatar that's shown.
  // coachPlain toggles only the reply VOICE: false = the coach's special phrasing,
  // true = neutral "plain" commentary (the coach still appears and reacts on the board).
  coach: "old_soviet", coachPlain: true, engineExplanations: false,
  // Coach-panel scored badge look (upstream's badge art, ported 2026-12-22): disc appearance,
  // numeral font and per-category emblem overrides. Display-only — never scoring evidence, and
  // deliberately NOT part of analysisSettingsKey (a saved review outlives a badge preference).
  badgeAppearance: "solid", badgeFont: "spacemono", badgeSymbols: {},
  // The board's checkmate "#" marker (upstream's lib/mate-mark.js, adopted 2026-12-22).
  // Upstream defaults to "slab"; the fork keeps "rounded" — byte-identical to the glyph it
  // hardcoded before the adoption, so nobody's board changes. Display-only, like the others.
  checkmateBadge: "rounded",
  // The review's presentation mode (upstream's review-effects, adopted 2026-12-22):
  // "normal" = the fork's standard review; "dopamine" = vivid colors + board celebration
  // effects + the styled commentary column. Upstream's own default; display-only.
  reviewMode: "normal",
  // Start with Honeywood (persisted as "maple") and bundled Cburnett pieces.
  boardTheme: "maple", pieceStyle: "image", sound: true,
  // Board frame: a decorative bezel drawn around the playing area (Visual - Board / Pieces).
  // "wood" is a walnut gradient, "accent" is tinted by the theme accent, "off" keeps the flat board.
  boardFrame: "wood",
  // Print the a-h / 1-8 coordinates on the frame's gutter instead of inside the corner squares.
  // Only applies while a frame is on (and while Coordinates is enabled).
  coordsOutside: true,
  // Master volume (0–100) applied to every sound the extension plays.
  soundVolume: 50,
  // Custom board colours (used when boardTheme === "custom" — the colour-picker chip, shown first).
  boardCustomLight: "#f9f9f9", boardCustomDark: "#e1a652",
  // Per-event sound mapping + knobs (see FX_SOUNDS / EVENT_SOUNDS / SOUND_EVENTS). snd = a choice id
  // (an FX_SOUNDS id, or one of the event's own candidates), "default" (the original cue) or "none"
  // (event silent); pitch in semitones; speed is a duration multiplier (1 = unchanged); volume is
  // this event's share of the master volume (0–100).
  soundFx: {
    move:    { snd: "default", pitch: 0, speed: 1, volume: 100 },
    capture: { snd: "default", pitch: 0, speed: 1, volume: 100 },
    check:   { snd: "default", pitch: 0, speed: 1, volume: 100 },
    castle:  { snd: "default", pitch: 0, speed: 1, volume: 100 },
    brilliant: { snd: "default", pitch: 0, speed: 1, volume: 100 },
  },
  // Best-move arrow (the engine's recommendation in the current position)
  bestArrow: true, bestArrowColor: "#85ae4a", arrowOpacity: 0.65, arrowShaft: 0.2, arrowHead: 0.4,
  // "Show the threat": a yellow arrow with the opponent's best move as if it were their turn.
  showThreat: false,
  // Move animation (sliding piece on single-step navigation). 1 = slow, 10 = fast.
  moveAnim: true, animSpeed: 7,
  // Loading animation while the analysis runs (selectable style).
  loaderStyle: "wave",
  // Engine panel: how many candidate lines to show. The batch only searches the single best line
  // (all the classification logic needs); extra lines are searched on demand for the position you're
  // viewing, so changing this never re-analyzes — it just refreshes the panel.
  // Depth 16 (was 12): shallow searches give noisy evals that fabricate inaccuracies/mistakes and
  // inflate the accuracy variance vs the reference values. Deeper search is the single biggest accuracy fix.
  engineLines: 1, engineDepth: 16, enginePath: "nnue", engineHash: 16, engineSkill: 20,
  // Estimated-rating mode for builds with a public model: "context" compares your performance with
  // public players near the rating saved in the game; "moves" ignores it and estimates from moves alone.
  ratingMode: "context",
  // Explicit opt-out from the depth-22 public protocol for the WASM SF19 builds (see
  // publicScoringApplies/scoringNote): reviews then run at the Analysis-depth setting and use the
  // earlier accuracy/rating estimate. Native always scores the public depth-22 model.
  sf19FastEstimate: false,
  // Parallel analysis workers: independent single-threaded Stockfish instances that pull
  // positions from a shared queue. Each position is still searched identically (cold, same
  // depth/lines), so results are unchanged — only the wall-clock is parallelized. Default ≈
  // (CPU cores − 1), capped at 4. Manual selections are respected.
  engineWorkers: engineWorkerCount(),
  // Side-by-side engine comparison: which additional builds to compare against the user's chosen
  // build on each position. Display-only — never scoring evidence. Empty array = off. Example:
  // ["sf19full", "native19"] compares those two against whatever enginePath is set to.
  comparisonBuilds: [],
  // Lines searched per position during the analysis batch. 1 = fastest (~2x faster than 2) and, per
  // the mpv1-vs-mpv2 study, tracks the reference values as well or better — so
  // the calibration is (re)built on MultiPV-1 evals to match. The runtime MultiPV MUST equal the mpv
  // the calibration was built on, or accuracy drifts. Changing it re-analyzes the game.
  classifyLines: 1,
  // Fast analysis: kept for backwards compatibility, but now a no-op for line count — the batch
  // already searches a single line, so there are no extra lines to drop.
  fastAnalysis: false, fastLines: 3,
  // --- Move-classification thresholds (pawns of eval lost). The category logic (classifyMove /
  // getStandardRating) reads these live, so tweaking them re-labels the game WITHOUT re-analysing. ---
  clsGood: 0.4,        // eval lost ≥ this → at best "Good"
  clsInacc: 0.8,       // eval lost ≥ this → "Inaccuracy"
  clsBlunder: 4.0,     // eval lost ≥ this → "Blunder"
  clsClearAdv: 2.0,    // a "clear advantage" is this many pawns (drives Mistake / Miss / Great context)
  clsMistakeLoss: 1.2, // minimum eval lost for a move to count as a Mistake / a punishable slip
  clsMissTol: 0.5,     // how close to giving back the whole advantage still counts as a Miss
  // --- Displayed accuracy: points per category (Best/Brilliant/Great/Book are always 100). The
  // shown game accuracy is the average of these; the Elo estimate uses the win%-based accuracy, not these. ---
  accExcellent: 90, accGood: 70, accInacc: 30, accMiss: 30, accMistake: 20, accBlunder: 0,
  // Keyboard shortcuts (user-remappable). The launch shortcut is applied by the background
  // service worker on startup via chrome.commands.update(); the undo shortcut is read here
  // in the global keydown handler. Both default to the original hardcoded values.
  shortcutLaunch: "Ctrl+Shift+Y", shortcutUndo: "Ctrl+Z",
  // Show a time-per-move bar chart beneath the eval graph. Clock data comes from [%clk] PGN comments.
  showTiming: false,
};
// Keys reset by "Reset engine defaults" (everything in the Engine tab), and their default values.
const ENGINE_SETTING_KEYS = [
  "engineDepth", "classifyLines", "engineLines", "engineWorkers", "enginePath", "engineHash", "engineSkill", "ratingMode",
  "clsGood", "clsInacc", "clsBlunder", "clsClearAdv", "clsMistakeLoss", "clsMissTol",
  "accExcellent", "accGood", "accInacc", "accMiss", "accMistake", "accBlunder",
  "comparisonBuilds",
];
const ENGINE_BUILDS = {
  nnue: "engine/stockfish-nnue.js",
  sf19full: "engine/stockfish-19-single.js",
  sf19lite: "engine/stockfish-19-lite-single.js"
};
// The native build is not a bundled WASM file: it runs a genuine Stockfish 19 executable that the
// user installed, through an optional per-user Native Messaging helper (see native/README.md). It is
// never selected automatically — picking it only ever falls back DOWN to the bundled WASM builds,
// and a WASM build never silently switches to native.
const NATIVE_BUILD = "native19";
const ENGINE_FALLBACK_ORDER = ["nnue", "sf19full", "sf19lite"];
// Every selectable build, bundled or native. Saved analyses record the build they were made with,
// and a cached analysis may only be restored while that build is still known.
function isKnownEngineBuild(key) {
  return Object.hasOwn(ENGINE_BUILDS, key) || key === NATIVE_BUILD;
}

function migrateEngineSettings(settings) {
  if (settings.enginePath === "sf19") settings.enginePath = "sf19lite";
  if (!isKnownEngineBuild(settings.enginePath)) settings.enginePath = DEFAULT_SETTINGS.enginePath;
  if (settings.ratingMode !== "context" && settings.ratingMode !== "moves") settings.ratingMode = DEFAULT_SETTINGS.ratingMode;
}
// The coach-badge keys validate the same way (upstream's normalization): an unknown appearance
// or font falls back to the default, and badgeSymbols is rebuilt through cleanBadgeSymbols —
// which maps undefined/garbage to {} and keeps only valid per-category entries.
function migrateBadgeSettings(settings) {
  if (!Object.hasOwn(BADGE_APPEARANCES, settings.badgeAppearance)) settings.badgeAppearance = DEFAULT_SETTINGS.badgeAppearance;
  if (!Object.hasOwn(BADGE_FONTS, settings.badgeFont)) settings.badgeFont = DEFAULT_SETTINGS.badgeFont;
  settings.badgeSymbols = cleanBadgeSymbols(settings.badgeSymbols);
  if (!Object.hasOwn(CHECKMATE_BADGES, settings.checkmateBadge)) settings.checkmateBadge = DEFAULT_SETTINGS.checkmateBadge;
  // The presentation mode joins the same display-only family: an unknown value (or a save
  // from before the adoption) falls back to the standard review.
  if (settings.reviewMode !== "dopamine") settings.reviewMode = "normal";
}
// The engine panel shows up to this many candidate lines (searched on demand for the viewed position).
const ENGINE_MAX_LINES = 4;
// Best-move arrow color — a muted hint green.
const ARROW_COLOR = "#85ae4a";
// User arrow color — yellow/orange.
const USER_ARROW_COLOR = "#E89B3C";
// Loading style → CSS variant. The keys are shown directly in the settings.
const LOADERS = { dots: "pulse", bounce: "bounce", spinner: "spin", wave: "wave" };
// Default placement of the movable modules (free canvas). Saved per user.
// When LAYOUT_VERSION is bumped, saved layouts are reset to this default once.
// v5: the user-arranged default (board on the left, panels stacked on the right).
// v6: an animated coach portrait sits at the top of the right column, directly
// above the insight ("information") panel; the rest of the right stack moved down.
// v7: the user-tuned arrangement — controls tucked under the board, coach compact at
// top-right, review spanning the top of the right stack, panels retuned around them.
// v8: the automatic responsive layout is the default; a canvas layout is only used once the user
// reorganizes (S.layoutMode "custom"), and then starts from a snapshot of the screen. These boxes
// also define the desktop automatic layout and hidden-module snapshot fallback.
// Geometry copied from the maintainer's saved unpacked-extension layout (September 2026).
// Accuracy and Engine use the expanded breakdown baseline; collapse shifts Engine up.
const LAYOUT_VERSION = 8;
const DEFAULT_LAYOUT = {
  board:    { x: 344,  y: 0,   w: 822, h: 934 },
  evalbar:  { x: 288,  y: 58,  w: 30,  h: 816 },
  controls: { x: 1194, y: 928, w: 310, h: 54  },
  coach:    { x: 1570, y: 0,   w: 192, h: 196 },
  review:   { x: 1200, y: 60,  w: 606, h: 136 },
  moves:    { x: 1200, y: 218, w: 300, h: 386 },
  accuracy: { x: 1510, y: 216, w: 294, h: 536 },
  graph:    { x: 1200, y: 620, w: 302, h: 178 },
  engine:   { x: 1512, y: 768, w: 294, h: 146 },
};
const GRIP_SVG = `<svg viewBox="0 0 12 12" width="12" height="12"><path d="M11 4 4 11M11 8 8 11" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round"/></svg>`;
const HANDLE_SVG = `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><circle cx="5" cy="4" r="1.3"/><circle cx="11" cy="4" r="1.3"/><circle cx="5" cy="8" r="1.3"/><circle cx="11" cy="8" r="1.3"/><circle cx="5" cy="12" r="1.3"/><circle cx="11" cy="12" r="1.3"/></svg>`;
// Engine depth/lines are now controlled via S.settings (engineDepth/engineLines).
const GRID = 2;          // rounding grid when freezing the automatic layout into a canvas (px)
// Grid spacing the Reorganize toolbar offers for drags/resizes (upstream's three steps); the
// setting itself is validated by layoutGridSize() so a hand-edited storage value cannot go loose.
const LAYOUT_GRIDS = [[16, "Standard"], [8, "Fine"], [2, "Extra fine"]];
const MINW = 170;        // minimum module width (px)
const MINH = 56;         // minimum module height (px)
// Per-module width floors that override MINW — the eval bar is a thin strip, so it may go narrow.
const MOD_MINW = { evalbar: 16 };
const modMinW = (key) => MOD_MINW[key] ?? MINW;
// Estimated strength from accuracy (interpolation) — the no-rating fallback. Calibrated to roughly
// hit realistic numbers — it's an estimate, not an official rating.
// Calibrated against reference "estimated game rating" vs accuracy across a sample of
// blitz/bullet/classical games. The old low end was far too harsh (56% → 560; the reference
// puts the same game near 1300–1600), which made every fast game's Elo collapse.
const ELO_ANCHORS = [[30,550],[40,800],[50,1100],[58,1300],[65,1450],[72,1600],[78,1750],[85,2000],[91,2200],[96,2450],[100,2750]];

const ICONS = {
  sun: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19"/></svg>`,
  moon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>`,
  flip: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3l4 4-4 4M21 7H7M7 21l-4-4 4-4M3 17h14"/></svg>`,
  share: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>`,
  gear: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>`,
  first: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h2v14H7zM19 5l-9 7 9 7z"/></svg>`,
  prev: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16 5l-9 7 9 7z"/></svg>`,
  undo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-4"/></svg>`,
  next: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5l9 7-9 7z"/></svg>`,
  last: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M15 5h2v14h-2zM5 5l9 7-9 7z"/></svg>`,
  play: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5l12 7-12 7z"/></svg>`,
  pause: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>`,
  bolt: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 2L4 14h6l-1 8 9-12h-6z"/></svg>`,
  trophy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M6 4h12v3a6 6 0 0 1-12 0V4ZM6 5H3v2a3 3 0 0 0 3 3M18 5h3v2a3 3 0 0 1-3 3M9 19h6M12 13v6"/></svg>`,
  chevron: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>`,
  book: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5a2 2 0 0 1 2-2h6v16H6a2 2 0 0 0-2 2zM20 5a2 2 0 0 0-2-2h-6v16h6a2 2 0 0 1 2 2z"/></svg>`,
  library: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4v16M9 4v16M14 5l4 15M18.5 4.2 14 5"/></svg>`,
  info: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.6" r="0.4" fill="currentColor"/></svg>`,
  close: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>`,
  // Settings-category icons (upstream's set).
  palette: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.6-3.2 1.8 1.8 0 0 1 1.4-2.9h1a4 4 0 0 0 4-4C21 6.5 17 3 12 3Z"/><circle cx="7.5" cy="10" r=".8"/><circle cx="10" cy="6.8" r=".8"/><circle cx="14" cy="6.8" r=".8"/><circle cx="17" cy="10" r=".8"/></svg>`,
  chat: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11a8 8 0 0 1-8 8H5l-3 3V11a9.5 9.5 0 0 1 19 0Z"/><path d="M8 9h8M8 13h5"/></svg>`,
  cpu: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="3"/><path d="M9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4"/><rect x="10" y="10" width="4" height="4" rx="1"/></svg>`,
  sound: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m11 4-5 4H3v8h3l5 4V4Zm4 4a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/></svg>`,
  code: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16"/></svg>`,
  export: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
};

/* ---------------- DOM helper ---------------- */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "html") {
      const parsed = new DOMParser().parseFromString(String(v), "text/html");
      n.replaceChildren(...parsed.body.childNodes);
    }
    else if (k === "style" && typeof v === "object") {
      for (const [sk, sv] of Object.entries(v)) {
        if (sk.startsWith("--")) n.style.setProperty(sk, sv);
        else n.style[sk] = sv;
      }
    } else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) n.setAttribute(k, "");
    else n.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
}
const icon = (name) => el("span", { style: { display: "contents" }, html: ICONS[name] || "" });

// UTF-8-safe base64 (for the share link)
function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
// Small toast. Centered at the bottom by default; pass an anchor element to pop it beneath that element.
function toast(msg, anchor) {
  let t = document.querySelector(".toast");
  if (!t) { t = el("div", { class: "toast" }); document.body.append(t); }
  t.textContent = msg;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    t.style.left = (r.left + r.width / 2) + "px";
    t.style.top = (r.bottom + 20) + "px";
    t.style.bottom = "auto";
  } else {
    t.style.left = ""; t.style.top = ""; t.style.bottom = "";
  }
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), 1900);
}
// Build a share link: a chess.com URL with the game (PGN) packed in the fragment.
// The recipient's add-on reads the fragment and opens the same analysis — independent
// of the extension ID, so it works on another PC that also has the add-on.
function shareGame(ev) {
  // Capture the button now — native event.currentTarget is null by the time the clipboard promise resolves.
  const btn = ev?.currentTarget;
  try {
    // Bake the resolved perspective into the export so the game reopens the right way up even on a
    // PC whose stored handle doesn't match either player — the username stays the safety net, the
    // flip is the certainty. (flip = is the user Black / sitting after a board flip.) A flipped
    // anonymous import must stay anonymous when reopened, so only an identified side is exported.
    // The recipient resolves their own identity: never forward the sender's signed-in account.
    const { perspective: _viewer, identitySource: _source, ...shared } = S.meta || {};
    const meta = { ...shared, flip: S.flipped, myName: S.playerKnown === false ? "" : (S.players?.[S.meSide]?.name) || S.username || "" };
    let pgn = S.pgn;
    if (S.meta?.explore && S.variation) {
      const chess = new Chess(S.variation.positions[0].fen);
      for (const p of S.variation.positions.slice(1, S.variation.idx + 1)) {
        chess.move({ from: p.from, to: p.to, promotion: p.promotion || undefined });
      }
      pgn = chess.pgn();
      delete meta.explore;
    }
    const data = encodeURIComponent(b64encode(JSON.stringify({ pgn, meta })));
    const carrier = ((S.meta && S.meta.url) ? S.meta.url : "https://www.chess.com/").split("#")[0];
    const url = carrier + "#gambit=" + data;
    navigator.clipboard.writeText(url)
      .then(() => toast("Share link copied", btn))
      .catch(() => toast("Couldn't copy the link", btn));
  } catch {
    toast("Couldn't create link");
  }
}

/* ---------------- Sound ---------------- */
const _url = (p) => (browserAPI?.runtime?.getURL ? browserAPI.runtime.getURL(p) : p);
// The 9 shared effects (test bank under sounds/fx). [id, label, file]. They stay available alongside
// each event's own candidates; every choice is shaped live with the pitch + speed knobs, so the old
// sped-up duplicate files are gone: one source per sound, tuned per event. See EVENT_SOUNDS /
// SOUND_EVENTS / fxConfig.
const FX_SOUNDS = [
  ["01", "Sound 01", "sounds/fx/chess_sound_01.wav"],
  ["02", "Sound 02", "sounds/fx/chess_sound_02.wav"],
  ["03", "Sound 03", "sounds/fx/chess_sound_03.wav"],
  ["04", "Sound 04", "sounds/fx/chess_sound_04.wav"],
  ["05", "Sound 05", "sounds/fx/chess_sound_05.wav"],
  ["06", "Sound 06", "sounds/fx/chess_sound_06.wav"],
  ["07", "Sound 07", "sounds/fx/chess_sound_07.wav"],
  ["08", "Sound 08", "sounds/fx/chess_sound_08.wav"],
  ["09", "Sound 09", "sounds/fx/chess_sound_09.wav"],
];
// Dedicated candidate cues per event (packaged under sounds/<event>/). Castle and check are edited
// derivatives of the Lichess recordings credited in ATTRIBUTIONS.md; brilliant is original synthesis.
const EVENT_SOUND_FILES = {
  check: [
    "01-firm-tap", "02-bright-tap", "03-deep-tap", "04-dry-snap", "05-weighted-snap",
    "06-tight-double", "07-rising-double", "08-heavy-answer", "09-clipped-double", "10-wide-warning",
    "11-snap-and-tick", "12-body-and-tick", "13-close-tick", "14-low-knock-tick", "15-capture-tick",
    "16-firm-alert", "17-bright-clack", "18-solid-strike", "19-dry-crack", "20-dense-snap",
    "21-warm-knock", "22-deep-clack", "23-muted-thump", "24-heavy-tap", "25-rounded-strike",
    "26-clear-accent", "27-sharp-knock", "28-crisp-impact", "29-light-snap", "30-bold-clack",
  ],
  castle: [
    "01-classic-pair", "02-quick-pair", "03-weighted-rook", "04-soft-pair", "05-long-step",
    "06-close-lock", "07-capture-lock", "08-low-lock", "09-dry-lock", "10-reverse-weight",
    "11-settle-pair", "12-brushed-pair", "13-compact-settle", "14-deep-settle", "15-firm-settle",
  ],
  brilliant: [
    "01-crystal-revelation", "02-golden-insight", "03-celestial-bloom", "04-royal-flourish", "05-neon-spark",
    "06-harp-turn", "07-breathed-wonder", "08-silver-seal", "09-orbit-rise", "10-velvet-impact",
  ],
};
// [id, label, file] per candidate. The brilliant cue's first candidate is the event's "default", so an
// untouched brilliant event resolves to Crystal Revelation instead of a Lichess move cue.
const EVENT_SOUNDS = Object.fromEntries(Object.entries(EVENT_SOUND_FILES).map(([event, names]) => [event,
  names.map((name, index) => [event === "brilliant" && index === 0 ? "default" : event + "-" + name,
    name.slice(0, 2) + " · " + name.slice(3).split("-").map(word => word[0].toUpperCase() + word.slice(1)).join(" "),
    `sounds/${event}/${name}.wav`]),
]));
// Board events that get their own sound + knobs. [key, label, defaultFile]. "default" maps the event
// to defaultFile — the stock Lichess cue for move/capture/check/castle (shown as "Lichess"), Crystal
// Revelation for the brilliant cue — and stays pitch/speed-tunable so you can A/B it.
const SOUND_EVENTS = [
  ["move", "Move", "sounds/move-self.mp3"],
  ["capture", "Capture", "sounds/capture.mp3"],
  ["check", "Check", "sounds/Check.mp3"],
  ["castle", "Castle", "sounds/Castling.mp3"],
  ["brilliant", "Brilliant move", "sounds/brilliant/01-crystal-revelation.wav"],
];
const _fxFileById = (id, ev) => ([...(EVENT_SOUNDS[ev] || []), ...FX_SOUNDS].find(([x]) => x === id) || [])[2] || null;
const _eventDef = (ev) => SOUND_EVENTS.find(([k]) => k === ev) || SOUND_EVENTS[0];
// Per-event config { snd, pitch, speed, volume }, with safe fallbacks for old/missing stored
// settings. "none" is a valid choice: the event is silent.
function fxConfig(ev) {
  const c = (S.settings.soundFx && S.settings.soundFx[ev]) || {};
  const snd = c.snd === "default" || c.snd === "none" || _fxFileById(c.snd, ev) ? c.snd : "default";
  return { snd, pitch: Number.isFinite(+c.pitch) ? +c.pitch : 0, speed: +c.speed > 0 ? +c.speed : 1,
    volume: Number.isFinite(+c.volume) ? Math.max(0, Math.min(100, +c.volume)) : 100 };
}
function setFx(ev, field, val) {
  // Write fresh objects rather than mutating in place — S.settings.soundFx may still be aliased to the
  // shared DEFAULT_SETTINGS object (settings are loaded with a shallow spread).
  const fx = { ...(S.settings.soundFx || {}) };
  fx[ev] = { ...fxConfig(ev), [field]: val };
  S.settings.soundFx = fx;
  browserAPI.storage.local.set({ settings: settingsForStorage() });
}
// Resolve an event's chosen sound to a packaged URL (null when the event is switched off).
function fxUrl(ev) {
  const cfg = fxConfig(ev);
  if (cfg.snd === "none") return null;
  if (cfg.snd === "default") return _url(_eventDef(ev)[2]);
  return _url(_fxFileById(cfg.snd, ev) || _eventDef(ev)[2]);
}
// Master volume (0–1) for every sound the extension plays — driven by the "Volume" slider.
function masterVol() {
  const v = S.settings.soundVolume;
  return (v == null ? 100 : Math.max(0, Math.min(100, v))) / 100;
}

/* --- Web Audio engine: lets the pitch & speed knobs reshape one source sound instead of shipping a
   pre-rendered file per speed. The two knobs are independent: pitch shifts the tone, speed sets the
   duration. We get that by time-stretching the buffer (WSOLA) by pitchRatio/speed, then resampling it
   at pitchRatio on playback — net pitch = pitchRatio, net duration = original/speed. At the default
   knobs (0 st, 1.00×) stretch is 1 and the sound plays untouched, so stock cues stay pristine. */
let _actx = null;
function audioCtx() {
  if (!_actx) { try { _actx = new (window.AudioContext || window.webkitAudioContext)(); } catch {} }
  return _actx;
}
const _bufferCache = new Map();   // url → Promise<AudioBuffer> (raw decoded source)
function loadBuffer(url) {
  if (!_bufferCache.has(url)) {
    _bufferCache.set(url, fetch(url).then((r) => r.arrayBuffer()).then((a) => audioCtx().decodeAudioData(a)));
  }
  return _bufferCache.get(url);
}
// WSOLA time-stretch: returns a new AudioBuffer `ratio`× as long (ratio>1 = longer/slower), keeping
// pitch. Overlap-adds Hann-windowed grains, sliding each within a small seek window to the spot that
// best continues the previous grain — which keeps transient clicks from smearing into an echo.
function wsolaStretch(buf, ratio) {
  const ctx = audioCtx(), sr = buf.sampleRate, chs = buf.numberOfChannels;
  const frame = Math.max(128, Math.round(sr * 0.04));   // ~40 ms grain
  const Hs = Math.round(frame / 2);                       // synthesis hop (50% overlap)
  const Ha = Math.max(1, Math.round(Hs / ratio));        // analysis hop
  const seek = Math.round(sr * 0.008);                   // ±8 ms similarity search
  const win = new Float32Array(frame);
  for (let i = 0; i < frame; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frame - 1));
  const outLen = Math.max(frame, Math.round(buf.length * ratio)) + frame;
  const out = ctx.createBuffer(chs, outLen, sr);
  for (let c = 0; c < chs; c++) {
    const inp = buf.getChannelData(c), o = out.getChannelData(c), nrm = new Float32Array(outLen);
    let aPos = 0, sPos = 0, natural = 0, last = 0;
    while (aPos + frame + seek < inp.length && sPos + frame < outLen) {
      let off = 0;
      if (sPos > 0) {                                      // align grain to the natural continuation
        let best = -Infinity;
        const lo = Math.max(-seek, -aPos), hi = Math.min(seek, inp.length - frame - aPos);
        for (let d = lo; d <= hi; d++) {
          let acc = 0;
          for (let k = 0; k < frame; k += 4) acc += inp[aPos + d + k] * inp[natural + k];
          if (acc > best) { best = acc; off = d; }
        }
      }
      const start = aPos + off;
      for (let i = 0; i < frame; i++) { o[sPos + i] += inp[start + i] * win[i]; nrm[sPos + i] += win[i]; }
      natural = Math.min(start + Hs, inp.length - frame - 1);
      last = sPos + frame; sPos += Hs; aPos += Ha;
    }
    for (let i = 0; i < outLen; i++) if (nrm[i] > 1e-6) o[i] /= nrm[i];
    if (c === chs - 1 && last && last < outLen) return sliceBuffer(out, last);
  }
  return out;
}
function sliceBuffer(buf, len) {
  const ctx = audioCtx(), out = ctx.createBuffer(buf.numberOfChannels, len, buf.sampleRate);
  for (let c = 0; c < buf.numberOfChannels; c++) out.copyToChannel(buf.getChannelData(c).subarray(0, len), c);
  return out;
}
// Cache the processed (stretched) buffer + playback rate per url|pitch|speed so rapid nav scrubbing
// doesn't re-run WSOLA on every step.
const _fxCache = new Map();
function processedFx(url, pitch, speed) {
  const key = url + "|" + pitch + "|" + speed;
  if (_fxCache.has(key)) return Promise.resolve(_fxCache.get(key));
  const rate = Math.pow(2, pitch / 12);                  // pitch multiplier (semitones)
  const stretch = rate / speed;                          // WSOLA factor → final duration = orig/speed
  return loadBuffer(url).then((buf) => {
    const fx = { buffer: Math.abs(stretch - 1) < 1e-3 ? buf : wsolaStretch(buf, stretch), rate };
    _fxCache.set(key, fx);
    return fx;
  });
}
// Play an event's sound now (no throttle) — used for the move board and settings previews.
function triggerFx(ev) {
  const ctx = audioCtx();
  if (!ctx) return;
  const cfg = fxConfig(ev);
  if (cfg.snd === "none") return;               // this event is switched off
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  processedFx(fxUrl(ev), cfg.pitch, cfg.speed).then((fx) => {
    const src = ctx.createBufferSource(), gain = ctx.createGain();
    src.buffer = fx.buffer; src.playbackRate.value = fx.rate;
    gain.gain.value = masterVol() * (cfg.volume / 100);
    src.connect(gain).connect(ctx.destination);
    src.start();
  }).catch(() => {});
}
// Fast-scrub feel (holding ←/→): nav events fire quicker than a click can ring out. Throttle the cue
// to a tidy cadence; Web Audio is naturally polyphonic so overlapping plays don't garble.
const NAV_SOUND_GAP = 55;   // ms — min spacing between consecutive nav click sounds
let _lastNavSound = 0, _lastNavStep = 0;
function playEvent(ev) {
  if (!S.settings.sound) return;
  const now = performance.now();
  if (now - _lastNavSound < NAV_SOUND_GAP) return;   // throttle machine-gun key-repeat
  _lastNavSound = now;
  triggerFx(ev);
}
// True when this step lands quicker than a slide would take, so the caller should snap, not animate.
function navFastScrub() {
  const now = performance.now();
  const fast = now - _lastNavStep < animDuration() + 30;
  _lastNavStep = now;
  return fast;
}
// Pick the event for a SAN string. Priority: capture > check/mate > castle > plain move.
function sanSound(san) {
  san = san || "";
  if (/x/.test(san)) return "capture";
  if (/[+#]/.test(san)) return "check";
  if (/^[O0]-[O0]/.test(san)) return "castle";
  return "move";
}
// Play the move sound for the position you land on (capture/check/castle/move, from its SAN).
// Navigating FORWARD to a move already classified brilliant plays the brilliant cue instead of the
// SAN cue (unless that event is Off); undoing a move never celebrates it, and practice keeps its own
// cues (the category there is not a review verdict yet).
function playMoveSound(ply, forward = true) {
  if (!S.settings.sound || ply < 1 || !S.positions[ply]) return;
  const brilliant = forward && !S.practice && S.classif?.[ply] === "brilliant" && fxConfig("brilliant").snd !== "none";
  playEvent(brilliant ? "brilliant" : sanSound(S.positions[ply].san));
}
// The practice mistake cue is fixed to Incorrect.
let _wrongAudio = null;
function playWrongSound() {
  if (!S.settings.sound) return;
  if (!_wrongAudio) _wrongAudio = new Audio(_url("sounds/Wrong/Incorrect.mp3"));
  try { _wrongAudio.volume = masterVol(); _wrongAudio.currentTime = 0; _wrongAudio.play().catch(() => {}); } catch {}
}

/* ---------------- State ---------------- */
const S = {
  pgn: "", headers: {}, meta: {},
  positions: [], clocks: [], evals: [], bests: [],
  classif: [], accMove: [], moveGrades: [], _sacCache: [], _offers: [], _forcedCache: [], brilliantChecks: [],
  motifs: [], // per-ply tactical motifs (display-only, never scoring evidence)
  players: { w: {}, b: {} }, meSide: "w",
  // acc = displayed (category-based) accuracy; accElo = win%-based accuracy that feeds the Elo estimate.
  acc: { w: null, b: null }, accElo: { w: null, b: null }, counts: { w: {}, b: {} },
  phaseAcc: { w: {}, b: {} },
  bookCount: 0, opening: null, verdict: "Analyzing …",
  idx: 0, total: 0, flipped: false,
  // `progress` is the contiguous prefix that is safe to navigate to while a batch is
  // still running. `completed` is the total number of game plies already returned by
  // any worker. They differ when parallel workers finish out of order.
  analyzing: true, progress: 0, completed: 0, analysisError: null, userArrows: [], userMarks: [], qbreakExpanded: false, accuracyPage: 0,
  // Collapsible settings sections: open/closed state, keyed by section title.
  setOpen: {},
  settings: { ...DEFAULT_SETTINGS },
  layout: structuredClone(DEFAULT_LAYOUT), layoutMode: "auto",
  evalEngines: [], autoTimer: null,
  // Re-analysis + analysis mode
  batchGen: 0, settingsTab: "visual", analyzedMultipv: null,
  analysisMode: false, variation: null, savedVars: [], liveEngine: null, liveEnginePromise: null, liveEngineGeneration: 0, liveError: null, liveToken: 0, panelToken: 0, _panelCache: null, selectedSq: null,
  // The build that is ACTUALLY running (set by createEngine; may differ from settings.enginePath if
  // the chosen build failed to load and we fell back). The Engine tab shows this, not the selection.
  activeEngineBuild: null, engineFallbackBuild: null,
  // Native helper availability, for the Build row hint. `nativeStatus` is the last probe result
  // (null = not probed yet), `nativeProbe` the in-flight promise so we never probe twice.
  nativeStatus: null, nativeProbe: null,
  // Circuit breaker for repeated native start failures in this session (reset by Recheck/success).
  nativeFailures: 0, nativeTripped: false,
  // Diagnostics self-test state (transient): { running, lines[], error }.
  nativeDiag: null,
  // What the native helper really launched ({name, verified}) and why the last native start failed.
  nativeEngineInfo: null, nativeFailure: null,
  // "Play best moves from here": auto-walk that re-analyzes each position and plays the engine's
  // best move until mate/draw or the user takes over. Token invalidates an in-flight walk.
  bestWalkToken: 0, bestWalking: false,
  // Side-by-side engine comparison: per-position results from other engine builds.
  // Display-only — never scoring evidence. Keyed by ply index.
  engineComparison: null,
  engineComparisonIdx: null,
  // A comparison search for some position is still running (the row says so instead of staying blank).
  engineComparisonPending: false,
  // Commentary coach: the loaded phrase bank (null = plain lines). _turnPly caches the game's
  // biggest-swing ply for the "turning point" line.
  coach: null, _turnPly: null,
  // Mistake-practice session (null when inactive). "Show the threat" helper engine + cache.
  practice: null, helperEngine: null, threatCache: new Map(),
  // Practice hint squares (the engine's best move) — shown after 3 failed attempts.
  practiceHint: null,
  // Library (left hover-sidebar): the saved games + the active sort/filter selection.
  library: [], libraryCount: 0, libraryFilteredCount: 0, libraryRoom: LIBRARY_LIMIT, libraryNonOwnerCount: 0,
  libSort: "history", libResult: "all", libType: "all", libPage: 0,
  libraryNotice: "", ownerStatus: "unknown", ownerSource: "unknown",
  // Section rail: Review / Learn / Playstyle. "review" shows the normal analysis panels;
  // "playstyle" shows aggregated library stats; "learn" is a placeholder.
  section: "review", playstyleStats: null,
  // Reorganize mode (drag/resize panels) — off by default each load; the layout itself persists.
  reorganize: false,
};
let UI = {};
let sqByName = {};
// References to the loader/counter nodes so the panels can be updated in place during
// the analysis — so the CSS animation doesn't restart for each analyzed move.
let revRefs = null;
let statsRefs = null;

/* ---------------- Active position (mainline vs. analysis mode) ----------------
   In analysis mode the shown position + eval + engine data come from the variation;
   otherwise from the mainline's caches. The renderers use these accessors, so they
   work the same in both modes. */
function activePos() {
  return S.analysisMode && S.variation ? S.variation.positions[S.variation.idx] : S.positions[S.idx];
}
function activeEval() {
  return S.analysisMode && S.variation ? (activePos().eval ?? null) : S.evals[S.idx];
}
// Best-move data for the current view. In analysis mode: the current position's
// live analysis. On the mainline: the position BEFORE the played move (the alternative).
// A live board being played follows the analysis-mode rule: the position in view.
function activeBest() {
  if (S.analysisMode && S.variation) return activePos().best || null;
  // Live board: the position in view IS the position being played, so the arrow and engine panel
  // describe it. (A finished review looks one ply back: there the arrow shows what was missed.)
  if (isLiveBoard()) return S.bests[S.idx] || null;
  return S.idx > 0 ? S.bests[S.idx - 1] : null;
}

/* ---------------- Loading + PGN ---------------- */
async function loadJob() {
  const jobId = location.hash.replace(/^#/, "");
  // Screen-size preview: the payload rides in the launch snapshot (or the sample game).
  if (VIEWPORT_PREVIEW) {
    const snapshot = screenPreviewSnapshot();
    return snapshot?.job?.pgn ? snapshot.job : structuredClone(PREVIEW_SAMPLE);
  }
  // No job → the blank workspace (upstream's launch mode, adopted 2026-12-22): the review
  // archive lives there. Every game-opening flow seeds a job, so this is the direct-visit /
  // new-tab path — it shows a workspace instead of an error.
  if (!jobId) return { source: "blank", analysis: null };

  // Explore mode: standalone Lichess-style analysis board
  if (jobId === "explore") {
    const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    return {
      pgn: `[SetUp "1"]\n[FEN "${startFen}"]\n\n*`,
      meta: { explore: true },
      source: "explore",
    };
  }

  const key = `job:${jobId}`;
  // The one-shot storage handoff is removed after startup. Keep the current game's
  // lightweight payload in this tab's session so Reload still works, including after the
  // user switches to a different library game.
  try {
    const session = JSON.parse(window.sessionStorage.getItem(key));
    if (session && typeof session.pgn === "string") return session;
  } catch { /* Unavailable or corrupt session storage: use the launch handoff. */ }
  // Live board: a normal game whose move list grows as it is played. Unlike Explore it is not a
  // variation board - every played move is appended to the mainline, so the standard review panels
  // (eval graph, accuracy, Elo and the per-phase estimates) work exactly as they do for a fetched
  // game. A reload of the tab resumes the game stored above; a fresh tab starts a new one.
  if (jobId === "live") return freshLivePayload();

  const data = await browserAPI.storage.local.get(key);
  const payload = data[key];
  if (!payload) throw new Error("Analysis data not found (open via the popup).");
  // NOTE: Do NOT remove the job here — two-phase load: keep it until applyGame succeeds,
  // so a failed initialization (corrupt PGN, engine crash, etc.) leaves the data for a retry.
  return payload;
}
function rememberReviewJob() {
  const jobId = location.hash.replace(/^#/, "");
  if (!jobId || !S.pgn) return false;
  try {
    // Analysis is looked up separately using the current scoring/settings key.
    window.sessionStorage.setItem(`job:${jobId}`, JSON.stringify({ pgn: S.pgn, meta: S.meta }));
    return true;
  } catch { return false; }
}

/* ---------------- Live board helpers ----------------
   A live game is an ordinary PGN that starts empty and grows one move at a time. Building the PGN
   text (rather than patching S.positions directly) keeps one source of truth: applyGame() can
   rebuild the exact same game from it, which is how a finished live game becomes a normal review
   and a saved library entry. */
function liveDateStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
}
function livePgnText(cfg, positions, result) {
  const c = cfg || {};
  const esc = (v) => String(v == null ? "" : v).replace(/"/g, "'");
  const headers = [
    ["Event", c.event || "Live analysis"],
    ["Site", "Chess Review"],
    ["Date", c.date || liveDateStamp()],
    ["Round", "-"],
    ["White", c.white || "White"],
    ["Black", c.black || "Black"],
    ["Result", result || "*"],
  ].map(([k, v]) => `[${k} "${esc(v)}"]`).join("\n");
  // SAN move text in number pairs: "1. e4 e5 2. Nf3". Ply i is 1-based; White moves on odd plies.
  const out = [];
  const list = positions || [];
  for (let i = 1; i < list.length; i++) {
    const p = list[i];
    if (i % 2 === 1) out.push(`${(i + 1) / 2}.`);
    if (p && p.san) out.push(p.san);
  }
  const moves = out.join(" ");
  return `${headers}\n\n${moves ? moves + " " : ""}${result || "*"}\n`;
}
function freshLivePayload() {
  const cfg = { event: "Live analysis", white: "White", black: "Black", date: liveDateStamp() };
  return { pgn: livePgnText(cfg, [], "*"), meta: { live: true, liveCfg: cfg }, source: "live" };
}
// True only while the board is a game in progress. A finished live game keeps meta.live (so it can
// still be recognised in the library) but sets liveOver, which routes it through the normal review.
function isLiveBoard() { return S.meta?.live === true && S.meta?.liveOver !== true; }
function liveCfg() { return S.live || S.meta?.liveCfg || {}; }
function liveDrawKind(chess) {
  if (chess.isCheckmate()) return "checkmate";
  if (chess.isDraw()) return "draw";
  return undefined;
}
function parseHeaders(pgn) {
  const h = {}; const re = /\[(\w+)\s+"([^"]*)"\]/g; let m;
  while ((m = re.exec(pgn))) h[m[1]] = m[2];
  return h;
}
function parseClocks(pgn) {
  const chess = new Chess(); chess.loadPgn(pgn);
  const comments = new Map(chess.getComments().map(({ fen, comment }) => [fen, comment]));
  // Clock tags are optional. Match comments to their actual mainline positions
  // rather than shifting every later clock when one move has no tag.
  return [null, ...chess.history({ verbose: true }).map(move => {
    const m = (comments.get(move.after) || "").match(/\[%clk\s+([\d:.]+)\]/);
    if (!m) return null;
    let t = m[1].split(".")[0];
    const p = t.split(":").map(Number);
    if (p.length === 3) t = `${p[0] * 60 + p[1]}:${String(p[2]).padStart(2, "0")}`;
    return t;
  })];
}
// Variants: the bundled Stockfish plays standard chess AND Chess960 (including custom start
// positions), so games in those are reviewable; every other variant changes what a legal move or
// a win is and is refused up front by name (upstream's lib/variant.js, adopted 2026-12-22 — this
// replaced the old standard-only header check AND the interim headerless-960 refusal from the
// chess.js adoption slice).
function buildPositions(pgn) {
  assertReviewableVariant({ pgn });
  const c = new Chess(); c.loadPgn(pgn);
  const moves = c.history({ verbose: true });
  // No moves → keep whatever position the PGN set up (a [FEN] header for a pasted FEN), not the
  // standard start. With moves, the start is the position before the first one.
  const startFen = moves.length ? moves[0].before : c.fen();
  
  // Replay the game move by move to track draw conditions at each position.
  // This correctly detects threefold repetition, 50-move rule, etc.
  const pos = [];
  const replay = new Chess(startFen);
  
  function getDrawType(chess) {
    if (chess.isCheckmate()) return "checkmate";
    if (chess.isStalemate()) return "stalemate";
    if (chess.isDrawByFiftyMoves()) return "fifty-move";
    if (chess.isInsufficientMaterial()) return "insufficient-material";
    if (chess.isThreefoldRepetition()) return "threefold";
    return null;
  }
  
  // Initial position
  const startDraw = getDrawType(replay);
  pos.push({ fen: startFen, san: null, draw: startDraw });
  
  for (const mv of moves) {
    replay.move({ from: mv.from, to: mv.to, promotion: mv.promotion });
    const fen = mv.after;
    
    const draw = getDrawType(replay);
    // A Chess960 castle is recorded king-takes-rook; the squares the UI highlights and badges
    // belong to the KING's move, so `to` carries kingTo and the raw recorded square rides along
    // as castleTo (the follow-the-mainline check accepts either played shape — upstream's
    // isLegalTarget rule). For standard moves kingTo === to, so this is a no-op there.
    pos.push({ fen, san: mv.san, from: mv.from, to: mv.kingTo || mv.to, castleTo: mv.kingTo && mv.kingTo !== mv.to ? mv.to : null, color: mv.color, promotion: mv.promotion || "", captured: mv.captured || "", draw });
  }
  return pos;
}
// UCI move history from the game's start (or its [FEN] setup) to ply `idx`. Stockfish needs the
// moves — not just the resulting FEN — to see repetitions and the 50-move clock, so a position is
// evaluated in the context it was actually reached in. Also used to key the search cache so a board
// reached through one line is never served a result computed for a different line/game.
//
// The history is windowed to the last SEARCH_HISTORY_MAX plies. The native helper rejects anything
// over 1024 moves, and one rejection used to abort the whole batch ("rejected an over-long move
// history") for any very long game. Truncating is lossless for the search: the window starts from
// the FEN of its first position (which carries the 50-move clock and castling/ep state), and a
// position can only repeat one reached since the last pawn move or capture — always far closer
// than 1000 plies back — so no repetition is ever hidden by the cut.
const SEARCH_HISTORY_MAX = 1000;
function searchHistory(positions, idx = positions.length - 1, maxMoves = SEARCH_HISTORY_MAX) {
  const start = Math.max(0, idx - maxMoves);
  return {
    initialFen: positions[start].fen,
    moves: positions.slice(start + 1, idx + 1).map((p) => p.from + p.to + (p.promotion || "")),
  };
}
function deriveOpening(h) {
  const eco = h.ECO || "";
  let name = h.Opening || "";
  if (!name && h.ECOUrl) {
    // Chess.com's URL slug often contains the whole variation ("Indian-Game...3.e3-d5-4.Nf3"),
    // not just the name. Cut off the move tail (from "..." or a " <number>." move number).
    name = decodeURIComponent(h.ECOUrl.split("/").pop() || "")
      .replace(/-/g, " ")
      .replace(/(\.{2,}|\s+\d+\.).*$/s, "")
      .trim();
  }
  return eco || name ? { eco, name } : null;
}
function derivePlayers(h, meta, username) {
  const res = h.Result || meta.result || "";
  // An identity resolver that positively found nobody must not be overridden by a stored handle.
  const me = meta.playerKnown === false ? "" : (meta.myName || username || "").toLowerCase();
  // country = flag basename ("US", "GB_ENG") resolved from the chess.com country id the page
  // scraped, or null when we have no flag for it → the avatar falls back to the username initial.
  // countryName labels the flag's hover tooltip.
  const w = { name: h.White || meta.white?.user || "White", rating: h.WhiteElo || "", result: res, country: flagCodeForCountryId(meta.white?.countryId), countryName: countryNameForId(meta.white?.countryId) };
  const b = { name: h.Black || meta.black?.user || "Black", rating: h.BlackElo || "", result: res, country: flagCodeForCountryId(meta.black?.countryId), countryName: countryNameForId(meta.black?.countryId) };
  let meSide = "w";
  if (me && b.name.toLowerCase() === me && w.name.toLowerCase() !== me) meSide = "b";
  const playerKnown = !!me && (w.name.toLowerCase() === me) !== (b.name.toLowerCase() === me);
  return { players: { w, b }, meSide, playerKnown };
}
// Identity fallback for a launch with no stored/typed handle: infer the account from local game
// history so the review can still seat and annotate the game around the right player. An explicit
// page identity (meta.myName / meta.playerKnown) or a stored handle always wins, and an explore
// board has no player at all. The history itself is written by applyGame via rememberAnalyzedGame.
function inferUsername(store, payload) {
  const meta = payload?.meta || {};
  if (meta.myName != null || meta.playerKnown != null || meta.explore === true) return "";
  const seen = historyGame(payload);
  return (seen && inferredPlayer(store, seen.site, seen)) || "";
}

/* ---------------- Math ---------------- */
// Convert score to centipawns, preserving mate distance.
// Mate scores are mapped to large but finite values: mate in N → ±(10000 - N*100)
// This preserves the ordering: Mate in 1 > Mate in 2 > ... > large advantage
function scoreToCp(s) {
  if (!s) return 0;
  if (s.mate != null) {
    const m = s.mate;
    // Cap at reasonable distance to avoid overflow; mate > 50 treated as "mate in many"
    const dist = Math.min(Math.abs(m), 50);
    return m > 0 ? 10000 - dist * 100 : -10000 + dist * 100;
  }
  return s.cp;
}
function whiteRel(score, fen) {
  if (!score) return null;
  const flip = fen.split(" ")[1] === "b" ? -1 : 1;
  return score.mate != null ? { mate: score.mate * flip } : { cp: score.cp * flip };
}
// Terminal positions (checkmate/stalemate/draw) must not be read from the engine: a mate
// position has no legal moves, and Stockfish typically reports "score mate 0" — an unsigned
// zero, which would otherwise always be interpreted as the same side (wrong eval bar on mate).
// We decide the result directly from the board and return a white-relative score.
// Uses pre-computed draw info from S.positions when available to correctly detect
// threefold repetition, 50-move rule, etc.
function terminalScore(fen, plyIndex) {
  // Try to find the position in S.positions to use pre-computed draw info
  if (plyIndex != null && S.positions && S.positions[plyIndex]) {
    const pos = S.positions[plyIndex];
    if (pos.fen === fen && pos.draw) {
      if (pos.draw === "checkmate") return { mate: fen.split(" ")[1] === "w" ? -1 : 1 };
      if (pos.draw !== "checkmate") return { cp: 0 }; // stalemate, fifty-move, insufficient-material, threefold
    }
  }
  
  // Fallback: try to find by FEN in all positions (for variation positions, etc.)
  if (S.positions) {
    const found = S.positions.find((p) => p.fen === fen);
    if (found && found.draw) {
      if (found.draw === "checkmate") return { mate: fen.split(" ")[1] === "w" ? -1 : 1 };
      if (found.draw !== "checkmate") return { cp: 0 };
    }
  }
  
  // Last resort: create Chess instance (won't detect threefold correctly without history)
  let c; try { c = new Chess(fen); } catch { return null; }
  if (c.isCheckmate()) return { mate: fen.split(" ")[1] === "w" ? -1 : 1 };
  if (c.isDraw()) return { cp: 0 };
  return null;
}
function winPct(cp) { return 50 + 50 * (2 / (1 + Math.exp(-calWinK() * cp)) - 1); }
function moverWin(wr, mover) { const wp = winPct(scoreToCp(wr)); return mover === "w" ? wp : 100 - wp; }
// Move categories are annotations on EXPECTED POINTS (the public outcome curve of the engine that
// searched the position), never on raw centipawns, and they never feed accuracy or rating.
// Stockfish 19 builds use Lichess's public curve; Stockfish 18 uses the public model's fitted curve.
// Without a public model (it failed to load) the earlier win% curve is used.
function annotationOutcome(i, state) {
  const build = state.bests[i - 1]?.calibration?.build || S.engineFallbackBuild || S.activeEngineBuild || state.settings.enginePath;
  return isSf19Build(build) ? SF19_OUTCOME : PUBLIC_CALIB?.quality?.outcome;
}
function annotationPoints(score, i, state) {
  const outcome = annotationOutcome(i, state);
  try { return outcome ? 100 * expectedPoints(score, outcome) : winPct(scoreToCp(score)); } catch { return null; }
}
// Completed review decisions use best and played scores from one original root.
// Position evaluations remain useful for streamed/variation annotations only.
function annotationPair(i, state) {
  const root = state.bests[i - 1], p = state.positions[i];
  const played = p.from + p.to + (p.promotion || "");
  const valid = score => score?.mate != null ? Number.isInteger(score.mate) && score.mate !== 0 : Number.isFinite(score?.cp);
  if (root && Object.hasOwn(root, "playedScore")) {
    const best = root.score, actual = root.bestmove === played ? best : root.playedScore;
    return valid(best) && valid(actual) ? {best, played: actual, paired: true} : null;
  }
  if (!state.evals[i - 1] || !state.evals[i]) return null;
  const sign = p.color === "w" ? 1 : -1;
  const relative = score => score.mate != null ? {mate: score.mate * sign} : {cp: score.cp * sign};
  const lines = root?.lines || [], top = lines.find(line => line.multipv === 1) || lines[0];
  const actual = lines.find(line => (line.pv || "").split(" ")[0] === played);
  // Check the line actually supplying the played score, including in variations.
  // A valid root top does not make an older or bounded secondary score exact.
  if (actual) {
    const first = (top?.pv || "").split(" ")[0];
    if (!top || top.bound !== "exact" || actual.bound !== "exact"
      || !Number.isInteger(top.depth) || top.depth <= 0 || actual.depth !== top.depth
      || top.multipv !== 1 || !root.bestmove || first !== root.bestmove
      || !Number.isInteger(actual.multipv) || (played === first ? actual.multipv !== 1 : actual.multipv < 2)) return null;
    try {
      const legal = new Chess(state.positions[i - 1].fen).moves({ verbose: true }).map(move => move.lan);
      if (!legal.includes(first) || !legal.includes(played)) return null;
    } catch { return null; }
  }
  const best = top?.score || relative(state.evals[i - 1]);
  const after = actual?.score || relative(state.evals[i]);
  return valid(best) && valid(after) ? {best, played: after, paired: false} : null;
}
function decisionScore(i, which, mover, state) {
  const score = state.annotationEvidence?.[i]?.[which];
  if (!score) return null;
  const sign = state.positions[i].color === mover ? 1 : -1;
  return score.mate != null ? {mate: score.mate * sign} : {cp: score.cp * sign};
}
function decisionPawns(i, which, mover, state) {
  const score = decisionScore(i, which, mover, state);
  return score ? scoreToCp(score) / 100 : null;
}
function decisionMate(i, which, mover, state) {
  return decisionScore(i, which, mover, state)?.mate ?? null;
}
// Classify a move from the win% drop. "best" is given ONLY when the move actually is
// the engine's top move (isTop) — so the label always matches the best-move arrow. A
// near-optimal move that isn't #1 becomes "excellent"/"good" (standard grading).
// Thresholds follow the standard "expected points" model, applied to
// Move accuracy (0–100) from the win% loss, for the win%-based game accuracy that feeds the Elo estimate.
function moveAccuracy(d) { const m = calMoveAcc(); return Math.max(0, Math.min(100, m.a * Math.exp(-m.b * d) - m.c)); }

// --- Game accuracy (win%-based) ---
// The simple average overestimates (many quiet ≈100% moves pull the average up).
// Instead we blend a volatility-weighted average with the harmonic
// mean (the latter punishes low values hard) → steadier, more realistic numbers.
function stdev(arr) {
  if (arr.length < 2) return 0;
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  return Math.sqrt(arr.reduce((a, b) => a + (b - m) * (b - m), 0) / arr.length);
}
function harmonicMean(arr) {
  const v = arr.filter((x) => x > 0);
  if (!v.length) return 0;
  return v.length / v.reduce((a, b) => a + 1 / b, 0);
}
function weightedMean(vals, wts) {
  let sw = 0, swv = 0;
  for (let i = 0; i < vals.length; i++) { sw += wts[i]; swv += wts[i] * vals[i]; }
  return sw > 0 ? swv / sw : (vals.reduce((a, b) => a + b, 0) / (vals.length || 1));
}
// Weighted power mean with an outlier floor — the tuned aggregation family (p=-1 harmonic,
// p→1 arithmetic). Used when calibration.json selects agg.mode "power".
function powerMean(vals, wts, p, floor = 0) {
  let sw = 0, s = 0;
  for (let i = 0; i < vals.length; i++) { const v = Math.max(1e-6, Math.max(floor, vals[i])); sw += wts[i]; s += wts[i] * Math.pow(v, p); }
  return sw > 0 ? Math.pow(s / sw, 1 / p) : 0;
}
// Volatility weight per ply = std.dev. of win% in a small window around the move (sharp positions
// weigh more), clamped. Shared by the whole-game AND the per-phase aggregation so both match.
function plyWeights(state = S) {
  const N = state.total;
  // White-relative win% per ply (carry-forward if an eval is still missing during analysis).
  const wp = new Array(N + 1).fill(50);
  for (let p = 0; p <= N; p++) wp[p] = state.evals[p] ? winPct(scoreToCp(state.evals[p])) : (p ? wp[p - 1] : 50);
  const win = Math.max(2, Math.min(8, Math.floor(N / 10)));
  const weight = new Array(N + 1).fill(1);
  for (let i = 1; i <= N; i++) {
    const seg = [];
    for (let j = Math.max(0, i - win); j <= Math.min(N, i); j++) seg.push(wp[j]);
    weight[i] = Math.max(CALIB?.volatility?.clampMin ?? 0.5, Math.min(CALIB?.volatility?.clampMax ?? 12, stdev(seg)));
  }
  return weight;
}
// The tuned aggregation family selected by calibration.json — applied identically to the game
// accuracy and to each phase (and its Elo). Learned ridge regression on per-move features is the
// closest match to the reference accuracy values; else tuned power-mean+floor; else the blend.
function aggregateAccuracy(vals, wts) {
  if (!vals.length) return null;
  const a = CALIB?.agg;
  if (a && a.mode === "learned" && a.learnedFeatures) return learnedAccuracy(vals, wts, a);
  if (a && a.mode === "power") return powerMean(vals, a.useVol ? wts : vals.map(() => 1), a.p, a.floor || 0);
  return (weightedMean(vals, wts) + harmonicMean(vals)) / 2;
}
// Return { w, b } game accuracy (0–100) or null per side.
function sideAccuracies(state = S) {
  const N = state.total;
  const weight = plyWeights(state);
  const acc = { w: [], b: [] }, wts = { w: [], b: [] };
  for (let i = 1; i <= N; i++) {
    if (state.accMove[i] == null) continue;
    const mv = state.positions[i].color;
    acc[mv].push(state.accMove[i]);
    wts[mv].push(weight[i]);
  }
  return { w: aggregateAccuracy(acc.w, wts.w), b: aggregateAccuracy(acc.b, wts.b) };
}
// Features of a side's floored per-move accuracies — must match tools/dataset/score-core.mjs.
const AGG_FEATURES = {
  bias: () => 1,
  mean: (v) => v.reduce((a, b) => a + b, 0) / v.length,
  harmonic: (v) => harmonicMean(v),
  wmean: (v, w) => weightedMean(v, w),
  min: (v) => Math.min(...v),
  p25: (v) => v.slice().sort((a, b) => a - b)[Math.floor(0.25 * v.length)],
  fracLt50: (v) => v.filter((x) => x < 50).length / v.length,
  fracLt30: (v) => v.filter((x) => x < 30).length / v.length,
  logn: (v) => Math.log(v.length),
};
function learnedAccuracy(accs, vols, a) {
  const vals = accs.map((v) => Math.max(a.floor || 0, v));
  const wts = a.useVol ? vols : vals.map(() => 1);
  let acc = 0;
  a.learnedFeatures.forEach((f, i) => { acc += (AGG_FEATURES[f] ? AGG_FEATURES[f](vals, wts) : 0) * a.learnedWeights[i]; });
  return Math.max(0, Math.min(100, acc));
}

/* ---------------- Move classification (adapted from Brilliant-Chess, MIT) -----------------------
   Copyright (c) 2025 Delo <https://github.com/wdeloo>.
   Full upstream copyright and permission notice: THIRD_PARTY_NOTICES.md.
   The category logic (top-tier … Blunder) is derived from that approach because it is more stable
   than our old win%-drop buckets — above all it uses a real, board-based SACRIFICE test,
   so a plain trade is never mistaken for a brilliancy (our old maxOpponentWin counted gross
   recapturable material and fired Brilliant on equal trades). Evals are read from our white-relative
   S.evals[] so the perspective is unambiguous; the original's cp/parity arithmetic is re-expressed
   in those terms. The win%-based accuracy (sideAccuracies) is kept untouched — it still feeds the Elo
   estimate — while the *displayed* accuracy is derived from these categories (see computeDerived). */
const SAC_VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
function _opp(c) { return c === "w" ? "b" : "w"; }
// Legal attackers (opponent) and defenders (mover) of `to`, mirroring Brilliant-Chess's
// getAttackersDefenders: defenders are counted AFTER a hypothetical capture so x-ray recaptures
// are seen. Returns { attackers, defenders } each as { squares, pieces, length }.
function getAttackersDefenders(chess, color, to) {
  const raw = chess.attackers(to, _opp(color));
  const legalAttackers = raw.filter((a) => chess.moves({ verbose: true }).some((m) => m.from === a && m.to === to));
  const attackersPieces = legalAttackers.map((a) => chess.get(a));
  let legalDefenders;
  if (raw.length === 1) {
    const t = new Chess(chess.fen());
    try { t.move({ from: raw[0], to }); } catch {}
    legalDefenders = t.attackers(to, color).filter((d) => t.moves({ verbose: true }).some((m) => m.from === d && m.to === to));
  } else {
    legalDefenders = chess.attackers(to, color).filter((d) => {
      for (const a of legalAttackers) {
        const t = new Chess(chess.fen());
        try { t.move({ from: a, to }); } catch {}
        if (!t.moves({ verbose: true }).some((m) => m.from === d && m.to === to)) return false;
      }
      return true;
    });
  }
  return {
    attackers: { squares: legalAttackers, pieces: attackersPieces, length: legalAttackers.length },
    defenders: { squares: legalDefenders, pieces: legalDefenders.map((d) => chess.get(d)), length: legalDefenders.length },
  };
}
// Material gain available to the side to move through captures on one square. Enumerating legal
// moves handles pins, king safety, x-rays and promotion recaptures. This is bounded local exchange
// evidence, not a tactical engine: checks/intermediate moves elsewhere belong to the engine eval.
// A side can stop exchanging only when a legal move outside this capture sequence exists.
function exchangeGain(chess, square, budget) {
  const memo = budget.memo || (budget.memo = new Map());
  const key = chess.fen().split(" ").slice(0, 4).join(" ") + ":" + square;
  if (memo.has(key)) return memo.get(key);
  if (++budget.nodes > budget.maxNodes) return null;
  if (!chess.get(square) || !chess.attackers(square, chess.turn()).length) { memo.set(key, 0); return 0; }
  const legal = chess.moves({ verbose: true });
  const captures = legal.filter(m => m.to === square && m.captured);
  if (!captures.length) { memo.set(key, 0); return 0; }
  let best = legal.length > captures.length ? 0 : -Infinity;
  for (const m of captures) {
    const reply = exchangeGain(new Chess(m.after), square, budget);
    if (reply == null) return null;
    const promotion = m.promotion ? SAC_VAL[m.promotion] - SAC_VAL.p : 0;
    best = Math.max(best, SAC_VAL[m.captured] + promotion - reply);
  }
  memo.set(key, best);
  return best;
}

// An attacked piece is voluntary only if some legal move could avoid its material loss. This
// includes moving it, removing the attacker, adding a defender, or an equal-value exchange.
function couldBeSaved(chess, square, color, budget = { nodes: 0, maxNodes: 128 }) {
  const piece = chess.get(square);
  if (!piece || piece.color !== color) return false;
  const legal = chess.moves({ verbose: true });
  if (!chess.attackers(square, _opp(color)).length && legal.some(m => m.from !== square)) return true;
  for (const m of legal.sort((a, b) => Number(a.from !== square) - Number(b.from !== square))) {
    const after = new Chess(m.after), to = m.from === square ? m.to : square;
    if (after.get(to)?.color !== color) continue;
    const gain = exchangeGain(after, to, budget);
    if (gain == null) return false;
    if (gain <= (SAC_VAL[m.captured] || 0)) return true;
  }
  return false;
}

function captureMaterial(move) {
  return (SAC_VAL[move.captured] || 0) + (move.promotion ? SAC_VAL[move.promotion] - SAC_VAL.p : 0);
}
// A short material-only search across ALL squares detects apparent sacrifices repaid by an
// immediate countercapture (or a short forcing capture sequence). Quiet check evasions are real
// moves, not permission to pass while checked. At the horizon, finish each local exchange rather
// than crediting a hanging queen/rook at face value. Mate/stalemate has no material reward here:
// the independent engine evidence still decides whether a lasting investment is sound.
function shortCaptureGain(chess, plies, budget) {
  const memo = budget.captureMemo || (budget.captureMemo = new Map());
  const key = chess.fen().split(" ").slice(0, 4).join(" ") + ":" + plies;
  if (memo.has(key)) return memo.get(key);
  if (++budget.nodes > budget.maxNodes) return null;
  const legal = chess.moves({ verbose: true });
  if (!legal.length) { memo.set(key, 0); return 0; }
  const mustEvade = plies > 0 && chess.isCheck();
  const candidates = legal.filter(m => m.captured || m.promotion || mustEvade);
  let best = legal.length > candidates.length ? 0 : -Infinity;
  for (const m of candidates) {
    const after = new Chess(m.after);
    const reply = plies > 0 ? shortCaptureGain(after, plies - 1, budget) : exchangeGain(after, m.to, budget);
    if (reply == null) return null;
    best = Math.max(best, captureMaterial(m) - reply);
  }
  memo.set(key, best);
  return best;
}
function hasLastingOffer(chess, square, credit, budget, offer = null) {
  const replies = chess.moves({ verbose: true });
  for (const m of replies.filter(m => m.to === square && m.captured)) {
    const accepted = new Chess(m.after);
    const recovery = shortCaptureGain(accepted, 3, budget);
    if (recovery == null) return false;
    const refunded = captureMaterial(m) - credit <= recovery;
    // A material-only exchange search can prefer taking the offered queen to delivering mate.
    // Allow this narrow exception only when acceptance is forced and the offerer has a quiet mate
    // immediately afterwards. The engine's paired score must independently confirm mate in two.
    if (refunded && !(replies.length === 1 && chess.isCheck()
      && accepted.moves({ verbose: true }).some(reply => !reply.captured && !reply.promotion && reply.san.endsWith("#")))) continue;
    if (offer) Object.assign(offer, {
      square, type: m.captured, mateOnly: refunded,
      forcedReply: replies.length === 1 ? m.lan : null,
      stalemate: accepted.isStalemate(),
    });
    return true;
  }
  return false;
}
// A voluntary offer of a non-pawn piece with a strictly positive local material cost. Material
// captured by the played move is credited first, so equal/profitable trades do not count. A rook
// for a minor and pawn can still count (one pawn net); there is no fitted sacrifice-size threshold.
// The opponent need not accept the offer in the game. Budget exhaustion withholds the annotation.
function isSacrifice(move, offer = null) {
  let after, before;
  try { after = new Chess(move.after); before = new Chess(move.before); } catch { return false; }
  if (before.turn() !== move.color || after.turn() !== _opp(move.color)) return false;
  const budget = { nodes: 0, maxNodes: 128 };
  const recoveryBudget = { nodes: 0, maxNodes: 512 };
  const captured = captureMaterial(move);
  let priorThreats = null;
  const targets = after.board().flat().filter(p => p && p.color === move.color
    && ["n", "b", "r", "q"].includes(p.type) && after.attackers(p.square, _opp(move.color)).length);
  for (const piece of targets) {
    const square = piece.square;
    const same = before.get(square)?.color === piece.color && before.get(square)?.type === piece.type;
    const source = same ? square : move.from;
    if (before.get(source)?.color !== piece.color || before.get(source)?.type !== piece.type) continue;
    const gain = exchangeGain(after, square, budget);
    if (gain == null) return false;
    if (gain <= captured) continue;
    if (same) {
      if (!priorThreats) {
        const fields = before.fen().split(" "); fields[1] = _opp(move.color); fields[3] = "-";
        priorThreats = new Chess(fields.join(" "));
      }
      const previousGain = exchangeGain(priorThreats, square, budget);
      if (previousGain == null) return false;
      if (gain - captured <= previousGain && !after.isCheck()) {
        let earlier;
        try { if (move.prior) earlier = new Chess(move.prior); } catch {}
        if (!earlier || earlier.turn() !== _opp(move.color)
          || earlier.get(square)?.color !== piece.color || earlier.get(square)?.type !== piece.type) continue;
        const earlierGain = exchangeGain(earlier, square, budget);
        if (earlierGain == null) return false;
        if (previousGain <= earlierGain) continue;
      }
    }
    if (couldBeSaved(before, source, move.color, budget)
      && hasLastingOffer(after, square, captured, recoveryBudget, offer)) return true;
  }
  return false;
}

// Independent annotation policy, deliberately not coefficients fitted to recorded ratings.
// clearlyWinningPawns was 5; +5.6 exchange sacrifices in a won-but-unfinished game (e.g. 38. Rxd4 in
// the 2026-11-21 Chess.com game) were rejected as "already won". A little looser at 6.
// 2026-11-22: Stockfish 19 scores the same won position about a pawn higher than Stockfish 18 (the
// 38. Rxd4 game: c4-c5 is +4.2 on SF18 but +5.4..+6.7 on SF19 at depth 22), so on SF19 the runner-up
// was always "also clearly winning" and the sacrifice could not be Brilliant. The runner-up test now
// uses its own, looser limit (alternativeWinningPawns, +8 after the Native engine scored the best
// alternative above +7), and a sound sacrifice that keeps a
// clear win (winningKeepPawns) and costs at most winningLossPawns against the best move counts even
// when the engine files it as Good or an Inaccuracy (a different engine rates the same move Excellent).
const BRILLIANT_POLICY = { minAfterPawns: -0.5, clearlyWinningPawns: 6, alternativeWinningPawns: 8,
  winningKeepPawns: 3, winningLossPawns: 2.5 };
function brilliantEligible(i, mover, std, wpDrop, state) {
  if (!Number.isFinite(wpDrop?.[i])) return false;
  const original = state.bests[i - 1];
  const root = annotationRoot(i - 1, state);
  const topLine = root?.lines?.find(line => line.multipv === 1) || root?.lines?.[0];
  const afterLine = state.bests[i]?.lines?.[0];
  const paired = state.annotationEvidence[i]?.paired;
  const originalTop = original?.lines?.find(line => line.multipv === 1) || original?.lines?.[0];
  if ([originalTop, topLine, paired ? null : afterLine]
    .some(line => line?.bound && line.bound !== "exact")) return false;

  const after = decisionPawns(i, "played", mover, state);
  const before = decisionPawns(i, "best", mover, state);
  const mateAfter = decisionMate(i, "played", mover, state);
  const mateBefore = decisionMate(i, "best", mover, state);
  if (!Number.isFinite(after) || !Number.isFinite(before)
    || (mateAfter != null ? mateAfter <= 0 : after < BRILLIANT_POLICY.minAfterPawns)) return false;

  // Keep the fork's additional allowance for a small-cost sacrifice that preserves a clear win.
  if (std[i] !== "excellent") {
    const stillWinning = mateAfter == null && mateBefore == null
      && after >= BRILLIANT_POLICY.winningKeepPawns
      && before - after <= BRILLIANT_POLICY.winningLossPawns;
    if (!stillWinning || (std[i] !== "good" && std[i] !== "inacc")) return false;
  }

  const decisive = mateBefore > 0 || before >= BRILLIANT_POLICY.clearlyWinningPawns;
  // In an undecided position, a sound offer does not need a runner-up. Keep the costly board search
  // behind the cheap evaluation and quality gates above.
  if (!decisive) return _sacAt(i, state) && !state._offers?.[i]?.mateOnly;

  const p = state.positions[i];
  const played = (p.from || "") + (p.to || "") + (p.promotion || "");
  const topMove = (topLine?.pv || "").split(" ")[0];
  if (!topLine || !topMove || topLine.multipv !== 1 || topLine.bound !== "exact"
    || !Number.isInteger(topLine.depth) || topLine.depth <= 0 || topMove !== root?.bestmove) return false;

  // Preserve the fork's existing clear-win rule for a sound sacrifice that is not the engine's
  // top move (including its Good/Inaccuracy exception). The upstream verifier is for the separate
  // one-line case where the sacrifice itself is the original top move and its runner-up is missing.
  if (topMove !== played) {
    if (!_sacAt(i, state)) return false;
    const alternative = topLine.score;
    if (!alternative) return false;
    if (alternative.mate != null) return alternative.mate < 0;
    return Number.isFinite(alternative.cp)
      && alternative.cp / 100 < BRILLIANT_POLICY.alternativeWinningPawns;
  }

  // For decisive top-move sacrifices, require agreement with the original scored root.
  const originalTopMove = (originalTop?.pv || "").split(" ")[0];
  if (!original?.bestmove || original.bestmove !== played || originalTopMove !== played) return false;
  if (!_sacAt(i, state)) return false;
  // A material refund only qualifies for a forced capture that leads to a paired mate-in-two.
  if (state._offers?.[i]?.mateOnly && !(paired && mateBefore === 2 && mateAfter === 2)) return false;

  // The original paired scoring result has no counterfactual with one line. Queue just this eligible
  // decisive sacrifice for the existing targeted two-line annotation pass.
  if (paired && root === original && (root.lines || []).length === 1) {
    state.brilliantChecks.push(i - 1);
    state.annotationWanted?.brilliant.add(i);
    return false;
  }

  // A background verification may supply the missing alternative, but it must confirm the same
  // winner and mate distance (or the same clearly-winning centipawn result). It never replaces scores.
  if (root !== original) {
    const score = topLine.score;
    if (!score || topLine.depth < annotationDepth()) return false;
    if (mateBefore > 0) {
      if (score.mate !== mateBefore) return false;
    } else if (score.mate != null
      ? !Number.isInteger(score.mate) || score.mate <= 0
      : !Number.isFinite(score.cp) || score.cp / 100 < BRILLIANT_POLICY.clearlyWinningPawns) return false;
  }

  const alternativeLine = root.lines?.find(line => line.multipv === 2);
  const alternativeMove = (alternativeLine?.pv || "").split(" ")[0];
  if (!alternativeLine || alternativeLine.bound !== "exact"
    || alternativeLine.depth !== topLine.depth || !alternativeMove || alternativeMove === played) return false;
  let legal;
  try {
    legal = new Set(new Chess(state.positions[i - 1].fen).moves({ verbose: true })
      .map(move => move.from + move.to + (move.promotion || "")));
  } catch { return false; }
  if (!legal.has(played) || !legal.has(alternativeMove)) return false;

  const alternative = alternativeLine.score;
  if (!alternative) return false;
  if (alternative.mate != null) return Number.isInteger(alternative.mate) && alternative.mate < 0;
  return Number.isFinite(alternative.cp)
    && alternative.cp / 100 < BRILLIANT_POLICY.alternativeWinningPawns;
}
// Identifies a search context (position, history, build and search settings) so an extra annotation
// search is only ever used for exactly the review it was made for.
function engineContextKey(fen, history) {
  return JSON.stringify([fen, history,
    S.settings.enginePath, S.engineFallbackBuild || S.activeEngineBuild || S.settings.enginePath,
    S.settings.engineDepth, S.settings.engineHash, S.settings.engineSkill]);
}
// Validate an extra multi-line search for annotation use only: every line exact, at one common
// depth, legal and distinct, and the first line must agree with the engine's best move.
function annotationSearchFor(i, result, count) {
  const top = result?.lines?.find(line => line.multipv === 1);
  // SF19 builds must reach the scored depth (annotationDepth()); a shallower search is refused here
  // so it can never become badge evidence.
  if (count < 2 || !top || !Number.isInteger(top.depth) || top.depth < annotationDepth()
    || result.bestmove !== (top.pv || "").split(" ")[0]) return null;
  let legal;
  try { legal = new Set(new Chess(S.positions[i].fen).moves({ verbose: true }).map(move => move.lan)); } catch { return null; }
  const lines = result.lines.slice(0, Math.min(count, legal.size));
  if (lines.length < Math.min(count, legal.size) || lines.some((line, rank) => line.multipv !== rank + 1
    || line.depth !== top.depth || line.bound !== "exact" || !legal.has((line.pv || "").split(" ")[0])
    || (line.score?.mate != null ? !Number.isInteger(line.score.mate) || line.score.mate === 0 : !Number.isFinite(line.score?.cp)))
    || new Set(lines.map(line => line.pv.split(" ")[0])).size !== lines.length) return null;
  return { key: engineContextKey(S.positions[i].fen, searchHistory(S.positions, i)), count, result: { ...result, lines } };
}
// Annotation searches never replace the original best/played pair used by numerical scoring.
function annotationRoot(index, state = S) {
  const root = state.bests[index], extra = root?.annotationSearch;
  // The key pins position, history, build and search settings, so a matching extra search is safe to
  // use at any "Analysis lines" setting (the default 1-line review adds one only for key moves).
  return extra?.key === engineContextKey(state.positions[index].fen, searchHistory(state.positions, index))
    ? extra.result : root;
}
// Great means finding the only good reply, not merely replying after an error. The runner-up
// must be worse than the Good band in the same completed root depth. With one line, this is
// unknown; retain the ordinary category without scheduling more engine searches.
function onlyGoodReply(i, state) {
  const root = annotationRoot(i - 1, state), top = root?.lines?.find(l => l.multipv === 1);
  const next = root?.lines?.find(l => l.multipv === 2);
  const move = state.positions[i];
  const played = (move.from || "") + (move.to || "") + (move.promotion || "");
  const topMove = (top?.pv || "").split(" ")[0], nextMove = (next?.pv || "").split(" ")[0];
  if (top && !next && top.bound === "exact" && topMove === played && topMove === root.bestmove) state.annotationWanted?.great.add(i);
  if (!top || !next || top.bound !== "exact" || next.bound !== "exact"
    || !Number.isInteger(top.depth) || top.depth <= 0 || next.depth !== top.depth
    || topMove !== played || topMove !== root.bestmove || !nextMove || nextMove === topMove
    || !Number.isFinite(top.score?.cp)) return false;
  if (!state.annotationEvidence[i]?.paired && state.bests[i]?.lines?.some(l => l.multipv === 1 && l.bound && l.bound !== "exact")) return false;
  const other = next.score;
  if (!other || (other.mate != null ? !Number.isFinite(other.mate) || other.mate === 0 : !Number.isFinite(other.cp))) return false;
  // Root PVs must identify distinct legal moves, including promotion identity.
  try {
    const before = new Chess(state.positions[i - 1].fen);
    if (before.turn() !== move.color) return false;
    const legal = before.moves({ verbose: true }).map(m => m.from + m.to + (m.promotion || ""));
    if (!legal.includes(topMove) || !legal.includes(nextMove)) return false;
  } catch { return false; }
  const threshold = CALIB?.clsWp?.inacc ?? 5;
  return Number.isFinite(threshold) && threshold > 0
    && annotationPoints(top.score, i, state) - annotationPoints(other, i, state) >= threshold;
}
function _isCheckmate(k, state = S) { try { return new Chess(state.positions[k].fen).isCheckmate(); } catch { return false; } }
// Baseline bucket on the WIN%-DROP (the "expected points" model),
// not raw pawns: losing 0.8 pawns at +0.2 is a real slip, but at +6 it's nothing. Thresholds are
// in win% points (0–100); defaults mirror the standard table (≤2 excellent … >20 blunder,
// with the add-on deriving Mistake from the clear-advantage logic). Overridable via calibration.json.
function getStandardRating(wp) {
  if (!Number.isFinite(wp)) return null;
  const t = (typeof CALIB !== "undefined" && CALIB?.clsWp) || { good: 2, inacc: 5, blunder: 20 };
  let r = "excellent";
  if (wp >= t.good) r = "good";
  if (wp >= t.inacc) r = "inacc";
  if (wp >= t.blunder) r = "blunder";
  return r;
}
// Per-ply move category, ported from getMoveRating(). `mover` made move i; `isTop` = it was the
// engine's #1; `book` = the resulting position is theory; std/loss are indexed by ply.
function classifyMove(i, mover, isTop, book, std, loss, wpDrop, state = S) {
  if (book) return "book";
  // "Forced": exactly one legal move in the position before (a board fact, no eval involved - see
  // _forcedAt). It gets its own badge instead of reading as Best, and it stays out of the accuracy
  // breakdown because there was no decision to make.
  if (_forcedAt(i, state)) return "forced";   // only one legal move — you couldn't have done better

  // Contextual thresholds in pawns of eval; retain saved values from earlier versions.
  const CA = state.settings.clsClearAdv, ML = state.settings.clsMistakeLoss, MT = state.settings.clsMissTol;
  const mate = (k) => decisionMate(i, k === i ? "played" : "best", mover, state) != null;
  const evalFor = (k) => decisionPawns(i, k === i ? "played" : "best", mover, state);
  const winningNow = (evalFor(i) ?? 0) > 0;
  const prevWinning = (evalFor(i - 1) ?? 0) > 0;
  const notMateRel = !mate(i) && !mate(i - 1);
  const wasNotMateRel = (n) => { const k = i - 1 - n; return k >= 1 && state.annotationEvidence[k]
    && decisionMate(k, "best", state.positions[k].color, state) == null
    && decisionMate(k, "played", state.positions[k].color, state) == null; };
  const pStd = (n) => (i - 1 - n >= 1 ? std[i - 1 - n] : null);
  const pLoss = (n) => (i - 1 - n >= 1 ? loss[i - 1 - n] : null);
  // mover-POV "lost a clear advantage" / "fell into a clear disadvantage" (CA pawns) for move k.
  const losingAdvAt = (k) => { const m = state.positions[k].color; const a = decisionPawns(k, "best", m, state), b = decisionPawns(k, "played", m, state); return a != null && b != null && a >= CA && b < CA; };
  const givingAdvAt = (k) => { const m = state.positions[k].color; const a = decisionPawns(k, "best", m, state), b = decisionPawns(k, "played", m, state); return a != null && b != null && a >= -CA && b < -CA; };
  const keepMating = (k) => { const m = state.positions[k].color, c = decisionMate(k, "played", m, state), p = decisionMate(k, "best", m, state); return c != null && p != null && c > 0 && p > 0 && c <= p; };

  const previousMistake = wasNotMateRel(0) && pStd(0) === "inacc" && pLoss(0) >= ML && (losingAdvAt(i - 1) || givingAdvAt(i - 1));
  const previousPreviousMistake = wasNotMateRel(1) && pStd(1) === "inacc" && pLoss(1) >= ML && (losingAdvAt(i - 2) || givingAdvAt(i - 2));
  // A "Mistake-sized slip" for Great: any Blunder, or an Inaccuracy that actually lost a piece's
  // worth of eval (not only one that crossed the clear-advantage line). The runner-up test below is
  // what keeps Great meaningful - this gate only says there was something to punish.
  const previousSlip = wasNotMateRel(0) && (pStd(0) === "blunder"
    || (pStd(0) === "inacc" && pLoss(0) != null && pLoss(0) >= ML));
  const previousMiss = wasNotMateRel(0) && (previousPreviousMistake || pStd(1) === "blunder")
    && (pStd(0) === "blunder" || pStd(0) === "inacc") && (pLoss(0) != null && pLoss(1) != null && pLoss(0) <= pLoss(1) + MT);

  // Material offer and engine quality are separate: board evidence alone cannot prove soundness.
  // Do not reward delays of a known mate or moves that merely remain best in a decided position.
  const beforeMate = decisionMate(i, "best", mover, state), afterMate = decisionMate(i, "played", mover, state);
  const soundMate = !(beforeMate > 0) || (afterMate > 0 && keepMating(i));
  // Legal exchange searches are needed only after the cheap scoring conditions pass.
  if (soundMate && brilliantEligible(i, mover, std, wpDrop, state)) return "brilliant";

  // Great — an only-good move that capitalises on the opponent's mistake/blunder.
  if (!previousMiss && wasNotMateRel(0) && notMateRel && std[i] === "excellent"
    && previousSlip && onlyGoodReply(i, state)) return "great";

  // Mate signs are relative to the mover. Reversing who wins is not delaying one's own mate;
  // already being mated supplies no expected-result reason to reward faster defeat.
  if (beforeMate > 0 && afterMate < 0) return "blunder";
  if (beforeMate > 0 && afterMate > beforeMate) return "good";
  if (beforeMate < 0 && afterMate > 0) return isTop ? "best" : "excellent";
  if (beforeMate < 0 && afterMate < 0) return isTop ? "best" : std[i];

  if (isTop && _isCheckmate(i, state)) return "best";
  if (isTop) return "best";

  if (_isCheckmate(i, state)) return "excellent";
  if (!mate(i - 1) && mate(i) && winningNow) return "excellent";                                             // starts a mate
  if (mate(i - 1) && mate(i) && keepMating(i) && winningNow) return "excellent";                             // keeps the mate

  if (mate(i - 1) && !mate(i) && prevWinning) return "miss";                                                 // threw away a forced mate
  if (!previousMiss && notMateRel && (previousMistake || pStd(0) === "blunder")
    && (std[i] === "blunder" || std[i] === "inacc")
    && evalFor(i) < CA
    && (loss[i] != null && pLoss(0) != null && loss[i] <= pLoss(0) + MT)) return "miss";                     // failed to punish

  if (notMateRel && std[i] === "inacc" && loss[i] >= ML && losingAdvAt(i)) return "mistake";                 // lost a clear advantage
  if (notMateRel && std[i] === "inacc" && loss[i] >= ML && givingAdvAt(i)) return "mistake";                 // handed over a clear advantage
  if (!mate(i - 1) && mate(i) && !winningNow && (evalFor(i - 1) ?? 0) > -CA) return "mistake";               // walked into a mate (wasn't already lost)
  if (!mate(i - 1) && mate(i) && !winningNow) return "blunder";                                              // walked into a mate
  if (mate(i - 1) && mate(i) && !winningNow && prevWinning) return "blunder";                                // threw a win straight into a mate

  // Split the medium-error band the way the expected-points model does: a 10–20% win-drop
  // is a Mistake, 5–10% an Inaccuracy. (Done only here, at the plain-move fallback, so the relational
  // great/miss chains above are untouched.) Threshold from calibration.json.
  if (std[i] === "inacc" && wpDrop && wpDrop[i] != null) {
    const mistWp = (typeof CALIB !== "undefined" && CALIB?.clsWp?.mistake) || 10;
    if (wpDrop[i] >= mistWp) return "mistake";
  }
  return std[i];   // plain excellent / good / inaccuracy / blunder
}

// Include the played game's history before the branch so Great/Miss/Brilliant
// have exactly the same context as normal review. Never overwrite the mainline.
function classifyVariationMoves() {
  const v = S.variation;
  if (!v) return;
  const branch = v.branchIdx;
  const nodes = v.positions.slice(1);
  const bests = [...S.bests.slice(0, branch), ...v.positions.map(p => p.searchPreview || p.best)];
  const original = S.positions[branch + 1], first = nodes[0];
  // The inherited root's paired playedScore belongs to the original game move.
  // Keep it only when that same move is replayed, including promotion identity.
  // Other replies use their candidate/position evaluation; copy before discarding
  // the pair so entering a variation cannot change completed mainline evidence.
  if (first && Object.hasOwn(bests[branch] || {}, "playedScore")
    && (!original || first.from !== original.from || first.to !== original.to
      || (first.promotion || "") !== (original.promotion || ""))) {
    bests[branch] = { ...bests[branch] };
    delete bests[branch].playedScore;
  }
  const state = {
    positions: [...S.positions.slice(0, branch + 1), ...nodes],
    evals: [...S.evals.slice(0, branch), ...v.positions.map(p => p.searchPreview ? whiteRel(p.searchPreview.score, p.fen) : p.eval)],
    bests,
    settings: S.settings, players: S.players, openingHeader: S.openingHeader,
    _sacCache: [...S._sacCache.slice(0, branch + 1), ...nodes.map(p => p._sac)],
    _offers: [...(S._offers || []).slice(0, branch + 1), ...nodes.map(p => p._offer)],
    _forcedCache: [...S._forcedCache.slice(0, branch + 1), ...nodes.map(p => p._forced)],
    // The shared prefix is the same positions, so it reuses the mainline's motif detections.
    motifs: S.motifs?.slice(0, branch + 1),
    motifKeys: S.motifKeys?.slice(0, branch + 1),
    total: branch + nodes.length,
  };
  classifyLine(state);
  nodes.forEach((p, i) => {
    const ply = branch + i + 1;
    p.classif = state.classif[ply];
    p.moveGrade = state.moveGrades[ply];
    p._sac = state._sacCache[ply];
    p._offer = state._offers?.[ply] || null;
    p._forced = state._forcedCache[ply];
  });
}

function variationOpening() {
  const v = S.variation;
  let opening = S.meta?.explore ? null : S.openingHeader;
  const positions = [...S.positions.slice(0, v.branchIdx), ...v.positions.slice(0, v.idx + 1)];
  for (const pos of positions) {
    const bk = bookLookup(pos.fen);
    if (Array.isArray(bk) && bk[1]) opening = { eco: bk[0], name: bk[1] };
  }
  return opening;
}

// Displayed (category-based) per-move accuracy from the category — the basis of the shown game
// accuracy. Best/Brilliant/Great/Book are always 100; the rest are tunable (Engine settings →
// Accuracy points). The Elo estimate keeps using the win%-based accuracy (sideAccuracies), not this.
function catAcc(cls) {
  switch (cls) {
    // Forced scores exactly like Best so accuracy/phase figures are unchanged by having its own badge.
    case "brilliant": case "great": case "best": case "forced": case "book": return 100;
    case "excellent": return S.settings.accExcellent;
    case "good": return S.settings.accGood;
    case "inacc": return S.settings.accInacc;
    case "miss": return S.settings.accMiss;
    case "mistake": return S.settings.accMistake;
    case "blunder": return S.settings.accBlunder;
    default: return null;
  }
}
// Sacrifice/forced are functions of the board only (not the eval), so they're cached per ply for
// the whole analysis — computeDerived runs many times while the batch fills in, and isSacrifice is
// the one non-trivial cost here. Caches are reset whenever a new game's positions are built.
function _sacAt(i, state = S) {
  if (state._sacCache[i] !== undefined) return state._sacCache[i];
  const p = state.positions[i];
  let v = false;
  const offer = {};
  if (p) v = isSacrifice({ before: state.positions[i - 1].fen, after: p.fen,
    prior: state.positions[i - 2]?.fen, color: p.color, captured: p.captured, from: p.from, promotion: p.promotion }, offer);
  (state._offers ??= [])[i] = v ? offer : null;
  state._sacCache[i] = v;
  return v;
}
function _forcedAt(i, state = S) {
  if (state._forcedCache[i] !== undefined) return state._forcedCache[i];
  let v = false;
  try { v = new Chess(state.positions[i - 1].fen).moves().length === 1; } catch {}
  state._forcedCache[i] = v;
  return v;
}
// Estimated ratings are reported in steps of 50, so we quantize to the NEAREST 50 (round-to-nearest
// keeps the average bias ~0; a ceiling would add a spurious ~+26 upward bias for nothing).
const round50 = (v) => Math.round(v / 50) * 50;
// Pure accuracy→Elo via linear interpolation between anchor points (fallback when no rating).
function estimateEloFromAcc(acc) {
  if (acc == null) return null;
  const A = ELO_ANCHORS;
  if (acc <= A[0][0]) return A[0][1];
  for (let i = 1; i < A.length; i++) {
    if (acc <= A[i][0]) {
      const [x0, y0] = A[i - 1], [x1, y1] = A[i];
      return round50(y0 + ((acc - x0) / (x1 - x0)) * (y1 - y0));
    }
  }
  return A[A.length - 1][1];
}
// Estimated game rating. A per-game rating estimate is NOT a pure function of accuracy — it
// correlates more with the player's ACTUAL rating (r=0.84) than with accuracy (r=0.71): the same
// accuracy maps to wildly different ratings depending on the level. So when the actual rating is
// known we use a 2-input model (actual rating + accuracy) fit to reference rating estimates
// (CV MAE ~156 vs ~495 for accuracy-only). Without a rating we fall back to the accuracy anchors.
function estimateElo(acc, rating) {
  if (acc == null) return null;
  const em = CALIB?.eloModel;
  const r = Number(rating);
  if (em?.on && Number.isFinite(r) && r > 0) {
    const v = em.a + em.b * r + em.c * acc;
    const lo = em.clampMin ?? 100, hi = em.clampMax ?? 3200;
    return round50(Math.max(lo, Math.min(hi, v)));
  }
  return estimateEloFromAcc(acc);
}

function classifyLine(state) {
  const N = state.total;
  state.classif = new Array(N + 1).fill(null);
  state.accMove = new Array(N + 1).fill(null);
  state.moveGrades = new Array(N + 1).fill(null);
  state.annotationEvidence = new Array(N + 1).fill(null);
  // Plies whose Great / won-position Brilliant would be decided by a runner-up line the review lacks.
  state.annotationWanted = { great: new Set(), brilliant: new Set() };
  state.brilliantChecks = [];
  if (!state._sacCache || state._sacCache.length !== N + 1) { state._sacCache = new Array(N + 1).fill(undefined); state._offers = new Array(N + 1); state._forcedCache = new Array(N + 1).fill(undefined); }
  else if (!state._offers || state._offers.length !== N + 1) state._offers = new Array(N + 1);

  // Per-ply inputs for the classifier. It only ever looks BACKWARDS, so one forward pass to fill
  // std/loss/isTop is enough; a second pass assigns the final category.
  const std = new Array(N + 1).fill(null);
  const loss = new Array(N + 1).fill(null);
  const wpDrop = new Array(N + 1).fill(null); // expected-points drop per ply
  const isTop = new Array(N + 1).fill(false);
  const bookAt = new Array(N + 1).fill(false);
  // The motif cache lives across flushes (see the detection loop below): a review never alters
  // earlier positions, so wiping this here would re-detect the whole game on every engine result.
  state.motifs ||= new Array(N + 1);

  // True book detection: a move is "book" if the position it leads to is in the opening book
  // (data/book.json). Alongside, the deepest named theory position gives the opening name.
  state.bookCount = 0;
  let bookOpening = null;
  for (let i = 1; i <= N; i++) {
    const bk = bookLookup(state.positions[i].fen);
    if (Array.isArray(bk)) bookOpening = { eco: bk[0], name: bk[1] };
    bookAt[i] = bk !== undefined;

    const mover = state.positions[i].color;
    const bestSearch = state.bests[i - 1];

    // Best and played scores come from one root whenever the review recorded them (annotationPair).
    const evidence = state.annotationEvidence[i] = annotationPair(i, state);
    if (evidence) {
      const playedUci = (state.positions[i].from || "") + (state.positions[i].to || "") + (state.positions[i].promotion || "");
      const winBefore = annotationPoints(evidence.best, i, state), winAfter = annotationPoints(evidence.played, i, state);
      if (winBefore != null && winAfter != null) wpDrop[i] = Math.max(0, winBefore - winAfter);
      const bestUci = bestSearch?.bestmove || "";
      isTop[i] = !!bestUci && bestUci === playedUci;
      loss[i] = (scoreToCp(evidence.best) - scoreToCp(evidence.played)) / 100;
      // Earlier (non-public) accuracy input on the earlier win% curve; public builds overwrite it.
      state.accMove[i] = moveAccuracy(Math.max(0, winPct(scoreToCp(evidence.best)) - winPct(scoreToCp(evidence.played)))
        * calAccMult(state.players[mover]?.rating));
    }
    std[i] = getStandardRating(wpDrop[i]);   // bucket on the expected-points drop, not raw pawns
  }
  // Second pass: final category per ply. A move stays unlabelled until its own evidence is in,
  // so the panel fills in cleanly during analysis.
  for (let i = 1; i <= N; i++) {
    if (!state.annotationEvidence[i] || wpDrop[i] == null) { state.classif[i] = null; continue; }
    // Some opening datasets include traps from the losing side. Never let theory
    // hide a losing mate or a move the engine rates as an error.
    const safeBook = bookAt[i] && !((decisionMate(i, "played", state.positions[i].color, state) ?? 0) < 0)
      && wpDrop[i] != null && wpDrop[i] < (CALIB?.clsWp?.inacc ?? 5);
    state.classif[i] = classifyMove(i, state.positions[i].color, isTop[i], safeBook, std, loss, wpDrop, state);
    const root = annotationRoot(i - 1, state);
    const top = root?.lines?.find(l => l.multipv === 1), runnerUp = root?.lines?.find(l => l.multipv === 2);
    const criticalLoss = top && runnerUp ? Math.max(0, annotationPoints(top.score, i, state) - annotationPoints(runnerUp.score, i, state)) : null;
    state.moveGrades[i] = moveGrade(state.classif[i], wpDrop[i], CALIB?.clsWp, criticalLoss);
    if (state.classif[i] === "book") state.bookCount++;
  }
  // Tactical motifs: detect forks, pins, skewers, discovered attacks, hanging
  // pieces, sacrifices, etc. for each position. Display-only — never scoring evidence.
  // Detection is the most expensive part of a flush (a fresh Chess per ply plus seven detectors,
  // measured at ~2 ms per ply), so each ply is cached against its exact inputs — the position it
  // was played from and the move itself. A flush re-detects only the plies whose inputs changed
  // (a live move or an undo at the tip); an unchanged game detects nothing at all.
  const motifKeys = state.motifKeys ||= new Array(N + 1);
  for (let i = 1; i <= N; i++) {
    const before = state.positions[i - 1], move = state.positions[i];
    const key = motifKeys[i];
    if (key && key.f === before.fen && key.from === move.from && key.to === move.to
      && key.color === move.color && key.promo === (move.promotion || "")) continue;
    try {
      const chess = new Chess(before.fen);
      state.motifs[i] = detectMotifs(chess, move.from, move.to, move.color, move.promotion);
    } catch { state.motifs[i] = []; }
    motifKeys[i] = { f: before.fen, from: move.from, to: move.to, color: move.color, promo: move.promotion || "" };
  }
  // Opening name: prefer the book's clean name over the chess.com header's ECOUrl slug.
  state.opening = bookOpening || state.openingHeader;
}

/* ---------------- Accuracy by game phase ---------------- */
const PHASES = ["opening", "middlegame", "endgame"];
const PHASE_LABEL = { opening: "Opening", middlegame: "Middlegame", endgame: "Endgame" };
const OPENING_PLIES = 20;      // the first 10 full moves
const ENDGAME_MAX_PIECES = 6;  // knights, bishops, rooks and queens left on the board (both sides)
function pieceCountNonPawn(fen) {
  const board = String(fen || "").split(" ")[0];
  let n = 0;
  for (const ch of board) if ("nbrqNBRQ".includes(ch)) n++;
  return n;
}
// Phase of each ply's move (index = ply, 1-based; judged from the position the move was played
// in). Phases only move forward: opening → middlegame → endgame.
function phaseByPly(state = S) {
  const out = new Array((state.total || 0) + 1).fill(null);
  let phase = "opening";
  for (let i = 1; i <= (state.total || 0); i++) {
    const before = state.positions[i - 1];
    if (!before) break;
    if (pieceCountNonPawn(before.fen) <= ENDGAME_MAX_PIECES) phase = "endgame";
    else if (phase === "opening" && i > OPENING_PLIES) phase = "middlegame";
    out[i] = phase;
  }
  return out;
}
// Per side/phase the scored move accuracies and their volatility weights, split by the ply's
// phase (phaseByPly). Single source of truth for both the phase accuracy and its Elo.
function phaseBuckets(state = S) {
  const phases = phaseByPly(state);
  const winpct = CALIB?.display === "winpct";
  const weight = plyWeights(state);
  const vals = { w: {}, b: {} }, wts = { w: {}, b: {} };
  for (const s of ["w", "b"]) for (const p of PHASES) { vals[s][p] = []; wts[s][p] = []; }
  for (let i = 1; i <= (state.total || 0); i++) {
    const c = state.classif[i];
    if (!c || !phases[i]) continue;
    const a = winpct && state.accMove[i] != null ? state.accMove[i] : catAcc(c);
    if (a == null) continue;
    const s = state.positions[i].color;
    vals[s][phases[i]].push(a); wts[s][phases[i]].push(weight[i]);
  }
  return { vals, wts };
}
// { w: {opening, middlegame, endgame}, b: {...} } — each phase's accuracy, aggregated with the SAME
// tuned method as the whole-game accuracy (learned/power/weighted+harmonic), or null when the side
// had no scored move in that phase.
function phaseAccuracy(state = S) {
  const { vals, wts } = phaseBuckets(state);
  const out = { w: {}, b: {} };
  for (const s of ["w", "b"]) for (const p of PHASES) out[s][p] = aggregateAccuracy(vals[s][p], wts[s][p]);
  return out;
}
// A phase estimate is only shown once the side has played enough moves there; below this it is
// noise (a single move would define the whole phase rating).
const MIN_PHASE_MOVES = 5;
// Per-phase Elo estimate — same pipeline as the whole-game estimate (see estimateElo above): the
// phase's tuned accuracy goes through the accuracy-bias correction, then estimateElo(acc, rating)
// anchored on the player's actual rating. Null for a phase a side had too few scored moves in.
function phaseElo(state = S) {
  const { vals, wts } = phaseBuckets(state);
  const out = { w: {}, b: {} };
  for (const s of ["w", "b"]) for (const p of PHASES) {
    const a = vals[s][p].length >= MIN_PHASE_MOVES ? aggregateAccuracy(vals[s][p], wts[s][p]) : null;
    const rating = state.players?.[s]?.rating;
    out[s][p] = a == null ? null : estimateElo(calAccBias(a, rating), rating);
  }
  return out;
}

// Public-model scoring (Stockfish 18 NNUE / Stockfish 19 Lite): per-engine accuracy and rating from
// lib/calibrated-review.js. A side's accuracy stays null until every one of its moves has a complete,
// current-protocol observation, so a partial review is never shown as a whole-game score.
function applyPublicScoring() {
  S.calibrated = calibratedReview(S.positions, S.bests, PUBLIC_CALIB, S.players, S.settings.ratingMode || "context");
  for (const side of ["w", "b"]) for (const move of S.calibrated[side].moves) S.accMove[move.ply] = move.quality;
  return { w: S.calibrated.w.accuracy, b: S.calibrated.b.accuracy };
}
// Per-phase accuracy from the same scored decisions, aggregated with the engine's own game-accuracy
// rule. Null for a phase a side hasn't fully scored (no inferred or partial phase numbers).
function publicPhaseAccuracy(state = S) {
  const phases = phaseByPly(state), out = { w: {}, b: {} };
  for (const side of ["w", "b"]) for (const phase of PHASES) {
    const plies = [];
    for (let i = 1; i <= (state.total || 0); i++) if (state.positions[i]?.color === side && phases[i] === phase) plies.push(i);
    const included = new Set(plies);
    const scored = state.calibrated[side].moves.filter(move => included.has(move.ply));
    const engines = new Set(scored.map(move => move.engine));
    let value = null;
    if (plies.length > 0 && scored.length === plies.length && engines.size === 1) {
      try { value = [...engines].some(isSf19Build) ? sf19GameAccuracy(scored) : publicGameAccuracy(scored); } catch { value = null; }
    }
    out[side][phase] = value;
  }
  return out;
}
// ---- Phases-modern accuracy report (ported from upstream) -------------------------
// Splits each side's scored decisions by the nature of the position and the moment, rather than
// just opening/middlegame/endgame: balanced (position within ±1 pawn), defending (1+ pawn behind),
// winning (1+ pawn ahead), punish (accuracy punishing opponent mistakes), bounce-back (accuracy
// after own errors), only-moves (found the move when the engine's first choice was 1+ pawn clearer
// than its second), plus clock-based metrics. All inputs are already on the state (evals, bests,
// clocks, classif), so nothing here affects scoring — it is display-only, exactly like the classic
// phase accuracy.
const MODERN_PHASE_THRESHOLD_CP = 100;   // within ±1 pawn = balanced
const MODERN_ONLY_MOVE_GAP_CP = 100;     // engine 1st choice 1+ pawn clearer than 2nd = only-move
const MODERN_MATE_CP = 1000;             // stand-in cp for a mate score

// Eval in the mover's perspective (cp) for the position just before ply i, or null.
function moverEvalCpBefore(i, state = S) {
  const e = state.evals && state.evals[i - 1];
  if (!e) return null;
  const sign = state.positions[i] && state.positions[i].color === "w" ? 1 : -1;
  if (e.mate != null) return e.mate * sign * MODERN_MATE_CP;
  return (e.cp != null ? e.cp : null) * sign;
}
// Accuracy (0-100) for a classification, or null when unscorable.
function modernAccFor(cls) { return catAcc(cls); }
// Did the opponent's immediately previous move deserve punishment (a mistake-grade error)?
function prevWasBlunder(i, state = S) {
  const prev = state.classif && state.classif[i - 1];
  return prev === "miss" || prev === "mistake" || prev === "blunder";
}
// Did our immediately previous move deserve a bounce-back chance (an error-grade error)?
function prevWasError(i, state = S) {
  const prev = state.classif && state.classif[i - 1];
  return prev === "inacc" || prev === "mistake" || prev === "blunder";
}
// Aggregate a list of (accuracy, count) into a single accuracy, or null.
function modernAvg(pairs) {
  let sum = 0, n = 0;
  for (const [a, c] of pairs) { if (a != null) { sum += a * c; n += c; } }
  return n ? sum / n : null;
}
// Compute every modern phase stat for one side.
function phaseModernStats(side, state = S) {
  const phases = state.phaseByPly ? state.phaseByPly(state) : phaseByPly(state);
  const buckets = {
    balanced: [], defending: [], winning: [], punish: [], bounceBack: [], onlyMove: [],
  };
  let thinkSum = 0, thinkN = 0, thinkMax = 0;
  let clockMy = 0, clockOp = 0, pressureN = 0, quickN = 0, deepN = 0, clockN = 0;
  const startTime = initialClockSeconds(state);
  const prevClock = {};
  for (let i = 1; i <= (state.total || 0); i++) {
    const p = state.positions[i];
    if (!p || p.color !== side) continue;
    const cls = state.classif && state.classif[i];
    const a = modernAccFor(cls);
    if (a == null) continue; // not a scored decision
    const evalCp = moverEvalCpBefore(i, state);
    const beforeAbs = evalCp == null ? null : Math.abs(evalCp);
    if (beforeAbs != null && beforeAbs <= MODERN_PHASE_THRESHOLD_CP) buckets.balanced.push([a, 1]);
    else if (evalCp != null && evalCp <= -MODERN_PHASE_THRESHOLD_CP) buckets.defending.push([a, 1]);
    else if (evalCp != null && evalCp >= MODERN_PHASE_THRESHOLD_CP) buckets.winning.push([a, 1]);
    if (i > 1 && prevWasBlunder(i - 1, state) && isPunishGrade(cls)) buckets.punish.push([a, 1]);
    if (i > 1 && prevWasError(i - 1, state)) buckets.bounceBack.push([a, 1]);
    // Only-move: engine's first choice was 1+ pawn clearer than its second, and we played best.
    // The played move at ply i goes from positions[i-1] to positions[i], so the engine's best
    // for that ply is bests[i-1] (best move out of positions[i-1]), matching annotationPair(i).
    const best = state.bests && state.bests[i - 1];
    const lines = best && best.lines;
    const top = lines && lines.find(l => l.multipv === 1);
    const second = lines && lines.find(l => l.multipv === 2);
    const topCp = top && top.score && top.score.cp != null ? top.score.cp
      : (top && top.score && top.score.mate != null ? (top.score.mate > 0 ? MODERN_MATE_CP : -MODERN_MATE_CP) : null);
    const secondCp = second && second.score && second.score.cp != null ? second.score.cp
      : (second && second.score && second.score.mate != null ? (second.score.mate > 0 ? MODERN_MATE_CP : -MODERN_MATE_CP) : null);
    const gap = topCp != null && secondCp != null ? topCp - secondCp : null;
    const playedBest = best && best.bestmove && (p.from + p.to + (p.promotion || "")) === best.bestmove;
    if (gap != null && gap >= MODERN_ONLY_MOVE_GAP_CP && playedBest) buckets.onlyMove.push([a, 1]);
    // Clock metrics.
    const ck = state.clocks && state.clocks[i];
    if (ck != null) {
      const prev = prevClock[side];
      const think = prev != null ? Math.max(0, prev - ck) : null;
      if (think != null) { thinkSum += think; thinkN++; if (think > thinkMax) thinkMax = think; }
      if (startTime) {
        const share = ck / startTime;
        if (share < 0.10) pressureN++;
      }
      if (think != null) {
        if (think < 5) quickN++;
        if (thinkN > 1 && think > 2 * (thinkSum / thinkN)) deepN++;
      }
      clockN++;
      if (side === "w") clockMy = ck; else clockOp = ck;
      prevClock[side] = ck;
    }
  }
  const clockAdv = clockN && startTime ? ((clockMy - clockOp) / (2 * startTime) * 100) : null;
  return {
    balanced: modernAvg(buckets.balanced),
    defending: modernAvg(buckets.defending),
    winning: modernAvg(buckets.winning),
    punish: modernAvg(buckets.punish),
    bounceBack: modernAvg(buckets.bounceBack),
    onlyMove: modernAvg(buckets.onlyMove),
    clock: {
      advantage: clockAdv,
      thinkAvg: thinkN ? thinkSum / thinkN : null,
      thinkLongest: thinkMax || null,
      pressure: clockN ? pressureN / clockN * 100 : null,
      quick: clockN ? quickN / clockN * 100 : null,
      deep: clockN ? deepN / clockN * 100 : null,
    },
    n: buckets.balanced.length + buckets.defending.length + buckets.winning.length,
    counts: Object.fromEntries(Object.entries(buckets).map(([key, list]) => [key, list.length])),
  };
}
// A move grade that counts as "punishing" the opponent (Excellent or better).
function isPunishGrade(cls) {
  return cls === "brilliant" || cls === "great" || cls === "best" || cls === "excellent";
}
// Initial clock seconds from the TimeControl header, or null when there is no clock data.
function initialClockSeconds(state = S) {
  const tc = (state.headers && state.headers.TimeControl) || "";
  const m = tc.match(/^(\d+)(?:\+(\d+))?$/);
  if (!m) return null;
  return +m[1];
}
function ratingEstimate(side) {
  if (S.publicScoring) {
    const rating = S.calibrated?.[side]?.rating;
    return Number.isFinite(rating) ? round50(rating) : null;
  }
  const recorded = S.players[side]?.rating;
  return estimateElo(calAccBias(S.accElo[side], recorded), recorded);
}
function eloInfoText() {
  return S.publicScoring ? ELO_INFO_PUBLIC : ELO_INFO;
}
function computeDerived() {
  classifyLine(S);
  S.calibrated = null;
  S.publicScoring = false;
  let publicAccs = null;
  if (reviewUsesPublicScoring()) {
    try { publicAccs = applyPublicScoring(); S.publicScoring = true; }
    catch (error) { console.warn("[Chess Review] public scoring failed; using the earlier scoring", error); S.calibrated = null; }
  }
  // Per-game statistics reuse the scored decisions (never a new search); only once the review is complete.
  S.gameStats = null;
  if (S.publicScoring && !S.analyzing) {
    try {
      // Keep numerical statistics on the scored roots; supply only a matching, already-finished
      // annotation pair for the display-only critical-decision report. No extra search is started.
      const annotationRoots = S.bests.map((root, index) => {
        if (!root?.annotationSearch) return root;
        // Pass the validated annotation result as-is: its top line and bestmove must describe the
        // same search, rather than combining that line pair with a potentially different scored root.
        return annotationRoot(index);
      });
      S.gameStats = gameStatistics(S.positions, S.bests, S.calibrated,
        {classifications: S.classif, clocks: S.clocks, headers: S.headers || {}, annotationRoots});
    } catch (error) { console.warn("[Chess Review] game statistics unavailable", error); }
  }
  S.phaseAcc = S.publicScoring ? publicPhaseAccuracy(S) : phaseAccuracy(S);
  S.phaseElo = S.publicScoring ? { w: {}, b: {} } : phaseElo(S);
  const N = S.total;
  const eloAccs = S.publicScoring ? publicAccs : sideAccuracies();   // win%-based accuracy → Elo (earlier path, unchanged)
  for (const side of ["w", "b"]) {
    const counts = {}; QUALITY_ORDER.forEach((k) => (counts[k] = 0));
    const catScores = [];
    for (let i = 1; i <= N; i++) {
      if (S.positions[i].color !== side) continue;
      const c = S.classif[i];
      if (!c) continue;
      counts[c]++;
      const a = catAcc(c);
      if (a != null) catScores.push(a);
    }
    // Displayed accuracy: with calibration (display:"winpct") show the tuned win%-based number that
    // the tuner produces; otherwise the original category average. Elo keeps the win%-based accuracy.
    const catAvg = catScores.length ? catScores.reduce((a, b) => a + b, 0) / catScores.length : null;
    S.acc[side] = S.publicScoring ? eloAccs[side]
      : ((CALIB?.display === "winpct") ? calAccBias(eloAccs[side], S.players[side]?.rating) : catAvg);
    S.accElo[side] = eloAccs[side];
    S.counts[side] = counts;
  }
  buildVerdict();
}
function buildVerdict() {
  const me = S.acc[S.meSide];
  if (me == null) { S.verdict = "Analyzing …"; return; }
  if (me >= 92) S.verdict = "Almost flawless game";
  else if (me >= 85) S.verdict = "Strong and solid play";
  else if (me >= 75) S.verdict = "Solid with a few wobbles";
  else if (me >= 60) S.verdict = "Uneven — room for improvement";
  else S.verdict = "Tough game — lots to learn from";
}

/* ---------------- Formatting ---------------- */
function evalText(score) {
  if (!score) return "–";
  if (score.mate != null) return (score.mate > 0 ? "#" : "#-") + Math.abs(score.mate);
  const v = (score.cp / 100).toFixed(1);
  return score.cp > 0 ? "+" + v : v;
}
function uciLineToSan(fen, uciMoves, maxPlies = 6) {
  const c = new Chess(fen); const out = [];
  let fm = parseInt(fen.split(" ")[5], 10) || 1;
  let white = fen.split(" ")[1] === "w";
  for (const u of uciMoves.slice(0, maxPlies)) {
    let mv;
    try { mv = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u.slice(4, 5) || undefined }); }
    catch { break; }
    if (!mv) break;
    out.push(white ? `${fm}. ${mv.san}` : mv.san);
    if (!white) fm++;
    white = !white;
  }
  return out;
}

/* ===================================================================
   UI skeleton
   =================================================================== */
function buildUI() {
  const root = document.getElementById("root");
  root.replaceChildren();

  const topbar = el("header", { class: "topbar" },
    el("div", { class: "brand" },
      el("div", { class: "brand-mark" }, el("img", { class: "brand-img", src: _url("pieces-img/cburnett/wN.svg"), alt: "" })),
      el("div", { class: "brand-name", html: 'Chess <span>/ Review</span>' }),
    ),
    el("div", { class: "topbar-meta", id: "meta" }),
    el("div", { class: "topbar-right" },
      // aria-label (not title) → keeps the buttons labelled for screen readers without the native
      // hover tooltip the user found unnecessary.
      el("button", { class: "icon-btn", "aria-label": "Flip board", onclick: toggleFlip }, icon("flip")),
      el("button", { class: "icon-btn", "aria-label": "Share game (copy link)", onclick: shareGame }, icon("share")),
      el("button", { class: "icon-btn", "aria-label": "Credits & attributions", onclick: openCredits }, icon("info")),
      el("button", { class: "icon-btn", "aria-label": "Settings", onclick: toggleSettings }, icon("gear")),
      languageToggle(),
    ),
  );

  // board cluster (players + eval bar + board)
  const boardWrap = el("div", { class: "board-wrap", id: "boardWrap" });
  const playerTop = el("div", { id: "playerTop" });
  const playerBot = el("div", { id: "playerBot" });
  const controls = el("div", { class: "controls", id: "controls" });

  // moves panel skeleton (head + scroll body + foot)
  const movesBody = el("div", { class: "panel-body", id: "movesBody" });
  const movesCount = el("span", { class: "count", id: "movesCount" });
  const movesFoot = el("div", { class: "moves-foot", id: "movesFoot", hidden: true });
  const moveFilterButton = (filter, label) => el("button", {
    type: "button", class: "move-filter", "data-move-filter": filter,
    "aria-pressed": String(filter === "all"), onclick: () => setMoveFilter(filter),
  }, el("span", { class: "move-filter-label" }, label), el("span", { class: "move-filter-count" }, "0"));
  const movesTools = el("div", { class: "moves-tools", id: "movesTools", role: "toolbar", "aria-label": "Move filters" },
    el("div", { class: "move-filter-group" },
      moveFilterButton("all", "All"),
      moveFilterButton("errors", "Errors"),
      moveFilterButton("mistakes", "Mistakes"),
      moveFilterButton("blunders", "Blunders"),
    ),
    el("div", { class: "move-issue-nav" },
      el("button", { type: "button", class: "move-issue-btn", "data-move-issue": "previous",
        "aria-label": "Previous critical move", title: "Previous critical move",
        onclick: () => navigateCriticalMove(-1) }, "‹"),
      el("button", { type: "button", class: "move-issue-btn", "data-move-issue": "next",
        "aria-label": "Next critical move", title: "Next critical move",
        onclick: () => navigateCriticalMove(1) }, "›"),
    ),
  );
  const movesPanel = el("div", { class: "panel moves-panel" },
    el("div", { class: "panel-head" }, el("h3", {}, "Moves"), movesCount),
    movesTools, movesBody, movesFoot,
  );

  const coachMount = el("div", { id: "coachMount", class: "coach-mount" });
  const evalbarMount = el("div", { id: "evalbarMount", class: "evalbar-mount" });
  const reviewMount = el("div", { id: "reviewMount" });
  const graphMount = el("div", { id: "graphMount" });
  // Sits under the eval graph and only appears when a live game has ended but has not been sent
  // through the full review yet (see liveFinishPending).
  const graphFoot = el("div", { id: "graphFoot", class: "graph-foot", hidden: true });
  const statsMount = el("div", { id: "statsMount" });
  const engineMount = el("div", { id: "engineMount" });

  // The stage holds every module. In the automatic layout the side wrappers group the panels into
  // columns (styles.css picks wide / medium / narrow by window size); in the custom layout they are
  // display:contents, so each module is placed on the free canvas on its own.
  const canvas = el("div", { class: "stage auto", id: "canvas" },
    makeMod("evalbar", evalbarMount),
    makeMod("board", playerTop, boardWrap, playerBot),
    el("div", { class: "side" },
      makeMod("review", reviewMount),
      el("div", { class: "side-cols" },
        el("div", { class: "side-a" }, makeMod("moves", movesPanel), makeMod("graph", graphMount, graphFoot), makeMod("controls", controls)),
        el("div", { class: "side-b" }, makeMod("accuracy", statsMount), makeMod("engine", engineMount)),
      ),
      makeMod("coach", coachMount),
    ),
  );
  const sectionRailMount = el("nav", { class: "section-rail-mount", hidden: true });
  const playstyleMount = el("div", { class: "playstyle-panel", hidden: true });

  const settings = el("div", { class: "settings-pop", id: "settings", hidden: true });

  // Library sidebar — a thin strip on the far left that slides open on hover (pure CSS :hover
  // on the rail, which also covers the panel since it's a descendant). Lives outside the canvas
  // so it overlays the board cluster without disturbing the movable-module layout.
  const libCount = el("span", { class: "count", id: "libCount" }, "0");
  const libControls = el("div", { class: "lib-controls", id: "libControls" });
  const libList = el("div", { class: "lib-list", id: "libList" });
  libraryImport?.destroy();
  libraryImport = createLibraryImport({el, doc: document, storage: browserAPI.storage.local, hooks: libraryImportHooks});
  const libRail = el("aside", { class: "library-rail", id: "libraryRail" },
    // A real <button> Tab stop — an enhancement over upstream's tabindex="-1": the aria-label
    // matches the visible text, and the panel carries the id aria-controls points at.
    el("button", { type: "button", class: "lib-tab", "aria-label": "Library", "aria-controls": "libraryPanel",
      "aria-expanded": "false", onclick: () => setLibraryOpen(!S.libraryOpen) },
      icon("library"), el("span", { class: "lib-tab-txt" }, "Library")),
    el("div", { class: "lib-panel", id: "libraryPanel" },
      el("div", { class: "lib-head" }, el("h3", {}, "Your games"),
        el("button", { class: "lib-rescan", title: "Scan games for brilliant moves", onclick: async () => {
          const btn = document.querySelector(".lib-rescan");
          if (btn) { btn.disabled = true; btn.textContent = "Scanning…"; }
          try {
            const res = await rescanLibraryForBrilliants((done, tot) => {
              if (btn) btn.textContent = `Scanning ${done}/${tot}…`;
            });
            if (btn) btn.title = res.pending
              ? `Scanned ${res.scanned} of ${res.pending} game(s): ${res.updated} updated${res.skipped ? `, ${res.skipped} skipped` : ""}`
              : `All ${res.total} game(s) already scanned`;
            console.log("Library rescan:", res);
          } catch (err) {
            console.error("Library rescan failed", err);
          } finally {
            if (btn) { btn.disabled = false; btn.textContent = "⟳ Rescan"; }
            renderLibrary();
          }
        } }, "⟳ Rescan"), libraryImport.button, libCount),
      libraryImport.panel, libControls, libList),
  );
  // Keyboard access, adapted from upstream: hover, click and focus all open the rail; Escape,
  // pointer-leave and an outside mousedown close it; a running import keeps it open (the guard
  // lives in setLibraryOpen). The closed panel is inert as well as visibility-hidden, so its
  // controls leave the tab order twice over.
  libRail.addEventListener("mouseenter", () => setLibraryOpen(true));
  libRail.addEventListener("mouseleave", () => setLibraryOpen(false));
  // A rerendered library card can briefly blur; close only once focus truly left the rail.
  libRail.addEventListener("focusout", () => {
    Promise.resolve().then(() => {
      if (!libRail.contains(document.activeElement) && !libRail.matches(":hover")) setLibraryOpen(false);
    });
  });
  libRail.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation();
      setLibraryOpen(false, { force: true });
      const tab = libRail.querySelector(".lib-tab");
      if (tab) tab.focus();
    }
  });
  // Close any open dropdown when clicking elsewhere (a settings category menu also hides its
  // top-layer popover, or it would stay floating over the page).
  document.addEventListener("mousedown", (e) => {
    if (!e.target.closest(".lib-dd-field")) closeOpenDropdowns();
    if (!libRail.contains(e.target)) setLibraryOpen(false);
  });

  // Floating "a review has not been saved" status with its retry button (see saveToLibrary).
  const saveStatus = el("div", { class: "review-save-status", hidden: true, "aria-live": "polite" });
  root.append(el("div", { class: "app" }, topbar, canvas, settings, libRail, saveStatus));
  root.appendChild(sectionRailMount);
  root.appendChild(playstyleMount);

  UI = {
    meta: document.getElementById("meta"), settings, canvas, boardWrap,
    playerTop, playerBot, controls, coach: coachMount, evalbar: evalbarMount,
    review: reviewMount, movesBody, movesCount, movesTools, movesFoot,
    graph: graphMount, graphFoot, stats: statsMount, engine: engineMount,
    libRail, libControls, libList, libCount, libPanel: libRail.querySelector(".lib-panel"), saveStatus,
    sectionRail: sectionRailMount, playstyle: playstyleMount,
  };

  // Establish the rail's closed state (inert panel + aria-expanded) like upstream's build does.
  setLibraryOpen(false);
  applyLayoutMode();
  initBoardInput();
  bindBackgroundAnalysisActivity();   // any interaction pauses the warm-up engine (see schedulePanelPrecalculation)
  renderCoachAvatar();     // mount the animated coach portrait for the active personality
  renderLibrary();
  computePlaystyle();
  renderReviewSaveStatus();
  initSectionRail();
  // The automatic composition depends on the viewport size, so it is rebuilt on resize too (cheap:
  // it only computes boxes and writes module styles). initTabZoom adds its own debounced refit.
  window.addEventListener("resize", () => { applyLayout(); growCanvas(); alignPlayers(); positionSettings(); });
}

/* ---------------- Loading indicator ----------------
   Selectable animation shown in place of the accuracy/elo number while Stockfish
   is still analyzing. The color is inherited from the parent (currentColor). */
function loaderNode(extraClass = "", color = null) {
  const variant = LOADERS[S.settings.loaderStyle] || "pulse";
  const props = { class: "ld ld-" + variant + (extraClass ? " " + extraClass : "") };
  if (color) props.style = { color };
  if (variant === "pulse")  return el("span", props, "•••");
  if (variant === "bounce") return el("span", props, el("i"), el("i"), el("i"));
  if (variant === "wave")   return el("span", props, el("i"), el("i"), el("i"), el("i"));
  return el("span", props); // spin (pure CSS ring)
}

/* ---------------- Movable modules (drag + resize + storage) ---------------- */
function makeMod(key, ...inner) {
  const handle = el("div", { class: "mod-handle", title: "Drag to move", html: HANDLE_SVG });
  const innerWrap = el("div", { class: "mod-inner" }, ...inner);
  // Three resize grips: east (width), south (height) and corner (both) — so the size
  // can be adjusted reliably in both directions on each axis.
  const gripE = el("div", { class: "mod-resize e", title: "Drag to change width" });
  const gripS = el("div", { class: "mod-resize s", title: "Drag to change height" });
  const gripSE = el("div", { class: "mod-resize se", title: "Drag to resize", html: GRIP_SVG });
  // The selection toggle (upstream): select several panels, then drag or resize any of them to
  // move/scale the whole group. Hidden outside Reorganize mode by the stylesheet.
  const select = el("button", { type: "button", class: "mod-select", "aria-label": "Select " + key + " panel",
    "aria-pressed": "false", onclick: (e) => { e.stopPropagation(); togglePanelSelection(key); } }, "✓");
  const mod = el("div", { class: "mod", "data-mod": key }, handle, select, innerWrap, gripE, gripS, gripSE);
  makeMovable(mod, handle, { e: gripE, s: gripS, se: gripSE }, key);
  return mod;
}
let _saveLayoutT = null;
// Persist the EXPANDED layout baseline. While the accuracy breakdown is collapsed, S.layout holds
// the shrunk geometry (accuracy panel shorter, modules below pulled up by `delta`). Saving that
// as-is would let the next boot's collapse subtract `delta` a second time, so each session the
// modules below Accuracy (e.g. the Engine panel) would creep upward. Adding the offset back before
// persisting keeps the stored baseline expanded, so the boot collapse subtracts `delta` exactly once.
function layoutForSave() {
  if (!S._accReflow) return S.layout;
  const { delta, belowKeys } = S._accReflow;
  const out = structuredClone(S.layout);
  if (out.accuracy) out.accuracy.h += delta;
  for (const k of belowKeys) if (out[k]) out[k].y += delta;
  return out;
}
function saveLayout() {
  clearTimeout(_saveLayoutT);
  _saveLayoutT = setTimeout(() => browserAPI.storage.local.set({ layout: layoutForSave(), layoutMode: S.layoutMode, layoutVersion: LAYOUT_VERSION }), 250);
}
// "auto" = the composition computed for the viewport (lib/full-hd-layout.js), falling back to the
// responsive CSS grid in small windows. "custom" = the free canvas the user arranged in Reorganize
// mode, placed from S.layout and zoomed to fit the window.
const isCustomLayout = () => S.layoutMode === "custom";
function applyLayoutMode() {
  applyLayout(); growCanvas();
}
// Place a module from a layout box. A box may be larger than its design size; its inner content is
// then scaled instead of stretched, so rows keep their proportions (the same split upstream uses).
function applyPanelBox(mod, b) {
  mod.style.left = b ? b.x + "px" : ""; mod.style.top = b ? b.y + "px" : "";
  mod.style.width = b ? b.w + "px" : ""; mod.style.height = b ? b.h + "px" : "";
  const inner = mod.querySelector(".mod-inner");
  if (!inner) return;
  const scale = panelScale(b);
  inner.style.flex = scale === 1 ? "" : "none";
  inner.style.width = scale === 1 ? "" : b.w / scale + "px";
  inner.style.height = scale === 1 ? "" : b.h / scale + "px";
  inner.style.transform = scale === 1 ? "" : "scale(" + scale + ")";
  inner.style.transformOrigin = scale === 1 ? "" : "top left";
}
// The automatic composition for this viewport (null on a custom canvas or a window too small for
// it — the responsive CSS grid then takes over).
function referenceLayout() {
  return isCustomLayout() ? null
    : fullHdReferenceLayout(innerWidth, innerHeight, { panelPct: S.settings.panelSizePct });
}
function applyLayout() {
  const custom = isCustomLayout();
  const reference = referenceLayout();
  UI.canvas.classList.toggle("auto", !custom);
  UI.canvas.classList.toggle("canvas", custom);
  UI.canvas.classList.toggle("full-hd-reference", !!reference);
  UI.canvas.classList.toggle("reference-components", !!reference);
  for (const mod of UI.canvas.querySelectorAll(".mod")) {
    const key = mod.getAttribute("data-mod");
    applyPanelBox(mod, custom ? S.layout[key] : reference ? reference[key] : null);
  }
  // The coach portrait floats over the right edge of the insight panel in the automatic
  // composition, so the panel's head row (badge, move, grade, eval) clears it. The portrait's
  // box is in stage pixels, but the head's padding lives inside the panel's SCALED inner
  // (transform: scale), so the CSS divides by the panel scale it gets here — a fixed constant
  // misfits at every window size, and zero (the old rule) put the grade/eval under the avatar.
  const coachW = reference?.coach?.w;
  const panelScaleW = reference?.review?.scale;
  if (coachW) {
    UI.canvas.style.setProperty("--coach-box-w", Math.round(coachW) + "px");
    UI.canvas.style.setProperty("--coach-panel-scale",
      String(Number.isFinite(panelScaleW) && panelScaleW > 0 ? panelScaleW : 1));
  } else {
    UI.canvas.style.removeProperty("--coach-box-w");
    UI.canvas.style.removeProperty("--coach-panel-scale");
  }
  fitEnginePanel();
  fitGraphFoot();                       // a layout rebuild resets the module height; the footer row stays
  requestAnimationFrame(positionSettings);
}
// Freeze the automatic layout into free-canvas boxes, so Reorganize starts from exactly what is on
// screen. Hidden modules (eval bar or coach switched off) keep their default box.
function snapshotLayout() {
  const base = UI.canvas.getBoundingClientRect();
  const out = structuredClone(DEFAULT_LAYOUT);
  const reference = referenceLayout();
  for (const mod of UI.canvas.querySelectorAll(".mod")) {
    const key = mod.getAttribute("data-mod");
    if (reference && reference[key]) {
      // The reference boxes are exact; measuring at browser zoom can turn 294px into 293.993px,
      // and snapping down would shrink the panel by 2px when Reorganize opens.
      out[key] = { ...reference[key] };
      continue;
    }
    const r = mod.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    // Round DOWN to the grid, so the canvas never needs more room than the screen it came from.
    const down = (v) => Math.floor(v / GRID) * GRID;
    out[key] = { x: down(r.left - base.left), y: down(r.top - base.top), w: down(r.width), h: down(r.height) };
  }
  return out;
}
// Space kept right of and below layouts extending beyond the default desktop envelope.
const CANVAS_MARGIN = 12;
// Right and bottom edge of a module layout (px), floored at 600 so a near-empty canvas keeps a sane size.
function layoutExtent(layout) {
  let maxB = 600, maxR = 600;
  for (const b of Object.values(layout)) { maxB = Math.max(maxB, b.y + b.h); maxR = Math.max(maxR, b.x + b.w); }
  return { maxR, maxB };
}
function growCanvas() {
  if (!isCustomLayout()) { UI.canvas.style.minHeight = ""; UI.canvas.style.minWidth = ""; return; }
  const { pageW, pageH } = layoutPageSize(S.layout);
  UI.canvas.style.minHeight = pageH - TOPBAR_H + "px";
  UI.canvas.style.minWidth = pageW + "px";
}
// What collapsing the accuracy breakdown is worth on the canvas: the hidden rows' height (+ the
// column row-gap), and every module in the same column sitting at/below the accuracy panel.
function accuracyReflowInfo(layout = S.layout) {
  const accMod = UI.canvas.querySelector('.mod[data-mod="accuracy"]');
  const acc = layout.accuracy;
  const row = accMod && accMod.querySelector(".qbreak-row");
  const qb = accMod && accMod.querySelector(".qbreak");
  // The quality rows may live on another accuracy page (or not be mounted yet): fall back to the
  // stylesheet's own row height and gap, so the reflow is identical whichever page is showing.
  const gap = qb ? (parseFloat(getComputedStyle(qb).rowGap) || 0) : 7;
  const rowH = row ? row.offsetHeight : 22;
  const delta = Math.round((QBREAK_FULL.length - QBREAK_SUMMARY.length) * (rowH + gap) * panelScale(acc));
  const belowKeys = [];
  for (const [k, o] of Object.entries(layout)) {
    if (k === "accuracy") continue;
    const overlapX = o.x < acc.x + acc.w && o.x + o.w > acc.x;
    if (overlapX && o.y >= acc.y + acc.h - 1) belowKeys.push(k);
  }
  return { delta, belowKeys };
}
// Keep the Accuracy module and everything stacked below it glued together when the category list
// expands/collapses on the custom canvas (the automatic layout reflows on its own). The saved
// layout is sized for the EXPANDED list, so that's the baseline: collapsing SHRINKS the module by
// the hidden rows' height and pulls every module below it up by the same amount (constant gap);
// expanding restores it. Not persisted, so the saved baseline stays the expanded one.
function reflowAccuracy(expanded) {
  if (!UI.canvas || !isCustomLayout()) return;
  const acc = S.layout.accuracy; if (!acc) return;
  if (!expanded && !S._accReflow) {
    const { delta, belowKeys } = accuracyReflowInfo();
    acc.h = Math.max(MINH, acc.h - delta);
    for (const k of belowKeys) S.layout[k].y = Math.max(0, S.layout[k].y - delta);
    S._accReflow = { delta, belowKeys };
  } else if (expanded && S._accReflow) {
    // Expand: restore the panel's height and push the same modules back down.
    const { delta, belowKeys } = S._accReflow;
    acc.h += delta;
    for (const k of belowKeys) if (S.layout[k]) S.layout[k].y += delta;
    S._accReflow = null;
  }
  applyLayout(); growCanvas();
}
/* ---------------- Reorganize: panel selection + grid ---------------- */
const selectedPanels = new Set();
let cancelPanelGesture = null;      // set while a drag/resize runs, so it can be ended before a new one
function visiblePanelKeys() {
  return [...UI.canvas.querySelectorAll(".mod")]
    .filter((mod) => !mod.hidden && getComputedStyle(mod).display !== "none" && S.layout[mod.dataset.mod])
    .map((mod) => mod.dataset.mod);
}
function selectedPanelKeys() { return visiblePanelKeys().filter((key) => selectedPanels.has(key)); }
function togglePanelSelection(key) {
  if (!S.reorganize) return;
  if (selectedPanels.has(key)) selectedPanels.delete(key); else selectedPanels.add(key);
  syncPanelSelection();
}
// Reflect the selection on the modules (outline + pressed toggle + group-aware tooltips) and let the
// toolbar update its count. Runs on every selection change, including while rearranging.
function syncPanelSelection() {
  const group = selectedPanelKeys().length > 1;
  for (const mod of UI.canvas.querySelectorAll(".mod")) {
    const selected = S.reorganize && selectedPanels.has(mod.dataset.mod);
    mod.classList.toggle("panel-selected", selected);
    mod.querySelector(".mod-select")?.setAttribute("aria-pressed", String(selected));
    mod.querySelector(".mod-handle").title = selected && group ? "Drag to move selected panels" : "Drag to move";
    for (const grip of mod.querySelectorAll(".mod-resize")) {
      grip.title = selected && group ? "Drag to scale selected panels"
        : grip.classList.contains("e") ? "Drag to change width"
        : grip.classList.contains("s") ? "Drag to change height" : "Drag to resize";
    }
  }
  renderReorgBanner();
}
function selectPanels(keys) {
  selectedPanels.clear();
  for (const key of keys) selectedPanels.add(key);
  syncPanelSelection();
}
// "Right panels" selects everything sitting right of the board — the usual side-column block.
function selectRightPanels() {
  const board = S.layout.board; if (!board) return;
  selectPanels(visiblePanelKeys().filter((key) => S.layout[key].x >= board.x + board.w - 2));
}
// Snap only to the grid the toolbar shows — no magnetic pull toward neighbour modules' edges, so a
// panel goes exactly where you drop it. The spacing is validated, not trusted: a hand-edited storage
// value falls back to the default.
function layoutGridSize() {
  return LAYOUT_GRIDS.some(([size]) => size === S.settings.layoutGridSize) ? S.settings.layoutGridSize : DEFAULT_SETTINGS.layoutGridSize;
}
function snapGrid(v) { const size = layoutGridSize(); return Math.round(v / size) * size; }
// Where a resize edge lands: the grid line nearest the dragged edge, never closer to the origin
// than the module's minimum size (rounded up to the grid, so the line it picks is on-grid).
function snapPanelEdge(origin, size, delta, minimum) {
  if (!delta) return size;
  const grid = layoutGridSize(), edge = Math.max(snapGrid(origin + size + delta), Math.ceil((origin + minimum) / grid) * grid);
  return edge - origin;
}
function setLayoutGridSize(value) {
  cancelPanelGesture?.();
  S.settings.layoutGridSize = Number(value);
  S.settings.layoutGridSize = layoutGridSize();
  renderReorgBanner();
  return browserAPI.storage.local.set({ settings: settingsForStorage() });
}
function makeMovable(mod, handle, grips, key) {
  // One gesture engine for both kinds: it freezes the boxes when the drag begins and re-applies the
  // pure group transform on every move, so a group can be moved or scaled as one. Ctrl/Cmd/Shift on
  // a handle toggles the panel in the selection instead of dragging, which is how a group is built.
  const begin = (kind, target) => (e) => {
    if (!S.reorganize || e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    cancelPanelGesture?.();
    if (e.ctrlKey || e.metaKey || e.shiftKey) { togglePanelSelection(key); return; }
    if (!selectedPanels.has(key)) selectPanels([key]);
    const keys = selectedPanelKeys(), group = keys.length > 1;
    const start = structuredClone(S.layout);
    const bounds = panelGroupBounds(start, keys), box = start[key];
    if (!bounds || !box) return;
    const sx = e.clientX, sy = e.clientY;
    clearTimeout(_saveLayoutT);   // this gesture owns the autosave from here on
    for (const name of keys) UI.canvas.querySelector('[data-mod="' + name + '"]').classList.add(kind === "move" ? "dragging" : "resizing");
    try { target.setPointerCapture(e.pointerId); } catch {}
    const apply = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (kind === "move") {
        // Snap the group's own bounds, so the whole cluster lands on the grid regardless of where
        // inside it the handle was grabbed.
        S.layout = movePanelGroup(start, keys, dx ? snapGrid(bounds.x + dx) - bounds.x : 0, dy ? snapGrid(bounds.y + dy) - bounds.y : 0);
      } else if (group) {
        // Scale about the group's top-left: the east grip reads the widest member, the south grip
        // the tallest and the corner both, so the pointer stays near the edge it grabbed.
        const rx = box.x + box.w - bounds.x, ry = box.y + box.h - bounds.y;
        const factor = kind === "e" ? 1 + dx / rx : kind === "s" ? 1 + dy / ry : 1 + (dx * rx + dy * ry) / (rx * rx + ry * ry);
        S.layout = scalePanelGroup(start, keys, factor);
      } else {
        const b = { ...box };
        if (kind.includes("e")) b.w = snapPanelEdge(box.x, box.w, dx, modMinW(key));
        if (kind.includes("s")) b.h = snapPanelEdge(box.y, box.h, dy, MINH);
        S.layout = { ...start, [key]: b };
      }
      applyLayout(); growCanvas();
      if (keys.includes("board")) alignPlayers();
    };
    const move = (ev) => { if (ev.pointerId === e.pointerId) apply(ev); };
    const finish = (cancelled, ev) => {
      if (ev && ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", blur);
      try { target.releasePointerCapture(e.pointerId); } catch {}
      cancelPanelGesture = null;
      if (cancelled) { S.layout = start; applyLayout(); growCanvas(); }
      else if (ev) apply(ev);
      for (const name of keys) UI.canvas.querySelector('[data-mod="' + name + '"]').classList.remove("dragging", "resizing");
      saveLayout();
      if (keys.includes("board")) alignPlayers();
    };
    const up = (ev) => finish(false, ev), cancel = (ev) => finish(true, ev), blur = () => finish(true);
    cancelPanelGesture = blur;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", blur);
  };
  handle.addEventListener("pointerdown", begin("move", handle));
  for (const dir of ["e", "s", "se"]) grips[dir].addEventListener("pointerdown", begin(dir, grips[dir]));
}
// Back to the automatic layout and its window-dependent fit.
function resetLayout() {
  S._accReflow = null;   // drop any collapse offset so the fresh layout isn't double-adjusted
  S.layout = structuredClone(DEFAULT_LAYOUT);
  S.layoutMode = "auto";
  if (S.reorganize) toggleReorganize();
  applyLayoutMode();
  saveLayout();
  requestAnimationFrame(alignPlayers);
  return initTabZoom();
}
// Open the screen-size preview (screen-preview.html) in a new tab. The preview receives this tab's
// game, view position, layout and preferences through sessionStorage — window.open copies it
// synchronously, and the temporary handoff key is removed again right after — while the preview tab
// itself runs on memory storage, so nothing it does is saved.
function openScreenSizePreview() {
  if (VIEWPORT_PREVIEW) { window.parent.focus(); return; }   // already a preview: bring the viewer forward
  const job = { pgn: S.pgn, meta: S.meta || {}, source: "pgn" };
  // A finished review travels with the preview, so its panels show the real thing immediately.
  if (S.pgn && !S.analyzing && !S.analysisError && completeAnalysis(S, S.total + 1)) {
    job.analysis = { pgn: S.pgn, settingsKey: analysisSettingsKey(), engineBuild: S.activeEngineBuild,
      evals: S.evals, bests: S.bests, multipv: S.analyzedMultipv };
  }
  const display = { width: window.innerWidth, height: window.innerHeight, pixelRatio: window.devicePixelRatio || 1,
    insetWidth: Math.max(0, window.outerWidth - window.innerWidth) + Math.max(0, window.screen.width - window.screen.availWidth),
    insetHeight: Math.max(0, window.outerHeight - window.innerHeight) + Math.max(0, window.screen.height - window.screen.availHeight) };
  const key = "screen-size-preview", previous = window.sessionStorage.getItem(key);
  try {
    window.sessionStorage.setItem(key, JSON.stringify({ job, idx: S.idx, display,
      preferences: { settings: S.settings, layout: layoutForSave(), layoutMode: S.layoutMode, layoutVersion: LAYOUT_VERSION } }));
    const opened = window.open(_url("screen-preview.html"), "_blank");
    if (!opened && browserAPI.tabs?.create) return browserAPI.tabs.create({ url: _url("screen-preview.html") });
  } finally {
    if (previous == null) window.sessionStorage.removeItem(key); else window.sessionStorage.setItem(key, previous);
  }
}
// Reorganize mode: while ON, panels can be dragged/resized (handles + grips appear); while OFF
// they're locked and hover shows nothing. The arranged layout auto-saves and persists. Entering it
// from the automatic layout freezes what is on screen into a custom canvas first.
function toggleReorganize() {
  if (!S.reorganize && !isCustomLayout()) {
    S.layout = snapshotLayout();
    // The snapshot holds the breakdown as it is shown; record the collapse offset so the saved
    // baseline is the expanded one, like every other canvas layout (see layoutForSave()).
    S._accReflow = S.qbreakExpanded ? null : accuracyReflowInfo();
    S.layoutMode = "custom";
    applyLayoutMode();
    saveLayout();
    // The snapshot already fits at the current zoom. Refitting here would change
    // every panel's apparent size just for unlocking its drag handles.
  }
  cancelPanelGesture?.();
  S.reorganize = !S.reorganize;
  if (S.reorganize) reviewEffects.clear();   // effects never play inside the free canvas
  if (!S.reorganize) selectedPanels.clear();
  UI.canvas.classList.toggle("reorganizing", S.reorganize);
  if (S.reorganize && UI.settings) UI.settings.hidden = true; // move the settings panel out of the way
  syncPanelSelection();                                       // updates the modules and the toolbar
  if (UI.settings && !UI.settings.hidden) renderSettings();   // refresh the button label if open
}
// The Reorganize toolbar (upstream): a movable bar with the grid spacing, the selection actions and
// the layout export, plus a minimise toggle so it can shrink to the drag handle while inspecting.
let reorgToolbarPosition = null, reorgToolbarMinimized = false, cleanupReorgToolbar = null;
function positionReorgToolbar(banner, x, y) {
  const rect = banner.getBoundingClientRect(), margin = 8;
  const left = Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin));
  const top = Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin));
  reorgToolbarPosition = { x: left, y: top };
  Object.assign(banner.style, { left: left + "px", top: top + "px", bottom: "auto", transform: "none" });
}
function makeReorgToolbarMovable(banner) {
  const handle = banner.querySelector(".reorg-drag");
  let cancelDrag = null;
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation(); cancelDrag?.();
    const rect = banner.getBoundingClientRect(), previous = reorgToolbarPosition && { ...reorgToolbarPosition };
    try { handle.setPointerCapture(e.pointerId); } catch {}
    banner.classList.add("toolbar-dragging");
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      positionReorgToolbar(banner, rect.left + ev.clientX - e.clientX, rect.top + ev.clientY - e.clientY);
    };
    const finish = (cancelled, ev) => {
      if (ev && ev.pointerId !== e.pointerId) return;
      if (!cancelled && ev) move(ev);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", blur);
      try { handle.releasePointerCapture(e.pointerId); } catch {}
      banner.classList.remove("toolbar-dragging"); cancelDrag = null;
      if (cancelled) {
        reorgToolbarPosition = previous;
        if (previous) positionReorgToolbar(banner, previous.x, previous.y);
        else for (const key of ["left", "top", "bottom", "transform"]) banner.style[key] = "";
      }
    };
    const up = (ev) => finish(false, ev), cancel = (ev) => finish(true, ev), blur = () => finish(true);
    cancelDrag = blur;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", blur);
  });
  // The drag handle is keyboard-reachable too: arrows nudge the bar, Shift moves it faster.
  handle.addEventListener("keydown", (e) => {
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!direction) return;
    e.preventDefault(); e.stopPropagation();
    const rect = banner.getBoundingClientRect(), step = e.shiftKey ? 10 : 1;
    positionReorgToolbar(banner, rect.left + direction[0] * step, rect.top + direction[1] * step);
  });
  const resize = () => { cancelDrag?.(); if (reorgToolbarPosition) positionReorgToolbar(banner, reorgToolbarPosition.x, reorgToolbarPosition.y); };
  window.addEventListener("resize", resize);
  return () => { cancelDrag?.(); window.removeEventListener("resize", resize); };
}
// The exported layout: what is saved (the expanded baseline), what is on screen right now, which
// panels were visible and on which viewport — so a layout can be read back or filed with a report.
function panelLayoutExport() {
  return { schema: "chess-review-layout-v1", layoutVersion: LAYOUT_VERSION, layoutMode: S.layoutMode,
    layout: structuredClone(layoutForSave()), displayedLayout: structuredClone(isCustomLayout() ? S.layout : snapshotLayout()),
    accuracyExpanded: S.qbreakExpanded, visiblePanels: visiblePanelKeys(),
    viewport: { width: window.innerWidth, height: window.innerHeight, devicePixelRatio: window.devicePixelRatio || 1 } };
}
function exportPanelLayout() {
  const blob = new window.Blob([JSON.stringify(panelLayoutExport(), null, 2) + "\n"], { type: "application/json" });
  const url = window.URL.createObjectURL(blob), link = el("a", { href: url, download: "chess-review-layout.json" });
  document.body.append(link); link.click(); link.remove(); setTimeout(() => window.URL.revokeObjectURL(url), 1000);
}
// Read a file written by exportPanelLayout(). Its `layout` holds the expanded Accuracy baseline, the
// same form saveLayout() stores. Panels missing from the file keep the current box; boxes for panels
// this build has no module for are ignored the same way. A file that is not a layout, or that carries
// an invalid box, is refused whole — never half-applied.
/* ---------------- Annotated PGN export ----------------
   Writes the current review as a PGN with engine evals, centipawn loss and move-category
   comments baked in, so the review can be re-imported elsewhere or shared as an annotated file. */
function exportAnnotatedPgn() {
  if (!S.pgn || S.total === 0) return;
  const headers = { ...S.headers };
  headers["Annotator"] = "Chess Review";
  try { headers["Source"] = "Chess Review " + chrome.runtime.getManifest().version; } catch {}
  const lines = [];
  for (const [k, v] of Object.entries(headers)) {
    if (v == null || v === "") continue;
    lines.push(`[${k} "${String(v).replace(/"/g, '\\"')}"]`);
  }
  lines.push("");
  for (let ply = 1; ply <= S.total; ply++) {
    const p = S.positions[ply];
    if (!p || !p.san) continue;
    const moveNum = ply % 2 === 1 ? `${(ply + 1) / 2}. ` : "";
    const san = p.san;
    const ann = [];
    const evalRoot = S.evals[ply];
    if (evalRoot) {
      const cp = evalRoot.cp != null ? evalRoot.cp : (evalRoot.mate != null ? (evalRoot.mate > 0 ? 10000 : -10000) : null);
      if (cp != null) ann.push(`[%eval ${cp}]`);
    }
    const best = S.bests && S.bests[ply - 1];
    if (best && evalRoot && evalRoot.cp != null) {
      const playedCp = evalRoot.cp;
      const bestCp = best.score?.cp != null ? best.score.cp : null;
      if (bestCp != null) {
        const loss = Math.max(0, bestCp - playedCp);
        if (loss > 0) ann.push(`[%caml ${Math.round(loss)}]`);
      }
    }
    const cls = S.classif && S.classif[ply];
    if (cls && cls !== "best" && cls !== "book") ann.push(`; ${cls.charAt(0).toUpperCase() + cls.slice(1)}`);
    const comment = ann.length ? ` {${ann.join(" ")}}` : "";
    lines.push(moveNum + san + comment);
  }
  const result = S.headers?.Result || "*";
  lines.push(result);
  const pgnText = lines.join("\n") + "\n";
  const blob = new window.Blob([pgnText], { type: "application/x-chess-pgn" });
  const url = window.URL.createObjectURL(blob);
  const name = (headers["Event"] || "review").replace(/[^a-z0-9_-]/gi, "_") + "-annotated.pgn";
  const link = el("a", { href: url, download: name });
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => window.URL.revokeObjectURL(url), 1000);
}
function parsePanelLayout(data) {
  if (!data || data.schema !== "chess-review-layout-v1" || !data.layout || typeof data.layout !== "object") return null;
  // In production S.layout is always set before any UI exists; the fallback keeps the parser usable
  // on a blank page and in the test harness, which runs the app without its startup.
  const baseline = layoutForSave() || DEFAULT_LAYOUT, layout = {};
  let found = 0;
  for (const key of Object.keys(baseline)) {
    const box = data.layout[key];
    if (box === undefined) { layout[key] = structuredClone(baseline[key]); continue; }
    const valid = box && ["x", "y", "w", "h"].every((p) => Number.isFinite(box[p])) && box.w > 0 && box.h > 0
      && (box.scale === undefined || (Number.isFinite(box.scale) && box.scale > 0));
    if (!valid) return null;
    layout[key] = { x: box.x, y: box.y, w: box.w, h: box.h, ...(box.scale === undefined ? {} : { scale: box.scale }) };
    found++;
  }
  return found ? { layout, layoutMode: data.layoutMode === "custom" ? "custom" : "auto" } : null;
}
async function applyPanelLayout(data) {
  const imported = parsePanelLayout(data);
  if (!imported) { toast("That file isn't a Chess Review panel layout."); return false; }
  S._accReflow = null;
  if (S.reorganize) toggleReorganize();   // an import replaces the arrangement; leave the canvas
  S.layout = imported.layout;
  S.layoutMode = imported.layoutMode;
  applyLayoutMode();
  saveLayout();
  // An imported arrangement is a custom choice; a premade setup no longer describes this interface.
  if (S.settings.uiSetup !== "custom") { S.settings.uiSetup = "custom"; browserAPI.storage.local.set({ settings: settingsForStorage() }); }
  if (UI.settings && !UI.settings.hidden) renderSettings();
  toast("Panel layout imported.");
  return true;
}
// The file picker: a real <input type="file"> keeps the browser's own dialog, and the work happens
// off the click path. `cancel` fires when the dialog is dismissed, so the throwaway input is removed.
function importPanelLayout() {
  const inp = el("input", { type: "file", accept: "application/json,.json", style: { display: "none" } });
  inp.addEventListener("cancel", () => inp.remove());
  inp.addEventListener("change", async () => {
    const file = inp.files && inp.files[0];
    inp.remove();
    if (!file) return;
    if (file.size > 1024 * 1024) { toast("That file is too large to be a panel layout."); return; }
    let data = null;
    try { data = JSON.parse(await file.text()); } catch {}
    await applyPanelLayout(data);
  });
  document.body.append(inp);
  inp.click();
}
function renderReorgBanner() {
  let banner = document.querySelector(".reorg-banner");
  if (!S.reorganize) { cleanupReorgToolbar?.(); cleanupReorgToolbar = null; banner?.remove(); return; }
  if (!banner) {
    banner = el("div", { class: "reorg-banner", role: "toolbar", "aria-label": "Reorganize panels" },
      el("div", { class: "reorg-bar" },
        el("button", { type: "button", class: "reorg-drag", "aria-label": "Move layout toolbar",
          title: "Drag to move the toolbar, or use arrow keys. Select panels to move or scale them together." },
          el("span", { "aria-hidden": "true", html: HANDLE_SVG }), el("span", {}, "Layout")),
        el("label", { class: "reorg-grid" }, "Grid",
          el("select", { "aria-label": "Layout grid spacing", onchange: (e) => setLayoutGridSize(e.target.value) },
            ...LAYOUT_GRIDS.map(([size, name]) => el("option", { value: String(size) }, name + " · " + size + " px")))),
        el("button", { type: "button", class: "reorg-minimize", onclick: () => { reorgToolbarMinimized = !reorgToolbarMinimized; renderReorgBanner(); } }),
        el("button", { type: "button", class: "reorg-done", onclick: toggleReorganize }, "Done")),
      el("div", { class: "reorg-actions" },
        el("button", { type: "button", "data-reorg": "right", onclick: selectRightPanels }, "Right panels"),
        el("button", { type: "button", "data-reorg": "all", onclick: () => selectPanels(visiblePanelKeys()) }, "All"),
        el("button", { type: "button", "data-reorg": "clear", onclick: () => selectPanels([]) }, "Clear"),
        el("span", { class: "reorg-count", role: "status" }),
        el("button", { type: "button", "data-reorg": "export", onclick: exportPanelLayout }, "Export")));
    document.body.append(banner);
    cleanupReorgToolbar = makeReorgToolbarMovable(banner);
  }
  banner.classList.toggle("is-minimized", reorgToolbarMinimized);
  banner.querySelector(".reorg-grid").hidden = reorgToolbarMinimized;
  banner.querySelector(".reorg-actions").hidden = reorgToolbarMinimized;
  const minimize = banner.querySelector(".reorg-minimize"), label = reorgToolbarMinimized ? "Expand layout toolbar" : "Minimize layout toolbar";
  minimize.textContent = reorgToolbarMinimized ? "+" : "−";
  minimize.setAttribute("aria-label", label); minimize.title = label;
  minimize.setAttribute("aria-expanded", String(!reorgToolbarMinimized));
  if (reorgToolbarPosition) positionReorgToolbar(banner, reorgToolbarPosition.x, reorgToolbarPosition.y);
  const count = selectedPanelKeys().length, grid = layoutGridSize();
  // The visible grid follows the selection: the spacing the user picked paints the canvas.
  UI.canvas.style.setProperty("--layout-grid-size", grid + "px");
  UI.canvas.style.setProperty("--layout-grid-major", grid * 4 + "px");
  banner.querySelector(".reorg-grid select").value = String(grid);
  banner.querySelector(".reorg-count").textContent = count + " panel" + (count === 1 ? "" : "s") + " selected";
  banner.querySelector("[data-reorg=clear]").disabled = !count;
}

/* ---------------- Board ---------------- */
function makeBoardBadge(cls) {
  const cfg = QUALITY[cls];
  return el("img", {
    class: "sq-badge", src: qIcon(cls), alt: categoryName(cls), draggable: "false", tabindex: "0",
    onpointerenter: (e) => { if (e.pointerType !== "touch" && !e.buttons) showBoardBadgeTip(e.currentTarget, cls); },
    onpointerleave: hideBoardBadgeTip,
    onfocus: (e) => showBoardBadgeTip(e.currentTarget, cls),
    onblur: hideBoardBadgeTip,
    onpointerdown: hideBoardBadgeTip,
    onkeydown: (e) => { if (e.key === "Escape") hideBoardBadgeTip(); },
  });
}
function showBoardBadgeTip(target, cls) {
  const cfg = QUALITY[cls];
  if (!cfg || !target.isConnected) return;
  let tip = document.getElementById("boardBadgeTip");
  if (!tip) {
    tip = el("div", { id: "boardBadgeTip", class: "board-badge-tip", role: "tooltip", "aria-hidden": "true" });
    document.body.append(tip);
    window.addEventListener("resize", hideBoardBadgeTip);
    window.addEventListener("scroll", hideBoardBadgeTip, true);
    window.addEventListener("blur", hideBoardBadgeTip);
  }
  tip.textContent = categoryName(cls);
  const r = target.getBoundingClientRect();
  // Measuring before showing also establishes the initial style for the first fade-in.
  const w = tip.offsetWidth, h = tip.offsetHeight, gap = 8, margin = 8;
  const left = Math.max(margin, Math.min(window.innerWidth - w - margin, r.left + r.width / 2 - w / 2));
  const above = r.top - h - gap;
  const top = Math.max(margin, Math.min(window.innerHeight - h - margin, above >= margin ? above : r.bottom + gap));
  tip.style.left = left + "px";
  tip.style.top = top + "px";
  tip.setAttribute("aria-hidden", "false");
  tip.classList.add("show");
}
function hideBoardBadgeTip() {
  const tip = document.getElementById("boardBadgeTip");
  if (tip) { tip.classList.remove("show"); tip.setAttribute("aria-hidden", "true"); }
}
function makePiece(type, side) {
  // Only the two bundled SVG sets remain (Cburnett = "image", Merida); anything else → default set.
  const setFolder = BUNDLED_PIECE_SETS[S.settings.pieceStyle] || BUNDLED_PIECE_SETS.image;
  const code = (side === "w" ? "w" : "b") + type.toUpperCase(); // wK, bN …
  return el("img", { class: "piece-img", src: _url(`pieces-img/${setFolder}/${code}.svg`), alt: "", draggable: "false" });
}
function buildBoard() {
  const files = ["a","b","c","d","e","f","g","h"];
  const ranks = [8,7,6,5,4,3,2,1];
  const rowOrder = S.flipped ? [...ranks].reverse() : ranks;
  const colOrder = S.flipped ? [...files].reverse() : files;
  const board = el("div", { class: "board ps-" + S.settings.pieceStyle });
  sqByName = {};
  S._occ = null; S._lastPosTo = null;
  rowOrder.forEach((rank, ri) => {
    colOrder.forEach((file, ci) => {
      const name = file + rank;
      const rIdx = 8 - rank, cIdx = files.indexOf(file);
      const light = (rIdx + cIdx) % 2 === 0;
      const sq = el("div", { class: "sq " + (light ? "light" : "dark") + (ri === 0 ? " top-row" : "") + (ci === colOrder.length - 1 ? " right-col" : "") });
      if (ci === 0) sq.append(el("span", { class: "coord rank" }, rank));
      if (ri === rowOrder.length - 1) sq.append(el("span", { class: "coord file" }, file));
      sqByName[name] = sq;
      board.append(sq);
    });
  });
  const existing = UI.boardWrap.querySelector(".board");
  if (existing) existing.replaceWith(board);
  else UI.boardWrap.append(board);
  clearBoardArt(board);
  applyBoardFrame(board);
  paintBoard();
}
let mateMarkFen = null, mateMarkSquare = null;
function matedSquare(fen) {
  if (fen !== mateMarkFen) {
    mateMarkFen = fen;
    try { mateMarkSquare = matedKingSquare(new Chess(fen)); } catch { mateMarkSquare = null; }
  }
  return mateMarkSquare;
}
// Re-paint the board's checkmate badge in place when its style changes: the mate-mark layer
// dedupes on the badge key, so the dataset must move together with the content (upstream's
// refreshBadgeAppearance, mate half only — the fork has no grade-badge nodes or badge tips).
function refreshMateBadgeStyle() {
  const badgeKey = checkmateBadgeSvg(S.settings);
  for (const layer of document.querySelectorAll(".mate-badge-layer")) {
    const badge = layer.querySelector(".mate-badge");
    if (!badge) continue;
    layer.dataset.badgeKey = badgeKey;
    badge.replaceChildren(document.createRange().createContextualFragment(badgeKey));
  }
}
// The classification the board shows for the position in view: the category of the move that led
// to it (mainline), the variation position's own category, or nothing while practicing. Shared by
// paintBoard() and the in-place annotation refresh below so the two can never disagree.
function boardCategory() {
  const solvePly = S.practice ? S.practice.spots[S.practice.i] - 1 : -1;
  if (S.practice && S.idx !== solvePly + 1) return null;
  if (S.analysisMode && S.variation && S.variation.idx > 0) return activePos().classif || null;
  if (!S.analysisMode) return S.classif[S.idx] || null;
  return null;
}
function paintBoard() {
  // The Player profile swaps the review board for its own; repainting it here would draw the
  // reviewed position over the game the profile is showing.
  if (profileOwnsBoard()) return;
  hideBoardBadgeTip();
  const pos = activePos();
  const boardEl = UI.boardWrap.querySelector(".board");
  // The gray "analysis" look marks a side line branching off a reviewed game. On the standalone
  // Explore board every move is part of the free-play line, so the board stays at full colour.
  if (boardEl) boardEl.classList.toggle("analysis", S.analysisMode && !S.meta?.explore);
  const rows = pos.fen.split(" ")[0].split("/");
  const newOcc = {};
  for (let r = 0; r < 8; r++) {
    let c = 0;
    for (const ch of rows[r]) { if (/\d/.test(ch)) c += +ch; else { newOcc["abcdefgh"[c] + (8 - r)] = ch; c++; } }
  }
  // Delta repaint: only squares whose piece actually changed are cleared and rebuilt. Every other
  // square keeps its existing piece node (and any in-progress drag), so stepping through a game no
  // longer tears down and recreates all 64 squares on every ply.
  const prevOcc = S._occ || {};
  const changed = {};
  for (const name of Object.keys(newOcc)) { if (newOcc[name] !== prevOcc[name]) changed[name] = true; }
  for (const name of Object.keys(prevOcc)) { if (!(name in newOcc)) changed[name] = true; }
  // In practice the board stays clean: the solve position shows no last-move highlight, and NO
  // move is categorized except the actual mistake being practiced (S.idx = solvePos+1, shown
  // during the slow replay). This keeps the board from hinting anything while you think.
  const solvePly = S.practice ? S.practice.spots[S.practice.i] - 1 : -1;
  const clean = !!S.practice && S.idx === solvePly;
  const hl = clean ? new Set() : new Set([pos.from, pos.to].filter(Boolean));
  // Get classification for the current position (mainline or variation)
  const cls = boardCategory();
  // The from/to squares are tinted with the classification color at 0.5 alpha;
  // without a classification we fall back to the neutral yellow highlight.
  const tint = cls && QUALITY[cls]
    ? `color-mix(in srgb, ${QUALITY[cls].color} 50%, transparent)`
    : null;
  const mated = matedSquare(pos.fen);
  // The classification badge lives on the destination square of the move just played. Clear it
  // from the previous destination so it can't linger on a square whose piece didn't change.
  const prevTo = S._lastPosTo;
  if (prevTo != null && prevTo !== pos.to) {
    const oldSq = sqByName[prevTo];
    if (oldSq) { const oldBadge = oldSq.querySelector(".sq-badge"); if (oldBadge) oldBadge.remove(); oldSq.classList.remove("has-badge"); }
  }
  S._lastPosTo = pos.to;
  for (const [name, sq] of Object.entries(sqByName)) {
    const isHl = hl.has(name);
    sq.classList.toggle("hl", isHl);
    sq.classList.toggle("has-badge", name === pos.to && !!(cls && QUALITY[cls]));
    if (isHl && tint) sq.style.setProperty("--hl-color", tint);
    else sq.style.removeProperty("--hl-color");
    if (changed[name]) {
      sq.querySelectorAll(".piece, .piece-svg, .piece-img, .sq-badge").forEach((n) => n.remove());
      const ch = newOcc[name];
      if (ch) sq.append(makePiece(ch.toUpperCase(), ch === ch.toUpperCase() ? "w" : "b"));
      if (name === pos.to && cls && QUALITY[cls]) { sq.append(makeBoardBadge(cls)); }
    } else if (name === pos.to && cls && QUALITY[cls]) {
      // Occupancy unchanged, but the classification may have changed since the last paint.
      // Refresh the badge so it always matches the current category.
      const oldBadge = sq.querySelector(".sq-badge");
      if (!oldBadge || oldBadge.alt !== categoryName(cls)) {
        if (oldBadge) oldBadge.remove();
        sq.append(makeBoardBadge(cls));
      }
    }
  }
  S._occ = newOcc;
  if (boardEl) mateMark(boardEl, sqByName[mated], mated, S.flipped, S.settings);
  // Dopamine effects (upstream's integration point, adapted): fire on the FIRST result for a
  // position — the module dedupes on the key, so repaints and later corrections never replay
  // it. The fork has no embedded learning workspace (Learn is its own page), so that guard
  // from upstream's condition is simply absent.
  reviewEffects.update(boardEl, {
    key: JSON.stringify([S.pgn, S.idx, S.analysisMode, S.variation?.idx, pos.fen]),
    category: cls, square: pos.to, flipped: S.flipped,
    enabled: S.settings.reviewMode === "dopamine" && !S.practice && !S.reorganize && !S.blank,
    motion: S.settings.uiAnim !== false,
  });
  renderBestArrow();
  renderUserArrows();
  renderThreatArrow();
  renderUserMarks();
  renderSelection();
  renderPracticeHint();
}
// Repaint only the square annotations (category tint, board badge, best-move arrow) WITHOUT
// rebuilding the pieces. The live board needs this: its search for a position finishes after the
// move is already on the board, and a full paintBoard() would restart every piece node (and any
// drag in progress) just to show what the arriving evaluation changed.
function refreshBoardAnnotations() {
  const pos = activePos();
  const cls = boardCategory();
  const tint = cls && QUALITY[cls]
    ? `color-mix(in srgb, ${QUALITY[cls].color} 50%, transparent)`
    : null;
  for (const [name, sq] of Object.entries(sqByName)) {
    const isHl = name === pos.from || name === pos.to;
    const wantBadge = name === pos.to && !!(cls && QUALITY[cls]);
    sq.classList.toggle("has-badge", wantBadge);
    if (isHl) {
      if (tint) sq.style.setProperty("--hl-color", tint);
      else sq.style.removeProperty("--hl-color");
    }
    const badge = sq.querySelector(".sq-badge");
    if (wantBadge) { if (!badge) sq.append(makeBoardBadge(cls)); }
    else if (badge) badge.remove();
  }
  renderBestArrow();
}

/* ---------------- Best-move arrow ----------------
   Coordinate space: an 8×8 SVG over the board. The arrow starts near the outgoing
   edge of its origin square so its tail does not cover the piece. Respects S.flipped. */
function arrowXY(sq, flipped = S.flipped) {
  const f = sq.charCodeAt(0) - 97;          // a..h -> 0..7
  const r = parseInt(sq.slice(1), 10) - 1;  // 1..8 -> 0..7
  return flipped
    ? { x: (7 - f) + 0.5, y: r + 0.5 }      // black at the bottom
    : { x: f + 0.5, y: (7 - r) + 0.5 };     // white at the bottom
}
function arrowIsKnight(a, b) {
  const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
  return (dx === 1 && dy === 2) || (dx === 2 && dy === 1);
}
function arrowWaypoints(a, b) {
  if (!arrowIsKnight(a, b)) return [a, b];
  // Knight: go the LONG axis (the side with length 2) first, then a 90° elbow.
  const longHorizontal = Math.abs(b.x - a.x) === 2;
  const elbow = longHorizontal ? { x: b.x, y: a.y } : { x: a.x, y: b.y };
  return [a, elbow, b];
}
function arrowBuild(pts, headLen, headHalf) {
  const n = pts.length;
  const tip = pts[n - 1], prev = pts[n - 2];
  const dx = tip.x - prev.x, dy = tip.y - prev.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;                  // direction of the last leg
  const base = { x: tip.x - ux * headLen, y: tip.y - uy * headLen };
  const shaft = pts.slice(0, n - 1).concat([base]);
  // Move the tail toward the first leg's exit edge. On a straight arrow this
  // follows the move; on a knight arrow it follows the long leg to its elbow.
  const firstDx = pts[1].x - pts[0].x, firstDy = pts[1].y - pts[0].y;
  const firstMax = Math.max(Math.abs(firstDx), Math.abs(firstDy)) || 1;
  shaft[0] = { x: pts[0].x + firstDx / firstMax * 0.4,
               y: pts[0].y + firstDy / firstMax * 0.4 };
  const nx = -uy, ny = ux;                             // perpendicular
  const head = [
    { x: base.x + nx * headHalf, y: base.y + ny * headHalf },
    { x: base.x - nx * headHalf, y: base.y - ny * headHalf },
    tip,
  ];
  return { shaft, head };
}
const arrowFmt = (p) => `${+p.x.toFixed(4)},${+p.y.toFixed(4)}`;
function renderBestArrow() {
  if (profileOwnsBoard()) return;   // the profile board draws its own hint arrows
  const board = UI.boardWrap.querySelector(".board");
  if (!board) return;
  let svg = board.querySelector("svg.best-arrow");
  // While a clicked engine line auto-plays, hide the arrow — its per-position best move often
  // diverges from the line being shown (especially deeper in), which is misleading.
  if (S.lineWalking) { if (svg) svg.remove(); return; }
  // During mistake practice the arrow would give the answer away → hide it.
  if (S.practice) { if (svg) svg.remove(); return; }
  // If the user played the best move themselves (Best/Great/Brilliant), the arrow is redundant;
  // on a Book move it's meaningless (it's opening theory, not a single "best" move) - so the
  // arrow isn't shown on the mainline for any of those classifications. The live board is an
  // analysis board being played, so it keeps the arrow for the position in view instead of
  // blanking it whenever the move played happened to be Book or the engine's own choice.
  const cls = (!S.analysisMode && !isLiveBoard() && S.idx > 0) ? S.classif[S.idx] : null;
  // Forced belongs here too: with one legal move the arrow can only point at the move already played.
  if (cls === "best" || cls === "forced" || cls === "great" || cls === "brilliant" || cls === "book") { if (svg) svg.remove(); return; }

  if (!S.settings.bestArrow) { if (svg) svg.remove(); return; }

  const best = activeBest();
  if (!best) { if (svg) svg.remove(); return; }

  const maxLines = Math.max(1, S.settings.engineLines || 1);
  const rawMoves = [];
  if (best.lines && best.lines.length) {
    for (const l of best.lines) {
      const mv = (l.pv || "").split(/\s+/)[0];
      if (mv && mv.length >= 4) rawMoves.push(mv);
    }
  }
  // Lines can be present but pv-less (older saved games, terminal-adjacent results); the single
  // best move was always drawn before multi-PV arrows, so keep it as the fallback.
  if (!rawMoves.length && best.bestmove && best.bestmove.length >= 4) rawMoves.push(best.bestmove);

  const moves = [];
  for (const m of rawMoves) {
    if (!moves.includes(m)) {
      moves.push(m);
      if (moves.length >= maxLines) break;
    }
  }

  if (!moves.length) { if (svg) svg.remove(); return; }

  if (!svg) {
    svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "best-arrow");
    svg.setAttribute("viewBox", "0 0 8 8");
    svg.setAttribute("preserveAspectRatio", "none");
    board.append(svg);
  }

  const bestColor = /^#[0-9a-f]{6}$/i.test(S.settings.bestArrowColor || "")
    ? S.settings.bestArrowColor : ARROW_COLOR;
  const candidateColor = "#5a8bef";

  const arrowNodes = [];
  // Render lower ranks first so Rank 1 (best move) is rendered last and stays on top in SVG
  for (let i = moves.length - 1; i >= 0; i--) {
    const uci = moves[i];
    const rank = i + 1;
    const color = rank === 1 ? bestColor : candidateColor;
    const scale = rank === 1 ? 1.0 : Math.max(0.4, 1.0 - (rank - 1) * 0.16);

    const a = arrowXY(uci.slice(0, 2)), b = arrowXY(uci.slice(2, 4));
    const headLen = S.settings.arrowHead * scale;
    const headHalf = headLen * 0.70;
    const shaftWidth = S.settings.arrowShaft * scale;

    const { shaft, head } = arrowBuild(arrowWaypoints(a, b), headLen, headHalf);
    arrowNodes.push(arrowNode(shaft, head, color, shaftWidth));
  }

  svg.replaceChildren(...arrowNodes);
}

// Keep saved arrow settings in attributes, never interpolate them into markup.
function arrowNode(shaft, head, color, shaftWidth = S.settings.arrowShaft, opacity = S.settings.arrowOpacity) {
  const node = (tag, attrs) => {
    const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs)) n.setAttribute(key, String(value));
    return n;
  };
  const group = node("g", { fill: color, opacity });
  group.append(
    node("polyline", { points: shaft.map(arrowFmt).join(" "), fill: "none", stroke: color,
      "stroke-width": shaftWidth, "stroke-linejoin": "round", "stroke-linecap": "butt" }),
    node("polygon", { points: head.map(arrowFmt).join(" "), stroke: "none" }),
  );
  return group;
}

/* ---------------- User arrows + square marking (analysis) ----------------
   The user marks/draws on the board with the RIGHT mouse button (like chess.com/lichess):
   • right-click + drag  → arrow (knight moves in an L-shape via the same geometry as the
     best-move arrow; same style settings opacity/shaft/head, just yellow/orange).
   • right-click on a single square (no drag) → mark the square (red tint, --mc-marked).
   Arrows/marks toggle by repeating the same action, are all cleared by a left-click
   on the board, and reset automatically when you change moves. */
function squareFromEvent(e) {
  const board = UI.boardWrap.querySelector(".board");
  if (!board) return null;
  const b = boardInner(board);
  const x = e.clientX - b.left, y = e.clientY - b.top;
  if (x < 0 || y < 0 || x >= b.width || y >= b.height) return null;
  const col = Math.max(0, Math.min(7, Math.floor(x / (b.width / 8))));
  const row = Math.max(0, Math.min(7, Math.floor(y / (b.height / 8))));
  const files = ["a","b","c","d","e","f","g","h"];
  const ranks = [8,7,6,5,4,3,2,1];
  const file = (S.flipped ? [...files].reverse() : files)[col];
  const rank = (S.flipped ? [...ranks].reverse() : ranks)[row];
  return file + rank;
}
function toggleUserArrow(from, to) {
  if (!from || !to || from === to) return;
  const i = S.userArrows.findIndex((a) => a.from === from && a.to === to);
  if (i >= 0) S.userArrows.splice(i, 1);   // same arrow again → remove it
  else S.userArrows.push({ from, to });
  renderUserArrows();
}
// preview: temporary arrow during dragging (drawn on top of the saved ones).
function renderUserArrows(preview) {
  if (profileOwnsBoard()) return;   // the profile board is not the review board to mark up
  const board = UI.boardWrap.querySelector(".board");
  if (!board) return;
  let svg = board.querySelector("svg.user-arrows");
  const arrows = preview ? S.userArrows.concat([preview]) : S.userArrows;
  if (!arrows.length) { if (svg) svg.remove(); return; }
  if (!svg) {
    svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "user-arrows");
    svg.setAttribute("viewBox", "0 0 8 8");
    svg.setAttribute("preserveAspectRatio", "none");
    board.append(svg);
  }
  const headLen = S.settings.arrowHead;
  const headHalf = headLen * 0.70;
  svg.replaceChildren(...arrows.map((ar) => {
    const a = arrowXY(ar.from), b = arrowXY(ar.to);
    const { shaft, head } = arrowBuild(arrowWaypoints(a, b), headLen, headHalf);
    return arrowNode(shaft, head, USER_ARROW_COLOR);
  }));
}
function refreshArrows() { renderBestArrow(); renderUserArrows(); renderThreatArrow(); }
// Create a ready Engine, trying the user's chosen build and then the other bundled build
// if it can't load. Every build is bundled, so a fallback never
// needs the network. The build that actually started is recorded in S.activeEngineBuild so the
// Engine tab reflects what's really running — essential if e.g. NNUE ever stops working. `opts` are
// the UCI options (Hash / Skill Level); applying them also awaits the handshake, which now REJECTS
// on a dead build (timeout / worker error) instead of hanging forever.
let _engineFellBack = false; // warn once per page if we ever leave the preferred build
// Native engine support is optional: a browser may lack Native Messaging, and the test harness
// strips imports — so check before touching it, and leave the WASM path completely untouched.
function nativeEngineSupported() {
  return typeof NativeEngine === "function"
    && typeof nativeMessagingSupported === "function"
    && nativeMessagingSupported();
}
// `pin.build` pins ONE build and never falls back — used to replace an engine that died in the
// middle of a review. Mixing builds inside one review would silently null that side's accuracy,
// because calibrated-review refuses to average the evidence of two different builds.
async function createEngine(opts = {}, pin = null) {
  const pinned = isKnownEngineBuild(pin?.build) ? pin.build : null;
  const preferred = pinned
    || (isKnownEngineBuild(S.settings.enginePath) ? S.settings.enginePath : DEFAULT_SETTINGS.enginePath);
  const order = pinned ? [pinned] : [preferred, ...ENGINE_FALLBACK_ORDER.filter(key => key !== preferred)];
  let lastErr = null;
  let preferredErr = null; // why the user's chosen build could not start (shown instead of hiding it)
  for (const key of order) {
    if (key === NATIVE_BUILD && S.nativeFailures >= 2) {
      // Circuit breaker: two failed native starts in a row mean a broken install (missing helper,
      // AV quarantine, bad enginePath). Stop retrying on every review - each retry costs a
      // handshake timeout before the WASM fallback - until the user presses Recheck after fixing it.
      lastErr = lastErr || new Error("native engine failed repeatedly this session");
      if (key === preferred) {
        preferredErr = lastErr;
        S.nativeTripped = true;
      }
      continue;
    }
    if (key === NATIVE_BUILD && !nativeEngineSupported()) {
      lastErr = lastErr || new Error("the native engine helper is not available");
      if (key === preferred) preferredErr = lastErr;
      continue;
    }
    let eng = null;
    try {
      eng = key === NATIVE_BUILD ? new NativeEngine({ uciOptions: opts }) : new Engine(ENGINE_BUILDS[key]);
      await eng.setOptions(opts); // awaits the handshake; throws if this build failed to load
      eng.buildKey = key;
      if (key === NATIVE_BUILD) {
        // Remember what the helper REALLY launched, so an engine that is not Stockfish 19 is never
        // shown under the "Stockfish 19 (Native)" name.
        S.nativeEngineInfo = eng.engineInfo || null;
        S.nativeScoring = (eng.capabilities || []).includes(NATIVE_SCORING_CAPABILITY);
        S.nativeFailure = null;
        S.nativeFailures = 0; S.nativeTripped = false;
      }
      if (S.settings.enginePath === preferred) {
        if (key !== preferred) S.engineFallbackBuild = key;
        setActiveEngineBuild(key);
      }
      if (key !== preferred && !_engineFellBack) {
        _engineFellBack = true;
        const why = preferredErr && preferredErr.message ? ` Reason: ${preferredErr.message}` : "";
        console.warn(`[Chess Review] engine build '${preferred}' failed to load — fell back to '${key}'.${why} ` +
          `The Engine tab now shows the build that's actually running.`);
      }
      return eng;
    } catch (e) {
      lastErr = e;
      if (key === preferred) preferredErr = e;
      if (key === NATIVE_BUILD) {
        S.nativeFailure = (e && e.message) ? String(e.message).slice(0, 300) : "unknown error";
        // Only native start failures feed the breaker; a bundled build failing says nothing about the helper.
        S.nativeFailures = (S.nativeFailures || 0) + 1;
      }
      try { eng?.terminate(); } catch {}
    }
  }
  throw lastErr || new Error("No Stockfish build could be started.");
}
// Record (and surface) which build is actually running. Re-render the spots that name the engine so
// a fallback is visible immediately, both in the live Engine panel and the settings Build row.
function setActiveEngineBuild(key) {
  if (S.activeEngineBuild === key && !S.engineFallbackBuild) return;
  S.activeEngineBuild = key;
  try { renderEngineCurrent(); } catch {}
  if (UI.settings && !UI.settings.hidden && S.settingsTab === "engine") { try { renderSettings(); } catch {} }
}
// The build name to display: what's actually running if known, else the user's selection.
function activeEngineName() {
  const key = S.engineFallbackBuild || S.activeEngineBuild || S.settings.enginePath;
  let name = ENGINE_NAME[key] || "Stockfish";
  // A native helper pointed at something that is not Stockfish 19 must never be shown under the
  // "Stockfish 19 (Native)" name — say what it really is.
  if (key === NATIVE_BUILD && S.nativeEngineInfo && S.nativeEngineInfo.verified === false) {
    name = `${S.nativeEngineInfo.name || "Unidentified engine"} (native, not Stockfish 19)`;
  }
  // Flag a fallback explicitly so it's obvious the chosen build isn't the one in use.
  return (S.engineFallbackBuild && S.engineFallbackBuild !== S.settings.enginePath) ? `${name} (fallback)` : name;
}
// The engine panel's header line: the same build (fallback flag included), short enough for one row.
// The full name stays in the tooltip.
function engineHeaderText() {
  const name = activeEngineName().replace(/^Stockfish\s*/, "SF").replace(/\s*\((Native)\)/, " Native")
    .replace(/\s*\(fallback\)$/, " · fallback");
  return `${name} · d${S.settings.engineDepth}`;
}

// Shared on-demand engine for the lightweight extras (threat preview + practice judging),
// kept separate from the analysis batch + the analysis-mode live engine.
async function getHelperEngine() {
  if (!S.helperEngine) {
    S.helperEngine = await createEngine({ Hash: S.settings.engineHash, "Skill Level": S.settings.engineSkill });
  }
  return S.helperEngine;
}
// FEN with the OPPONENT (the side that isn't yours) to move: if it's already their turn this is
// the position itself (their best reply); otherwise it's a "pass" (null move) — what they'd play
// if it were their turn, i.e. the threat against the move you just made.
function threatFen(fen) {
  const opp = S.meSide === "w" ? "b" : "w";
  const p = fen.split(" ");
  if (p[1] === opp) return fen;
  p[1] = opp;
  p[3] = "-"; // en-passant target is no longer valid after a "pass"
  return p.join(" ");
}
// "Show the threat": draw the opponent's best move (as if it were their turn) as a yellow arrow.
let _threatToken = 0;
async function renderThreatArrow() {
  if (profileOwnsBoard()) return;   // the threat arrow belongs to the reviewed position, not the profile's game
  const board = UI.boardWrap.querySelector(".board");
  if (!board) return;
  let svg = board.querySelector("svg.threat-arrow");
  const clear = () => { if (svg) svg.remove(); };
  // Off, mid-analysis, during a line walk or practice → no threat arrow.
  if (!S.settings.showThreat || S.analyzing || S.lineWalking || S.practice) { clear(); return; }
  const fen = activePos().fen;
  if (terminalScore(fen)) { clear(); return; }
  let uci = S.threatCache.get(fen);
  if (uci === undefined) {
    const token = ++_threatToken;
    let eng; try { eng = await getHelperEngine(); } catch { return; }
    if (token !== _threatToken) return;
    eng.stop();
    let res; try { res = await eng.analyse(threatFen(fen), Math.min(14, S.settings.engineDepth), 1); } catch { return; }
    if (token !== _threatToken) return;
    uci = res && res.bestmove ? res.bestmove : null;
    S.threatCache.set(fen, uci);
    if (activePos().fen !== fen) return;          // position changed while we searched
    svg = board.querySelector("svg.threat-arrow"); // (board may have been rebuilt)
  }
  if (!uci || uci.length < 4) { clear(); return; }
  if (!svg) {
    svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "threat-arrow");
    svg.setAttribute("viewBox", "0 0 8 8");
    svg.setAttribute("preserveAspectRatio", "none");
    board.append(svg);
  }
  const a = arrowXY(uci.slice(0, 2)), b = arrowXY(uci.slice(2, 4));
  const headLen = S.settings.arrowHead, headHalf = headLen * 0.70;
  const { shaft, head } = arrowBuild(arrowWaypoints(a, b), headLen, headHalf);
  svg.replaceChildren(arrowNode(shaft, head, USER_ARROW_COLOR));
}
// Single-square marking (red tint). Toggles on repeated right-click on the same square.
function toggleMark(sq) {
  if (!sq) return;
  const i = S.userMarks.indexOf(sq);
  if (i >= 0) S.userMarks.splice(i, 1);
  else S.userMarks.push(sq);
  renderUserMarks();
}
function renderUserMarks() {
  for (const [name, sq] of Object.entries(sqByName)) {
    const on = S.userMarks.includes(name);
    sq.classList.toggle("marked", on);
  }
}
// Clear all user arrows and marks (e.g. on left-click or move change).
function clearUserMarkup() {
  let changed = false;
  if (S.userArrows.length) { S.userArrows = []; changed = true; }
  if (S.userMarks.length) { S.userMarks = []; changed = true; }
  if (changed) { renderUserArrows(); renderUserMarks(); }
}
/* ---------------- Legal moves + piece selection (analysis mode) ---------------- */
function sideToMove(fen) { return fen.split(" ")[1]; }
function pieceOn(fen, sq) { try { return new Chess(fen).get(sq) || null; } catch { return null; } }
function legalTargets(fen, sq) {
  try { return new Chess(fen).moves({ square: sq, verbose: true }); } catch { return []; }
}
function isLegalTarget(fen, from, to) {
  return legalTargets(fen, from).some((m) => m.to === to);
}
// True when moving from→to is a pawn reaching the last rank (the player must pick a piece).
function needsPromotion(fen, from, to) {
  return legalTargets(fen, from).some((m) => m.to === to && m.promotion);
}

/* ---------------- Promotion picker ----------------
   A real piece-selection panel (like chess.com/lichess) instead of silently auto-queening. It sits
   over the board on the promotion file: the queen on the promotion square, then knight, rook,
   bishop running back into the board. Click a piece, press Q/N/R/B, or click outside / press
   Escape / right-click to cancel the move. Used by explore/variation moves and mistake practice. */
const PROMO_ORDER = [["q", "Queen"], ["n", "Knight"], ["r", "Rook"], ["b", "Bishop"]];
let promoPicker = null;   // { root, from, to } while the panel is open
function closePromotionPicker() {
  if (!promoPicker) return false;
  const p = promoPicker; promoPicker = null;
  p.root.remove();
  if (sqByName[p.from]) sqByName[p.from].classList.remove("promo-from");
  return true;
}
// Ask which piece to promote to. `onPick(pieceLetter)` runs only if the player chooses; cancelling
// just closes the panel and deselects (the move is not made). Falls back to a queen only when
// there is no board to draw on.
function askPromotion(fen, from, to, onPick) {
  closePromotionPicker();
  const board = UI.boardWrap && UI.boardWrap.querySelector(".board");
  if (!board || !sqByName[to]) { onPick("q"); return; }
  const color = sideToMove(fen);
  const fileIdx = "abcdefgh".indexOf(to[0]), rank = +to[1];
  const col = S.flipped ? 7 - fileIdx : fileIdx;
  const row = S.flipped ? rank - 1 : 8 - rank;
  const fromTop = row < 4;   // the panel grows from the promotion square toward the middle of the board
  const root = el("div", { class: "promo-picker", role: "dialog", "aria-label": "Choose promotion piece" });
  const panel = el("div", { class: "promo-panel" + (fromTop ? "" : " from-bottom"), style: { left: col * 12.5 + "%", top: fromTop ? "0%" : "50%" } });
  const cancel = () => { if (closePromotionPicker()) { S.selectedSq = null; renderSelection(); } };
  for (const [letter, name] of PROMO_ORDER) {
    const btn = el("button", { class: "promo-opt", type: "button", title: `${name} (${letter.toUpperCase()})`, "aria-label": `Promote to ${name.toLowerCase()}`, "data-piece": letter },
      makePiece(letter, color));
    btn.addEventListener("click", (e) => { e.stopPropagation(); closePromotionPicker(); onPick(letter); });
    panel.append(btn);
  }
  root.append(panel);
  // The board's own pointerdown handler (select/drag/arrows) must never see clicks on the picker.
  root.addEventListener("pointerdown", (e) => { e.stopPropagation(); if (e.target === root) { e.preventDefault(); cancel(); } });
  root.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); cancel(); });
  board.append(root);
  sqByName[from]?.classList.add("promo-from");
  promoPicker = { root, from, to };
  const first = panel.querySelector(".promo-opt"); if (first) first.focus({ preventScroll: true });
}
// Keyboard while the picker is open: Q/N/R/B choose, Escape cancels, any other key just closes it
// (so e.g. the arrow keys still navigate). Returns true when the key was fully handled.
function promotionKey(e) {
  if (!promoPicker) return false;
  if (e.key === "Escape") { closePromotionPicker(); S.selectedSq = null; renderSelection(); return true; }
  const k = (e.key || "").toLowerCase();
  if (!e.ctrlKey && !e.metaKey && !e.altKey && PROMO_ORDER.some(([l]) => l === k)) {
    const btn = promoPicker.root.querySelector(`.promo-opt[data-piece="${k}"]`);
    if (btn) { e.preventDefault(); btn.click(); return true; }
  }
  if (e.key === "Tab" || e.key === "Enter" || e.key === " " || /^Shift|Control|Alt|Meta$/.test(e.key)) return false;   // let focus/click work normally
  closePromotionPicker(); S.selectedSq = null; renderSelection();
  return false;
}
// Draw the selected piece + legal target squares (dot / capture ring).
function renderSelection() {
  for (const sq of Object.values(sqByName)) sq.classList.remove("sel", "legal", "legal-cap");
  const from = S.selectedSq;
  if (!from || !sqByName[from]) return;
  sqByName[from].classList.add("sel");
  for (const m of legalTargets(activePos().fen, from)) {
    const t = sqByName[m.to]; if (!t) continue;
    t.classList.add(m.captured || m.flags.includes("e") ? "legal-cap" : "legal");
    // A Chess960 castle also offers the king's destination square (m.to is the rook's square).
    if (m.kingTo && m.kingTo !== m.to && m.kingTo !== from) sqByName[m.kingTo]?.classList.add("legal");
  }
}

/* ---------------- Board input: moves (click + drag) + right-click arrows/marks ---------------- */
function initBoardInput() {
  const wrap = UI.boardWrap;
  wrap.addEventListener("contextmenu", (e) => e.preventDefault());
  // Never let the browser start its own image/element drag on the board (the stray ghost image).
  wrap.addEventListener("dragstart", (e) => e.preventDefault());
  wrap.addEventListener("pointerdown", (e) => {
    if (e.button === 2) { rightPointerDown(e); return; }
    if (e.button !== 0) return;
    // During practice the board only accepts moves while you're actively solving (not while it's
    // rolling to the next mistake or checking your answer).
    if (S.practice && (!S.practice.solving || S.practice.busy)) { e.preventDefault(); return; }
    // Any left-click clears the user's own arrows and square marks.
    clearUserMarkup();
    const sq = squareFromEvent(e);
    const fen = activePos().fen;
    const pc = sq ? pieceOn(fen, sq) : null;
    const own = pc && pc.color === sideToMove(fen);
    // 1) click-to-move: a piece is selected and this is a legal target
    if (sq && S.selectedSq && sq !== S.selectedSq && isLegalTarget(fen, S.selectedSq, sq)) {
      const from = S.selectedSq; S.selectedSq = null;
      e.preventDefault(); applyUserMove(from, sq); return;
    }
    // 2) grab a piece → lift it with a drag ghost (also takes over from an auto best-move walk).
    //    Your own piece gets selected (legal-move dots + click-to-move). A wrong-side piece can
    //    still be picked up and dragged, but it has no legal moves — so releasing it does nothing
    //    and the piece snaps back, signalling that it's not that side's turn. preventDefault also
    //    stops the browser's own image-drag (the stray "ghost image" you could drag off the board).
    if (sq && pc) {
      e.preventDefault();
      stopLineWalk();
      if (own) { S.selectedSq = sq; renderSelection(); }
      else { S.selectedSq = null; renderSelection(); }
      startDrag(e, sq);
      return;
    }
    // 3) otherwise: deselect (arrows/marks already cleared above)
    S.selectedSq = null; renderSelection();
  });
}
function rightPointerDown(e) {
  const from = squareFromEvent(e);
  if (!from) return;
  e.preventDefault();
  // No live preview during the drag: the arrow is only drawn when the user releases
  // (i.e. once the decision about where the arrow should point has been made).
  const up = (ev) => {
    window.removeEventListener("pointerup", up);
    const sq = squareFromEvent(ev);
    if (sq && sq !== from) toggleUserArrow(from, sq);   // drag → arrow
    else if (sq === from) toggleMark(from);             // click on a single square → mark
  };
  window.addEventListener("pointerup", up);
}
// Drag: a floating piece clone follows the mouse; release on a legal square → move.
function startDrag(e, from) {
  const board = UI.boardWrap.querySelector(".board");
  if (!board) return;
  const cell = boardInner(board).width / 8;
  const orig = sqByName[from] && sqByName[from].querySelector(".piece, .piece-svg, .piece-img");
  const ghost = el("div", { class: "drag-piece ps-" + S.settings.pieceStyle });
  if (orig) ghost.append(orig.cloneNode(true));
  ghost.style.width = ghost.style.height = cell + "px";
  document.body.append(ghost);
  const place = (ev) => { ghost.style.left = ev.clientX + "px"; ghost.style.top = ev.clientY + "px"; };
  place(e);
  if (orig) orig.style.visibility = "hidden";
  let moved = false, lastHover = null, done = false;
  const setHover = (sq) => {
    if (lastHover && sqByName[lastHover]) sqByName[lastHover].classList.remove("drag-over");
    if (sq && sqByName[sq] && isLegalTarget(activePos().fen, from, sq)) { sqByName[sq].classList.add("drag-over"); lastHover = sq; }
    else lastHover = null;
  };
  // Shared cleanup (idempotent): remove listeners + ghost, show the original piece again.
  const finish = () => {
    if (done) return; done = true;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("contextmenu", onCtx);
    ghost.remove();
    if (orig) orig.style.visibility = "";
    if (lastHover && sqByName[lastHover]) sqByName[lastHover].classList.remove("drag-over");
  };
  // Cancel: put the piece back where it was picked up, and deselect.
  const cancel = () => { if (done) return; finish(); S.selectedSq = null; renderSelection(); };
  // Right-click while dragging → cancel (both via contextmenu and the button bitmask).
  const onCtx = (ev) => { ev.preventDefault(); cancel(); };
  const move = (ev) => {
    if (ev.buttons & 2) { cancel(); return; }
    moved = true; place(ev); setHover(squareFromEvent(ev));
  };
  const up = (ev) => {
    if (done) return;                 // already cancelled via right-click
    finish();
    const target = squareFromEvent(ev);
    if (moved) {
      if (target && target !== from && isLegalTarget(activePos().fen, from, target)) {
        S.selectedSq = null; applyUserMove(from, target, false);   // drag → no animation
      } else { S.selectedSq = null; renderSelection(); }   // drag without a legal target → deselect
    }
    // pure click (not moved) → keep the selection for click-to-move
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("contextmenu", onCtx);
}

/* ---------------- Analysis mode: moves, variations, live engine ---------------- */
function playSanSound(san) {
  if (!S.settings.sound) return;
  playEvent(sanSound(san));
}
// Make a user move from the shown position. Starts/extends a variation (analysis mode),
// unless the move on the mainline is simply the next mainline move.
function applyUserMove(from, to, animate = true, promotion = null) {
  // During mistake practice a move is an answer attempt, not a variation — route it there.
  if (S.practice) { if (S.practice.solving && !S.practice.busy) practiceAttempt(from, to); return; }
  stopLineWalk();
  const fen = activePos().fen;
  // A pawn reaching the last rank: let the player choose the piece instead of auto-queening.
  if (!promotion && needsPromotion(fen, from, to)) {
    askPromotion(fen, from, to, (piece) => {
      // Ignore a late pick if the position changed underneath the open panel.
      if (!S.practice && activePos().fen === fen) applyUserMove(from, to, animate, piece);
    });
    return;
  }
  let c, mv;
  try { c = new Chess(fen); mv = c.move({ from, to, promotion: promotion || "q" }); } catch { mv = null; }
  if (!mv) { S.selectedSq = null; renderSelection(); return; }
  const node = { fen: c.fen(), san: mv.san, from: mv.from, to: mv.kingTo || mv.to, castleTo: mv.kingTo && mv.kingTo !== mv.to ? mv.to : null, color: mv.color, promotion: mv.promotion || "", captured: mv.captured || "", eval: null, best: null };
  // Live board: a move from the end of the line is a move in the game, not a variation. Moving from
  // an earlier ply still starts a variation, which is what makes reviewing the live game possible
  // without ending it.
  if (isLiveBoard() && !S.analysisMode && S.idx === S.total) {
    livePlayMove(mv, animate, from, to);
    return;
  }
  if (!S.analysisMode) {
    // Following the recorded game stays on the mainline, including over positions whose evaluation is
    // still pending - only a *different* legal move starts a variation (upstream d79a1e58).
    const nextMain = S.positions[S.idx + 1];
    // A Chess960 castle may be played onto the king's destination OR onto its rook (the recorded
    // square) — both shapes follow the mainline instead of forking a variation.
    if (nextMain && nextMain.from === from && (nextMain.to === to || nextMain.castleTo === to)
      && (nextMain.promotion || "") === (mv.promotion || "")) {
      S.selectedSq = null; go(S.idx + 1); return;
    }
    S.variation = { 
      branchIdx: S.idx, 
      positions: [{ 
        fen: S.positions[S.idx].fen, 
        san: null, 
        eval: S.evals[S.idx] || null, 
        best: S.bests[S.idx] || null 
      }, node], 
      idx: 1 
    };
    S.analysisMode = true;
  } else {
    const v = S.variation;
    v.positions = v.positions.slice(0, v.idx + 1);   // truncate on a new branch
    v.positions.push(node);
    v.idx = v.positions.length - 1;
  }
  S.selectedSq = null;
  playSanSound(mv.san);
  paintBoard();
  // On drag the piece is already where you released it — so no slide animation
  // (otherwise it "jumps" back to the start square and slides forward again).
  if (animate && S.settings.moveAnim) animateMove(from, to);
  renderEvalBar(); renderPlayers(); renderControls(); renderReview(); renderEngineCurrent();
  requestLiveEval();
}
// Click an engine line → play the whole PV out as a variation from the shown position.
function playLine(pv) {
  const ucis = (pv || "").split(/\s+/).filter(Boolean);
  if (!ucis.length) return;
  if (!S.analysisMode) {
    const currentPos = activePos();
    const currentIdx = S.analysisMode && S.variation ? S.variation.idx : S.idx;
    const isMainline = !S.analysisMode;
    S.variation = { 
      branchIdx: isMainline ? S.idx : S.variation.branchIdx, 
      positions: [{ 
        fen: currentPos.fen, 
        san: null, 
        eval: isMainline ? (S.evals[S.idx] || null) : (currentPos.eval || null),
        best: isMainline ? (S.bests[S.idx] || null) : (currentPos.best || null)
      }], 
      idx: 0 
    };
    S.analysisMode = true;
  } else {
    const v = S.variation;
    v.positions = v.positions.slice(0, v.idx + 1);
  }
  const v = S.variation;
  const startIdx = v.idx; // the position the user was on when the line was clicked
  let c; try { c = new Chess(v.positions[v.idx].fen); } catch { return; }
  for (const u of ucis) {
    let mv; try { mv = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u.slice(4, 5) || "q" }); } catch { mv = null; }
    if (!mv) break;
    v.positions.push({ fen: c.fen(), san: mv.san, from: mv.from, to: mv.to, color: mv.color, promotion: mv.promotion || "", captured: mv.captured || "", eval: null, best: null });
  }
  // Start just one move into the line (not at the end) — the rest plays out automatically.
  v.idx = Math.min(startIdx + 1, v.positions.length - 1);
  S.selectedSq = null;
  // No best-move arrow while a clicked line plays out: the engine's best move for each position
  // often differs from the line's next move (the PV tail is unreliable), which is confusing.
  S.lineWalking = true;
  playSanSound(v.positions[v.idx].san);
  paintBoard();
  renderEvalBar(); renderPlayers(); renderControls(); renderReview(); renderEngineCurrent();
  requestLiveEval();
  startLineWalk();   // auto-step through the rest of the line (~2 s per move)
}
// Automatic walkthrough of the clicked engine line. Steps one move forward every
// LINE_WALK_MS until the end of the variation. Any manual navigation (keyboard,
// the on-screen buttons, board moves, exiting analysis) calls stopLineWalk(), so the
// walkthrough halts right where the user took over.
const LINE_WALK_MS = 2000;
function stopLineWalk() {
  closePromotionPicker();   // any navigation / new move dismisses an open promotion panel
  if (S.lineWalkTimer) { clearTimeout(S.lineWalkTimer); S.lineWalkTimer = null; }
  S.lineWalking = false;   // user took over → best-move arrow allowed again
  stopBestWalk();
}
function startLineWalk() {
  stopLineWalk();
  S.lineWalking = true;    // suppress the best-move arrow for the auto-played line moves
  const tick = () => {
    S.lineWalkTimer = null;
    const v = S.variation;
    if (!S.analysisMode || !v || v.idx >= v.positions.length - 1) { S.lineWalking = false; return; } // ended / left analysis
    variationStep(1);   // auto-step (does NOT call stopLineWalk, unlike navNext/navPrev)
    if (S.analysisMode && S.variation && S.variation.idx < S.variation.positions.length - 1) {
      S.lineWalkTimer = setTimeout(tick, LINE_WALK_MS);
    } else {
      S.lineWalking = false;   // reached the end of the line
    }
  };
  S.lineWalkTimer = setTimeout(tick, LINE_WALK_MS);
}

/* ---------------- "Play best moves from here" ----------------
   Unlike clicking a line (which plays a fixed PV whose tail is unreliable), this re-analyzes
   EACH position at full depth and plays the engine's actual best move, building the variation
   move by move until checkmate/draw — or until the user takes over (any nav, a board move,
   picking up a piece, or exiting all call stopLineWalk → stopBestWalk). */
const BEST_WALK_MS = 850;       // pause to view the highlighted best move before it's played
const BEST_WALK_MAX = 300;      // safety cap so a dead-but-undetected draw can't loop forever
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function stopBestWalk() {
  S.bestWalkToken++;            // invalidate any in-flight walk
  if (S.bestWalking) { S.bestWalking = false; }
}
async function playBestMoves() {
  stopLineWalk();              // cancel any other walk (also bumps bestWalkToken)
  if (!S.analysisMode) {
    const currentPos = activePos();
    const isMainline = true;
    S.variation = { 
      branchIdx: S.idx, 
      positions: [{ 
        fen: currentPos.fen, 
        san: null, 
        eval: isMainline ? (S.evals[S.idx] || null) : (currentPos.eval || null),
        best: isMainline ? (S.bests[S.idx] || null) : (currentPos.best || null)
      }], 
      idx: 0 
    };
    S.analysisMode = true;
  } else {
    S.variation.positions = S.variation.positions.slice(0, S.variation.idx + 1); // play out from here
  }
  S.selectedSq = null;
  const token = ++S.bestWalkToken;
  S.bestWalking = true;
  paintBoard(); renderEvalBar(); renderPlayers(); renderControls(); renderReview(); renderEngineCurrent();
  for (let n = 0; n < BEST_WALK_MAX; n++) {
    if (token !== S.bestWalkToken || !S.analysisMode || !S.variation) return;
    const v = S.variation;
    const pos = v.positions[v.idx];
    await requestLiveEval();
    if (token !== S.bestWalkToken || !S.analysisMode || S.variation !== v) return;
    if (S.liveError || variationTerminal(v, v.idx) || !pos.best) break;
    renderEvalBar(); renderBestArrow(); renderEngineCurrent();
    const uci = (pos.best.bestmove || "");
    if (uci.length < 4) break;                          // no legal move → done
    await sleep(BEST_WALK_MS);                          // let the user see the suggested move
    if (token !== S.bestWalkToken || !S.analysisMode || !S.variation) return;
    // Play the best move.
    let c, mv;
    try { c = new Chess(pos.fen); mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4, 5) || "q" }); } catch { mv = null; }
    if (!mv) break;
    v.positions.push({ fen: c.fen(), san: mv.san, from: mv.from, to: mv.to, color: mv.color, promotion: mv.promotion || "", captured: mv.captured || "", eval: null, best: null });
    v.idx = v.positions.length - 1;
    playSanSound(mv.san);
    paintBoard(); renderEvalBar(); renderPlayers(); renderControls(); renderReview(); renderEngineCurrent();
    // Classify the move that was just played
    await requestLiveEval();
  }
  if (token === S.bestWalkToken) { S.bestWalking = false; renderControls(); renderEngineCurrent(); }
}
// Live analysis of the current variation position (its own engine instance, so the batch isn't disturbed).
async function requestLiveEval() {
  const token = ++S.liveToken; // navigation always invalidates pending work, even on cache hits
  if (!S.analysisMode || !S.variation) return;
  const v = S.variation, idx = v.idx, pos = v.positions[idx];
  const valid = () => token === S.liveToken && S.analysisMode && S.variation === v
    && v.idx === idx && v.positions[idx] === pos;
  S.liveError = null;
  S.liveEngine?.cancelPending();
  S.liveEngine?.stop();
  refreshVariation();
  try {
    // The classifier looks back up to three moves, requiring four prior positions.
    const missing = [];
    for (let i = idx; i >= Math.max(0, idx - 4); i--) {
      if (!v.positions[i].best || !v.positions[i].eval) missing.push(i);
    }
    if (!missing.length) return;
    const eng = await ensureLiveEngine();
    if (!valid()) return;
    for (const i of missing) {
      const node = v.positions[i];
      const terminal = variationTerminal(v, i);
      const res = terminal ? { score: terminal, bestmove: null, pv: "", lines: [] }
        : await eng.analyse(node.fen, S.settings.engineDepth, S.settings.engineLines,
          // Upstream's analyse() preview callback: provisional search snapshots paint the
          // variation in real time while the search runs, instead of waiting for the final result.
          preview => {
            if (!valid()) return;
            node.searchPreview = preview; node.searchPreviewToken = token;
            refreshVariation();
          });
      if (!valid()) return;
      node.eval = terminal || whiteRel(res.score, node.fen);
      node.best = res;
      node.searchPreview = null;
      refreshVariation();
    }
  } catch (e) {
    if (!valid()) return;
    S.liveError = "Stockfish stopped before this position was ready.";
    if (S.liveEngine?.dead) { S.liveEngine.terminate(); S.liveEngine = null; }
    refreshVariation();
  } finally {
    // Drop any provisional previews this token started so a stale search can't leave a ghost line.
    for (const node of v.positions) {
      if (node.searchPreviewToken === token) node.searchPreview = null;
    }
    if (valid()) refreshVariation();
  }
}

function refreshVariation() {
  if (!S.analysisMode || !S.variation) return;
  classifyVariationMoves();
  paintBoard(); renderEvalBar(); renderMoves(); renderPlayers(); renderControls();
  renderReview(); renderStats(); renderEngineCurrent();
}

function invalidateVariationEvals() {
  const all = new Set(S.savedVars || []);
  if (S.variation) all.add(S.variation);
  for (const v of all) for (const p of v.positions) { p.eval = null; p.best = null; p.classif = null; }
}

function resetLiveEngine() {
  S.liveToken++; S.panelToken++; S.liveEngineGeneration++;
  panelPending.clear();        // in-flight panel searches belong to the engine being dropped
  stopPanelPrecalculation();   // a warm-up job holds an engine of its own; rebuild it for the new identity
  S.liveEngine?.terminate();
  S.liveEngine = null; S.liveEnginePromise = null; S.liveError = null;
}

async function ensureLiveEngine() {
  if (S.liveEngine && !S.liveEngine.dead) return S.liveEngine;
  if (!S.liveEnginePromise) {
    const generation = S.liveEngineGeneration;
    const pending = createEngine({ Hash: S.settings.engineHash, "Skill Level": S.settings.engineSkill })
      .then(eng => {
        if (generation !== S.liveEngineGeneration) { eng.terminate(); throw new Error("Analysis cancelled"); }
        S.liveEngine = eng;
        return eng;
      });
    S.liveEnginePromise = pending;
    pending.finally(() => { if (S.liveEnginePromise === pending) S.liveEnginePromise = null; }).catch(() => {});
  }
  return S.liveEnginePromise;
}

function variationTerminal(v, idx) {
  // Preserve repetition history rather than asking a fresh board about a single FEN.
  const chess = new Chess(S.positions[0].fen);
  const positions = [...S.positions.slice(1, v.branchIdx + 1), ...v.positions.slice(1, idx + 1)];
  for (const p of positions) chess.move({ from: p.from, to: p.to, promotion: p.promotion || undefined });
  if (chess.isCheckmate()) return { mate: chess.turn() === "w" ? -1 : 1 };
  return chess.isDraw() ? { cp: 0 } : null;
}

/* ---------------- Live board ----------------
   The board is an ordinary game whose PGN grows one move at a time, so nothing here re-implements
   scoring: the classifier, accuracy, Elo estimate and per-phase split all come from computeDerived()
   on S.positions/S.evals/S.bests, exactly as they do for a fetched game. Each played move only
   needs the tail positions searched (the classifier looks back four plies), and when the game ends
   the finished PGN is handed back to applyGame(), which analyses it in full and saves it to the
   library through the normal path. */

// Search whatever evidence the line still lacks, then refresh the review panels. During play that
// is only the positions at the tail, because every earlier one was filled when it was reached; after
// a reload it is the whole game, so the live accuracy and Elo always cover every move played.
async function requestLiveAnalysis() {
  const active = () => isLiveBoard() || liveFinishPending();
  if (!active()) return;
  const token = ++S.liveToken;
  const gen = S.liveGen || 0;
  const valid = () => token === S.liveToken && gen === (S.liveGen || 0) && active();
  const missing = [];
  for (let i = 0; i <= S.total; i++) {
    if (!S.evals[i] || !S.bests[i]) missing.push(i);
  }
  try {
    const eng = await ensureLiveEngine();
    if (!valid()) return;
    let lastPaint = 0;
    for (const i of missing) {
      const node = S.positions[i];
      const terminal = terminalScore(node.fen, i);
      const res = terminal
        ? { score: terminal, bestmove: null, pv: "", lines: [] }
        : await eng.analyse(node.fen, S.settings.engineDepth, Math.max(1, S.settings.engineLines),
          searchHistory(S.positions, i));
      if (!valid()) return;
      S.bests[i] = res;
      S.evals[i] = terminal || whiteRel(res.score, node.fen);
      // Throttled repaint while catching up (same idea as the batch's flushProgress): the numbers
      // climb move by move instead of appearing only when the whole backlog is done.
      if (Date.now() - lastPaint > 120) { lastPaint = Date.now(); computeDerived(); renderLive(); }
    }
    // Great and a won-position Brilliant compare the played move with the runner-up. The live search
    // uses the panel's line count (usually 1), so fetch that second line for the few key moves only -
    // exactly as the finished review does. Skipped when every position already has its evidence.
    await annotateKeyMoves([eng], valid);
    if (!valid()) return;
    computeDerived();
    renderLive();
  } catch (e) {
    if (!valid()) return;
    // Nothing was missing, so the board is already scored and only the optional runner-up pass failed:
    // never replace a finished position with an engine error.
    if (!missing.length) return;
    // Same retry affordance explore uses (renderReview renders the "Retry analysis" button).
    S.liveError = "Stockfish stopped before this position was ready.";
    if (S.liveEngine?.dead) { S.liveEngine.terminate(); S.liveEngine = null; }
    renderLive();
  }
}

// Drop the live scores and search every position of the unreviewed game again.
function rescoreLiveGame() {
  S.liveGen = (S.liveGen || 0) + 1;
  S.evals = new Array(S.total + 1).fill(null);
  S.bests = new Array(S.total + 1).fill(null);
  S._sacCache = []; S._offers = []; S._forcedCache = []; S._panelCache = null;
  S.liveError = null;
  S.analyzing = false;
  computeDerived();
  renderLive();
  return requestLiveAnalysis();
}

function renderLive() {
  if (!UI.meta) return;                 // UI not built yet (very first load)
  UI.meta.replaceChildren(...metaChips());
  // The search for the position just played finishes after the move is on the board, so repaint the
  // square annotations too: that is what makes the board badge and the best-move arrow appear the
  // moment the engine answers, instead of waiting for the next board repaint.
  refreshBoardAnnotations();
  renderEvalBar(); renderPlayers(); renderControls(); renderReview();
  renderStats(); renderGraph(); renderMoves(); renderEngineCurrent();
}

// Append a played move to the game's mainline. The move is replayed into a board built from the
// whole game rather than the one FEN the input handler started from, so the ending is judged with
// the true history: threefold repetition and the fifty-move rule need it, exactly as they do for a
// fetched game.
function livePlayMove(mv, animate, from, to) {
  const board = new Chess(S.positions[0].fen);
  for (const p of S.positions.slice(1)) board.move({ from: p.from, to: p.to, promotion: p.promotion || undefined });
  const played = board.move({ from, to, promotion: mv.promotion || undefined }) || mv;
  S.positions.push({
    fen: board.fen(), san: played.san, from: played.from, to: played.to, color: played.color,
    promotion: played.promotion || "", captured: played.captured || "", draw: liveDrawKind(board),
  });
  S.total = S.positions.length - 1;
  S.idx = S.total;
  S.evals.push(null);
  S.bests.push(null);
  S.liveGen = (S.liveGen || 0) + 1;
  S.pgn = livePgnText(liveCfg(), S.positions, "*");
  S.headers = parseHeaders(S.pgn);
  S.selectedSq = null;
  playSanSound(mv.san);
  paintBoard();
  if (animate && S.settings.moveAnim) animateMove(from, to);
  renderLive();
  rememberReviewJob();                  // a tab reload resumes this game from the session copy
  // The board decides the end of the game, not the engine: mate and every drawn ending are facts.
  if (board.isCheckmate()) finishLive(board.turn() === "w" ? "0-1" : "1-0", "checkmate");
  else if (board.isDraw()) finishLive("1/2-1/2", "draw");
  else requestLiveAnalysis();
}

function resignLive(side) {
  if (!isLiveBoard() || S.total === 0) return;
  finishLive(side === "w" ? "0-1" : "1-0", "resign");
}

// Take back the move just played. A misclicked piece would otherwise be a permanent mainline move:
// playing from the tip is the only way to grow the game, and a move from an earlier ply opens a
// variation instead of replacing it. Only the last move can be undone, and only while the game is
// still in progress - once it has ended the stamped result stays put.
function canUndoLiveMove() {
  return isLiveBoard() && !S.analysisMode && S.total > 0 && S.idx === S.total;
}
function undoLiveMove() {
  if (!canUndoLiveMove()) return;
  movePreview.cancel();
  S.positions.pop();
  S.evals.pop();
  S.bests.pop();
  S.total = S.positions.length - 1;
  S.idx = S.total;
  S.liveGen = (S.liveGen || 0) + 1;   // invalidate a tail search that included the removed ply
  S.liveError = null;
  // Variations branch from a position index; drop any that pointed past the new end.
  if (S.savedVars?.length) S.savedVars = S.savedVars.filter((v) => v.branchIdx <= S.total);
  S.pgn = livePgnText(liveCfg(), S.positions, "*");
  S.headers = parseHeaders(S.pgn);
  S.selectedSq = null;
  computeDerived();
  paintBoard();
  renderLive();
  rememberReviewJob();                // a reload resumes the shortened game, not the misclick
  requestLiveAnalysis();              // the predecessor's search may still be missing (rapid moves)
}

// End the live game: stamp the Result into the PGN and stop the move-by-move search, but do NOT
// start the full review. The game stays on this board with the live analysis it already has, and the
// player picks what happens next from the button under the graph (see liveFinishPending below).
function finishLive(result, reason) {
  if (!isLiveBoard()) return;
  S.liveToken++;
  try { S.liveEngine?.terminate(); } catch {}
  S.liveEngine = null; S.liveEnginePromise = null;
  const cfg = { ...liveCfg(), result };
  S.live = cfg;
  S.pgn = livePgnText(cfg, S.positions, result);
  S.headers = parseHeaders(S.pgn);
  if (S.players) { S.players.w.result = result; S.players.b.result = result; }
  S.meta = { ...(S.meta || {}), live: true, liveOver: true, liveCfg: cfg, result, liveEnd: reason || "" };
  S.idx = S.total;
  // The final position is read off the board (a mate or a drawn ending needs no engine), so the game
  // the player is left sitting on is scored through its last move.
  const last = S.positions[S.total];
  if (last && (!S.evals[S.total] || !S.bests[S.total])) {
    const terminal = terminalScore(last.fen, S.total);
    if (terminal) {
      S.bests[S.total] = { score: terminal, bestmove: null, pv: "", lines: [] };
      S.evals[S.total] = terminal;
    }
  }
  computeDerived();
  // A reload lands on the same finished-but-unreviewed board, not straight into a batch job.
  rememberReviewJob();
  renderLive();
}
// A finished live game that has not been sent through the full review yet. Only this state shows
// the end-of-game button, so the player is never redirected into an analysis they did not ask for.
function liveFinishPending() {
  return S.meta?.live === true && S.meta?.liveOver === true && S.meta?.liveReviewed !== true && !S.analyzing;
}
// The player's choice: run the ordinary review on the finished game - rebuild it from the stamped
// PGN, analyse every position and save it to the library - exactly as a fetched game would be.
function reviewFinishedLiveGame() {
  if (!liveFinishPending()) return;
  S.meta = { ...S.meta, liveReviewed: true };
  renderGraph();                     // the button is replaced by the running analysis
  return applyGame({ pgn: S.pgn, meta: S.meta, source: "live" });
}
// Exit analysis mode. With mainIdx: jump to that mainline position; otherwise stay put.
// (Analysis mode is indicated/closed via the Exit button in the controls bar.)
function exitAnalysis(mainIdx) {
  stopLineWalk();
  if (S.meta?.explore && S.variation) { gotoVar(0); return; }
  if (!S.analysisMode) { if (mainIdx != null) go(mainIdx); return; }
  S.analysisMode = false; S.variation = null; S.selectedSq = null; S.liveToken++;
  if (mainIdx != null) { go(mainIdx); return; }
  paintBoard(); renderEvalBar(); renderPlayers(); renderControls(); renderReview(); renderEngineCurrent();
}

/* ---------------- Move animation ----------------
   Minimalist slide: the piece is already on the destination square (paintBoard has
   drawn the final position) — we offset it back to the start square and let it
   slide into place via a transform transition. animSpeed 1..10 → duration 400..40 ms. */
function animDuration() { return 440 - S.settings.animSpeed * 40; }
function animateMove(fromName, toName, ms) {
  const fromSq = sqByName[fromName], toSq = sqByName[toName];
  if (!fromSq || !toSq) return;
  const piece = toSq.querySelector(".piece, .piece-svg, .piece-img");
  if (!piece) return;
  const fr = fromSq.getBoundingClientRect(), tr = toSq.getBoundingClientRect();
  const dx = fr.left - tr.left, dy = fr.top - tr.top;
  if (!dx && !dy) return;
  const dur = ms || animDuration();
  toSq.classList.add("anim-top");
  piece.style.transition = "none";
  piece.style.transform = `translate(${dx}px, ${dy}px)`;
  void piece.offsetWidth;                       // force reflow before enabling the transition
  requestAnimationFrame(() => {
    piece.style.transition = `transform ${dur}ms cubic-bezier(.22,.61,.36,1)`;
    piece.style.transform = "translate(0, 0)";
  });
  const cleanup = () => {
    piece.style.transition = ""; piece.style.transform = "";
    toSq.classList.remove("anim-top");
    piece.removeEventListener("transitionend", cleanup);
  };
  piece.addEventListener("transitionend", cleanup);
  setTimeout(cleanup, dur + 80);                // fallback if transitionend doesn't fire
}

/* ---------------- Eval bar ---------------- */
// Eval text for the bar: just the magnitude — no leading +/- sign (which crops out of the narrow
// bar on multi-digit evals). Mate stays as "#N".
function evalBarText(e) {
  return evalText(e).replace("#-", "#").replace(/^[+-]/, "");
}
function renderEvalBar() {
  // The eval bar is now its own movable/resizable module — render into its mount and hide the whole
  // module when the bar isn't part of the chosen eval view.
  const mod = UI.canvas && UI.canvas.querySelector('.mod[data-mod="evalbar"]');
  const show = S.settings.evalView === "both" || S.settings.evalView === "bar";
  if (mod) mod.style.display = show ? "" : "none";
  if (UI.canvas) UI.canvas.classList.toggle("no-evalbar", !show);   // the automatic layout drops its column
  if (!show || !UI.evalbar) return;
  let bar = UI.evalbar.querySelector(".evalbar");
  const e = activeEval();
  // Reuse the existing element, so the CSS transition on .white-fill animates
  // smoothly between moves (instead of jumping). Create it (once) at a neutral 50%.
  if (!bar) {
    bar = el("div", { class: "evalbar" },
      el("div", { class: "white-fill", style: { height: "50%" } }),
      el("div", { class: "score top" }),
      el("div", { class: "score bot" }),
    );
    UI.evalbar.append(bar);
  }
  // Reapply the look variant on every render (so switching it in settings updates live).
  // The bar always follows the board orientation: when the player is viewing from Black's side
  // (S.flipped), the whole bar is turned upside-down so Black's share sits at the bottom — just
  // like the player's own pieces. (CSS rotates the bar 180° and counter-rotates the score labels.)
  bar.className = "evalbar eb-" + (S.settings.barStyle || "classic") + (S.flipped ? " flipped" : "");
  // While this position's eval is still being computed (analysis mode: the live engine hasn't
  // returned yet → e is null), DON'T snap the bar to 50% and back. Keep the previous fill until
  // the real eval arrives, so making a move doesn't make the bar flicker through the middle.
  if (e == null) { bar.title = "Eval …"; return; }
  const cp = scoreToCp(e);
  // On forced mate the bar should be completely full (100% / 0%) — no opposite sliver.
  // Otherwise the swing is limited to 4–96%, so a big advantage doesn't look like mate.
  const clamp = Math.max(-600, Math.min(600, cp));
  const whiteShare = e.mate != null ? (e.mate > 0 ? 100 : 0) : 50 + (clamp / 600) * 46;
  bar.title = "Eval " + evalText(e);
  const text = evalBarText(e);
  // The score font scales with the bar's own width (container query) and the reading's length, so a
  // long score (e.g. "+12.3" or "M12") never overflows the rail (upstream's --score-chars).
  bar.style.setProperty("--score-chars", String(text.length));
  bar.querySelector(".white-fill").style.height = whiteShare + "%";
  bar.querySelector(".score.top").textContent = cp < 0 ? text : "";
  bar.querySelector(".score.bot").textContent = cp >= 0 ? text : "";
}

/* ---------------- Player strips ---------------- */
// Starting time on the clock, derived from the PGN's TimeControl header (e.g. "600+5" → "10:00").
// Returns "" for no/unlimited/correspondence ("-", "1/86400") time controls or unparseable values.
function initialClock() {
  const tc = (S.headers?.TimeControl || "").toString();
  if (!tc || tc === "-" || tc.includes("/")) return "";
  const base = parseInt(tc.split("+")[0], 10);
  if (!Number.isFinite(base) || base <= 0) return "";
  return `${Math.floor(base / 60)}:${String(base % 60).padStart(2, "0")}`;
}
function clockFor(side) {
  let last = "";
  for (let p = 1; p <= S.idx; p++) if (S.positions[p].color === side && S.clocks[p]) last = S.clocks[p];
  // Before this side's first clocked move (incl. the starting position) there's no recorded clock,
  // so fall back to the base time — but only for games that actually carry clock data, so a
  // clockless PGN doesn't get a frozen clock.
  if (!last && S.clocks.some(Boolean)) return initialClock();
  return last;
}
// Captured material at the currently-viewed position, read off the FEN board. For a side it returns
// the opponent pieces that side has captured (as cburnett image codes like "bP"), plus the running
// material difference (white − black, in pawns) that drives the "+N" advantage label.
function capturedInfo() {
  const board = activePos().fen.split(" ")[0];
  const start = { P: 8, N: 2, B: 2, R: 2, Q: 1 };
  const value = { P: 1, N: 3, B: 3, R: 5, Q: 9 };
  const cnt = { w: {}, b: {} };
  for (const ch of board) {
    if (ch >= "a" && ch <= "z") { const t = ch.toUpperCase(); if (start[t]) cnt.b[t] = (cnt.b[t] || 0) + 1; }
    else if (ch >= "A" && ch <= "Z") { if (start[ch]) cnt.w[ch] = (cnt.w[ch] || 0) + 1; }
  }
  // Pieces `side` has captured = the opponent's pieces missing from the starting count.
  const capturedBy = (side) => {
    const opp = side === "w" ? "b" : "w";
    const out = [];
    for (const t of ["P", "N", "B", "R", "Q"]) for (let i = (cnt[opp][t] || 0); i < start[t]; i++) out.push(opp + t);
    return out;
  };
  let diff = 0;
  for (const t in value) diff += ((cnt.w[t] || 0) - (cnt.b[t] || 0)) * value[t];
  return { capturedBy, diff };
}
// `context` is the Player profile's game view: it renders a strip for an arbitrary player at an
// arbitrary position (no captured material, no clock, no live Elo), while the review keeps calling
// this with no context and gets exactly what it got before.
function playerStrip(side, context = null) {
  const p = context?.player || S.players[side] || { name: side === "w" ? "White" : "Black" };
  const toMove = (context?.fen || activePos().fen).split(" ")[1] === side;
  const clock = context ? "" : clockFor(side);
  const { capturedBy, diff } = context ? { capturedBy: () => [], diff: 0 } : capturedInfo();
  const caps = capturedBy(side);
  // The "+N" sits next to whichever side is ahead; nothing when equal or on the trailing side.
  const ahead = side === "w" ? diff > 0 : diff < 0;
  const advText = ahead && diff !== 0 ? "+" + Math.abs(diff) : "";
  // Captured pieces sit on a rounded backing tray that gives the dark icons a legible backdrop
  // (black pieces vanished against the dark board). The tray's tone CONTRASTS its pieces — a light
  // tray under captured black pieces, a dark tray under captured white ones — and it hugs the row,
  // growing as more pieces come off the board. The captured row is ALWAYS rendered (even empty) so
  // the name above it keeps its place whether or not anything has been captured yet.
  const capTone = side === "w" ? "light" : "dark"; // white captures black pieces → light tray
  const captured = el("div", { class: "captured" },
    el("div", { class: "cap-tray cap-tray-" + capTone + (caps.length ? "" : " is-empty") },
      ...caps.map((code) => el("img", { class: "cap-pc", src: _url(`pieces-img/cburnett/${code}.svg`), alt: "" }))),
    advText ? el("span", { class: "adv" }, advText) : null);
  // Avatar: the player's country flag when we scraped one off chess.com, otherwise the original
  // username-initial chip. (Lichess and pasted-PGN games carry no country, so they keep the chip.)
  // Hovering the flag shows the country name in the same styled tooltip the accuracy panel uses.
  const avatar = p.country
    ? el("img", { class: "avatar avatar-flag", src: _url(`flags/${p.country}.svg`), alt: p.countryName || "", draggable: "false",
        onmouseenter: p.countryName ? (e) => showLabelTip(e.currentTarget, p.countryName) : null,
        onmouseleave: p.countryName ? hideQTip : null })
    : el("span", { class: "avatar", style: { background: side === "w" ? "#3f7d3a" : "#5a5a5a" } }, (p.name[0] || "?").toUpperCase());
  // Live board: show the running Elo estimate next to each name and a Resign button per side, so
  // either player can end the game from their own strip at the top or bottom of the board.
  const live = !context && isLiveBoard();
  const est = live ? ratingEstimate(side) : null;
  const kids = [
    avatar,
    el("div", { class: "who" },
      el("span", { class: "name" }, p.name,
        p.rating ? el("span", { class: "elo" }, ` (${p.rating})`) : null,
        live ? el("span", { class: "live-elo", title: "Estimated Elo from the moves played so far" },
          est == null ? "..." : String(est)) : null),
      captured,
    ),
    clock ? el("span", { class: "clock tnum" }, clock) : null,
  ];
  if (live) {
    kids.push(el("button", {
      class: "live-resign", type: "button",
      title: `Resign as ${p.name}`,
      disabled: S.total === 0,
      onclick: () => resignLive(side),
    }, "Resign"));
  }
  return el("div", { class: "player-strip" + (toMove ? " active" : "") }, ...kids);
}
// Everything the two strips display. Rebuilding them is pure DOM work that does not depend on the
// engine, and it happens on every analysis flush - so identical strips are left alone (the same idea
// as upstream's "retain player names/flags and unchanged captured-piece images", 852839b4).
function playersSignature() {
  const w = S.players?.w || {}, b = S.players?.b || {};
  const { capturedBy, diff } = capturedInfo();
  const side = (p) => [p.name, p.rating, p.country, p.countryName, p.result];
  // The captured tray is listed per piece, not just counted: two even trades leave the material diff
  // unchanged but must still show up in both trays.
  return JSON.stringify([S.flipped, activePos().fen.split(" ")[1], side(w), side(b),
    capturedBy("w"), capturedBy("b"), diff,
    clockFor("w"), clockFor("b"), isLiveBoard(), S.total === 0,
    ratingEstimate("w"), ratingEstimate("b")]);
}
function renderPlayers() {
  const isExplore = S.meta?.explore === true;
  if (isExplore) {
    UI.playerTop.replaceChildren();
    UI.playerBot.replaceChildren();
    S._playersSig = null;
    return;
  }
  const sig = playersSignature();
  if (S._playersSig === sig && UI.playerTop.firstChild && UI.playerBot.firstChild) { alignPlayers(); return; }
  S._playersSig = sig;
  UI.playerTop.replaceChildren(playerStrip(S.flipped ? "w" : "b"));
  UI.playerBot.replaceChildren(playerStrip(S.flipped ? "b" : "w"));
  alignPlayers();
}
// Align the player strip with the board's actual left edge (the board can be
// centered in its module, so we measure instead of guessing a fixed offset).
function alignPlayers() {
  const board = UI.boardWrap && UI.boardWrap.querySelector(".board");
  const top = UI.playerTop && UI.playerTop.querySelector(".player-strip");
  if (!board || !top) return;
  const off = Math.max(4, Math.round(board.getBoundingClientRect().left - UI.boardWrap.getBoundingClientRect().left));
  top.style.paddingLeft = off + "px";
  const bot = UI.playerBot.querySelector(".player-strip");
  if (bot) bot.style.paddingLeft = off + "px";
}

/* ---------------- Controls ---------------- */
function renderControls() {
  // While the blank workspace shows games, the archive's month navigation owns the controls bar.
  if (S.blank && UI.archive?.syncControls()) return;
  const playing = !!S.autoTimer;
  if (S.practice) {
    const p = S.practice;
    const cur = Math.min(p.i + 1, p.spots.length);
    const status = p.rolling ? "Rolling to your misstep…"
      : p.demoing ? "Replaying your move…"
      : p.busy ? "Checking…"
      : p.solving ? "Find a stronger move" : "✓ Correct!";
    UI.controls.replaceChildren(
      el("span", { class: "pos practice-pos" }, `Practice ${cur}/${p.spots.length}`),
      el("span", { class: "practice-status" }, status),
      el("button", { class: "exit-analysis", title: "Exit practice (Esc)", onclick: exitPractice }, el("span", { class: "ea-x" }, "✕"), "Exit"),
    );
    return;
  }
  if (S.analysisMode && S.variation) {
    const v = S.variation;
    const atEnd = v.idx >= v.positions.length - 1;
    // Same layout as the normal controls — the central green Play slot becomes a red Exit button.
    const atStart = v.idx <= 0;
    // On the standalone Explore board the line is the board's own content, not a side line off a
    // reviewed game, so its accessible labels avoid the "Variation" wording. (See dd1e669.)
    const lineName = S.meta?.explore ? "Line" : "Variation";
    UI.controls.replaceChildren(
      el("button", { "aria-label": lineName + " start", disabled: atStart, onclick: () => gotoVar(0) }, icon("first")),
      el("button", { "aria-label": "Previous move", onclick: navPrev }, icon("prev")),
      S.meta?.explore
        ? el("span", { class: "pos" }, "Explore")
        : el("button", { class: "exit-analysis", title: "Exit analysis (Esc)", onclick: () => exitAnalysis(v.branchIdx) }, el("span", { class: "ea-x" }, "✕"), "Exit"),
      el("button", { "aria-label": "Next move", disabled: atEnd, onclick: navNext }, icon("next")),
      el("button", { "aria-label": lineName + " end", disabled: atEnd, onclick: () => gotoVar(v.positions.length - 1) }, icon("last")),
    );
    return;
  }
  // The forward buttons are blocked at the furthest evaluation we have (only during analysis).
  const maxPly = mainlineNavigationLimit();
  const atEnd = S.idx >= maxPly;
  const kids = [
    el("button", { "aria-label": "Start", onclick: () => go(0) }, icon("first")),
    el("button", { "aria-label": "Previous", onclick: navPrev }, icon("prev")),
    el("button", { class: "play", "aria-label": playing ? "Pause" : "Play", onclick: toggleAuto }, icon(playing ? "pause" : "play")),
    el("button", { "aria-label": "Next", disabled: atEnd, onclick: navNext }, icon("next")),
    el("button", { "aria-label": "End", disabled: atEnd, onclick: () => go(maxPly) }, icon("last")),
  ];
  // A live game grows at the tip, so a misclicked piece would become a permanent mainline move. The
  // undo button is kept apart from "Previous" (which only steps back for a look) and is offered only
  // while the game is running and the board sits on its last move.
  if (isLiveBoard()) {
    kids.push(el("button", {
      class: "live-undo", type: "button",
      "aria-label": "Undo last move",
      title: "Undo last move (" + (S.settings.shortcutUndo || "Ctrl+Z") + ")",
      disabled: !canUndoLiveMove(),
      onclick: undoLiveMove,
    }, icon("undo")));
  }
  // Export the finished review as an annotated PGN (evals + centipawn loss + move categories).
  if (!S.analyzing && !S.practice && !S.analysisMode && S.total > 0 && !S.meta?.explore) {
    kids.push(el("button", {
      class: "live-export", type: "button",
      "aria-label": "Export annotated PGN",
      title: "Download this review as a PGN with engine evals and move categories",
      onclick: exportAnnotatedPgn,
    }, icon("export"), "Export PGN"));
  }
  UI.controls.replaceChildren(...kids);
}

/* ---------------- Insight panel (move commentary + practice coaching) ----------------
   Replaces the old accuracy/verdict mini. As you step through the game it narrates the
   move you're on ("Bd4 is a mistake", "Be7 is excellent"), typed out for a live feel. The
   opening name stays at the top, and during practice this panel becomes the coach: it tells
   you what to do and surfaces a Hint button after a few failed tries. */

// Natural phrasing for the move that led to the current position, keyed by classification.
const COMMENT_PHRASE = {
  brilliant: (m) => `${m} is brilliant.`,
  great:     (m) => `${m} is a great move.`,
  best:      (m) => `${m} is the best move.`,
  forced:    (m) => `${m} was the only legal move.`,
  excellent: (m) => `${m} is excellent.`,
  good:      (m) => `${m} is a good move.`,
  book:      (m) => `${m} follows opening theory.`,
  inacc:     (m) => `${m} is an inaccuracy.`,
  mistake:   (m) => `${m} is a mistake.`,
  miss:      (m) => `${m} is a miss.`,
  blunder:   (m) => `${m} is a blunder.`,
};
// SAN of the engine's best move in the position BEFORE ply `idx` (the alternative to what was played).
function bestSanBefore(idx) {
  const b = S.bests[idx - 1];
  if (!b || !b.bestmove) return null;
  try {
    const c = new Chess(S.positions[idx - 1].fen);
    const mv = c.move({ from: b.bestmove.slice(0, 2), to: b.bestmove.slice(2, 4), promotion: b.bestmove.slice(4, 5) || undefined });
    return mv ? mv.san : null;
  } catch { return null; }
}
let _typeT = null;
let _lastCommentKey = -1;   // which ply the move-comment last typed out (so it isn't re-typed in place)
// Insight-panel display signature: a string identifying exactly what's shown (ply/state + coach).
// While it's unchanged we keep the same text (no re-pick, no re-type); when it changes we pick a
// fresh coach line and type it out — which is what makes switching coach mid-game seamless.
let _ipSig = null, _ipText = "";
let _coachPickHist = {};    // event key → last variant shown, so we don't repeat back-to-back
// Type `text` into `node` character by character (cancelling any previous run). ~16ms/char.
function typeWrite(node, text) {
  clearTimeout(_typeT);
  node.textContent = "";
  coachTalk(true);                      // the coach "speaks" while the line types out
  let i = 0;
  const step = () => {
    i = Math.min(text.length, i + 2);   // two chars per tick + a short delay = snappier reveal
    node.textContent = text.slice(0, i);
    if (i < text.length) _typeT = setTimeout(step, 7);
    else coachTalk(false);             // mouth stops when the line is fully revealed
  };
  step();
}
function openingStrip() {
  const o = (S.analysisMode && S.variation ? variationOpening() : S.opening);
  const line = o ? `${o.eco}${o.eco && o.name ? " · " : ""}${o.name}` : "Opening unknown";
  const strip = el("div", { class: "ip-opening", title: line },
    el("span", { class: "ip-op-ic", html: ICONS.book || "" }),
    el("span", { class: "ip-op-txt" }, line));
  // The inline engine-explanations switch (upstream's .ip-explanations-toggle, ported
  // 2026-12-22): at the end of this flex row so the coach-clear padding keeps working.
  // Hidden during practice, where explanations are hidden anyway. The install tour's
  // final step demonstrates this exact switch.
  if (!S.practice) {
    strip.append(el("button", { type: "button", class: "ip-explanations-toggle", role: "switch",
      "aria-checked": String(!!S.settings.engineExplanations),
      "aria-label": "Engine explanations", title: "Engine explanations",
      onclick: async () => {
        await setSetting("engineExplanations", !S.settings.engineExplanations);
        document.querySelector(".ip-opening .ip-explanations-toggle")?.focus();
      } },
      el("span", { class: "ip-toggle-track", "aria-hidden": "true" },
        el("span", { class: "ip-toggle-thumb" }, el("span", { class: "ip-toggle-tick" })))));
  }
  return strip;
}
/* ---------------- Coach personalities ----------------
   Each coach is a phrase bank (data/coaches/<id>.json) keyed to game events. We resolve the most
   salient event for a position, pick a random variant in the chosen coach's voice, and fill in the
   {tokens}. Anything the bank can't supply falls back to the legacy generic line, so a missing or
   malformed file never breaks the panel. */
const COACH_LIST = [
  ["mentor", "Ralph"], ["wise_grandma", "Wise Grandma"],
  ["life_coach", "Julie"], ["charmer", "Charmer"], ["hype_beast", "Hype Beast"],
  ["streamer", "Streamer"], ["sportscaster", "Sportscaster"], ["old_soviet", "Old Soviet"],
  ["drill_sergeant", "Drill Sergeant"], ["hustler", "Hustler"], ["kid_prodigy", "Kid Prodigy"],
  ["professor", "Professor"], ["analyst", "Analyst"], ["noob", "Noob"],
  ["drunk_uncle", "Drunk Uncle"], ["conspiracy_theorist", "Conspiracy Theorist"],
  ["noir_detective", "Noir Detective"], ["nature_documentarian", "Nature Documentarian"],
];
const _coachCache = {};   // id → parsed bank (loaded once)
async function loadCoach(id) {
  if (!id) return null;
  if (_coachCache[id]) return _coachCache[id];
  try {
    const res = await fetch(browserAPI.runtime.getURL("data/coaches/" + id + ".json"));
    if (!res.ok) throw new Error("HTTP " + res.status);
    const bank = await res.json();
    _coachCache[id] = bank;
    return bank;
  } catch (e) { console.warn("[coach] couldn't load", id, e); return null; }
}
// Switch coach: load the bank, then re-render the panel so the CURRENT position is narrated in the
// new voice — a seamless mid-game hand-off (no jump, no reset of where you are in the game).
async function setCoach(id) {
  S.settings.coach = id;
  await browserAPI.storage.local.set({ settings: settingsForStorage() });
  // The avatar always reflects the chosen coach; the reply bank is only loaded when special replies are on.
  S.coach = S.settings.coachPlain ? null : await loadCoach(id);
  _ipSig = null;                                   // force a fresh pick + re-type in the new voice
  if (S.practice) S.practice.coachTyped = false;
  renderCoachAvatar();                             // swap in the new personality's animated portrait
  renderReview();
  if (UI.settings && !UI.settings.hidden) renderSettings();
}
// Toggle the coach's special replies without changing who's on screen. The avatar (and its board
// reactions) stay; only the narration switches between the coach's own voice and neutral plain lines.
async function setCoachPlain(plain) {
  S.settings.coachPlain = plain;
  await browserAPI.storage.local.set({ settings: settingsForStorage() });
  S.coach = plain ? null : await loadCoach(S.settings.coach);
  _ipSig = null;                                   // re-pick + re-type in the new voice
  if (S.practice) S.practice.coachTyped = false;
  renderReview();
  if (UI.settings && !UI.settings.hidden) renderSettings();
}

/* ---------------- Animated coach avatar ----------------
   The lifelike portraits live as self-contained rig HTML files (one per personality) that expose a
   uniform postMessage API. They use inline scripts, so they're declared as sandboxed pages in the
   manifest and embedded via <iframe> here; we drive them purely with postMessage (emotion/look/
   talk/gestures/prop). Personalities without a built rig (or "Off") simply hide the module. */
const COACH_RIG_DIR = "data/coaches-anim/rigs/";
const COACH_RIGS = {
  mentor: "animated_mentor_rig.html",
  wise_grandma: "animated_grandma_rig.html",
  life_coach: "animated_lifecoach_rig.html",
  old_soviet: "old_soviet_rework_rig.html",
  hustler: "animated_hustler_rig.html",
  kid_prodigy: "animated_kid_rig.html",
  professor: "animated_professor_rig.html",
  drunk_uncle: "animated_drunk_uncle_rig.html",
  conspiracy_theorist: "animated_conspiracy_rig.html",
  nature_documentarian: "animated_naturalist_rig.html",
};
// Move quality → facial expression the coach wears when you land on that move.
const COACH_QUALITY_EMOTION = {
  brilliant: "surprised", great: "happy", best: "happy", excellent: "happy",
  good: "happy", book: "neutral", inacc: "skeptical", mistake: "sad",
  miss: "sad", blunder: "angry",
  // A forced move was not a decision, so the coach stays neutral (this is also the fallback).
  forced: "neutral",
};
let _coachFrame = null;        // the live <iframe>, or null when hidden
// The one-time install tour's controller (upstream's lib/learning-announcement.js), or null.
let learningAnnouncement = null;
let _coachReady = false;       // iframe loaded → safe to postMessage
let _coachId = null;           // which rig is currently mounted
let _coachIdleT = null, _coachGlanceT = null, _coachIdleStarted = false;
let _coachGlanceUntil = 0;     // suppress idle look-around until this timestamp (board glance in progress)
let _coachTalking = false;
let _coachPointerActive = false, _coachPointerRAF = null, _coachPointerPoint = null, _coachPointerBound = false;

function coachSend(cmd) {
  if (_coachFrame && _coachReady && _coachFrame.contentWindow) {
    try { _coachFrame.contentWindow.postMessage(cmd, "*"); } catch {}
  }
}
// Stop every pending animation when the portrait is removed or replaced (upstream's reset).
function resetCoachAnimation() {
  clearCoachPointer();
  for (const timer of [_coachIdleT, _coachGlanceT, _coachSpecialT, _coachCupT]) clearTimeout(timer);
  _coachIdleT = _coachGlanceT = _coachSpecialT = _coachCupT = null;
  _coachIdleStarted = false; _coachGlanceUntil = 0; _coachCupUp = false;
  _coachTalking = false;
}
// The portrait lets clicks pass through, so observe the pointer in the parent document.
// Coalesce movement into one message per paint, using the current scaled frame bounds.
function clearCoachPointer() {
  if (_coachPointerRAF !== null) cancelAnimationFrame(_coachPointerRAF);
  _coachPointerRAF = null; _coachPointerPoint = null;
  if (_coachPointerActive) coachSend({ coachCmd: "pointer", value: null });
  _coachPointerActive = false;
}
function coachHitTest(x, y) {
  if (!_coachReady || !_coachFrame || S.reorganize) return false;
  const rect = _coachFrame.getBoundingClientRect();
  if (!rect.width || !rect.height || x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) return false;
  try {
    // Probe the stacking order without letting the otherwise transparent iframe capture input.
    const previous = _coachFrame.style.pointerEvents;
    try {
      _coachFrame.style.pointerEvents = "auto";
      if (document.elementFromPoint(x, y) !== _coachFrame) return false;
    } finally { _coachFrame.style.pointerEvents = previous; }
    // Use the rig's painted SVG shapes; its empty background must still pass clicks through.
    const target = _coachFrame.contentDocument?.elementFromPoint(
      (x - rect.left) * _coachFrame.clientWidth / rect.width,
      (y - rect.top) * _coachFrame.clientHeight / rect.height);
    return !!target?.closest("#figure");
  } catch { return false; }
}
// Pressing the painted figure reacts (a small shake) instead of swallowing the click; moving the
// pointer near the portrait follows it with the head/eyes (one message per paint, ~100px reach).
function bindCoachPointer() {
  if (_coachPointerBound) return;
  _coachPointerBound = true;
  let pressedPointer = null, suppressClick = false;
  const consume = (ev) => { ev.preventDefault(); ev.stopImmediatePropagation(); };
  document.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || ev.isPrimary === false) return;
    pressedPointer = null; suppressClick = false;
    if (!coachHitTest(ev.clientX, ev.clientY)) return;
    pressedPointer = ev.pointerId; suppressClick = true;
    consume(ev);
    coachSend({ coachCmd: "shake" });
  }, true);
  document.addEventListener("pointerup", (ev) => {
    if (pressedPointer === null || ev.pointerId !== pressedPointer) return;
    pressedPointer = null; consume(ev);
  }, true);
  document.addEventListener("click", (ev) => {
    if (!suppressClick) return;
    suppressClick = false; consume(ev);
  }, true);
  const cancelPress = () => { pressedPointer = null; suppressClick = false; };
  document.addEventListener("pointercancel", cancelPress);
  window.addEventListener("blur", cancelPress);
  document.addEventListener("pointermove", (ev) => {
    if (ev.pointerType === "touch" || !_coachReady || document.hidden) return;
    _coachPointerPoint = { x: ev.clientX, y: ev.clientY };
    if (_coachPointerRAF !== null) return;
    _coachPointerRAF = requestAnimationFrame(() => {
      _coachPointerRAF = null;
      if (!_coachFrame || !_coachReady || !_coachPointerPoint) return;
      const rect = _coachFrame.getBoundingClientRect(), p = _coachPointerPoint;
      const dx = Math.max(rect.left - p.x, 0, p.x - rect.right);
      const dy = Math.max(rect.top - p.y, 0, p.y - rect.bottom);
      if (!rect.width || !rect.height || Math.hypot(dx, dy) > 100) { clearCoachPointer(); return; }
      _coachPointerActive = true;
      coachSend({ coachCmd: "pointer", value: { x: (p.x - rect.left) / rect.width, y: (p.y - rect.top) / rect.height } });
    });
  }, { passive: true });
  document.addEventListener("pointerleave", clearCoachPointer);
  document.addEventListener("pointercancel", clearCoachPointer);
  document.addEventListener("scroll", clearCoachPointer, { capture: true, passive: true });
  document.addEventListener("visibilitychange", clearCoachPointer);
  window.addEventListener("blur", clearCoachPointer);
  window.addEventListener("resize", clearCoachPointer);
}
// (Re)mount the iframe for the active personality. Reuses the frame if the coach hasn't changed.
function renderCoachAvatar() {
  if (!UI || !UI.coach) return;
  const id = S.settings.coach || "";
  const rig = COACH_RIGS[id] || null;
  const mod = UI.coach.closest(".mod");
  UI.canvas.classList.toggle("has-coach", !!rig);   // the insight text leaves room for the portrait
  if (!rig) {                                   // "Off" or no rig built yet → hide the module entirely
    resetCoachAnimation();
    _coachFrame = null; _coachReady = false; _coachId = null;
    UI.coach.replaceChildren();
    if (mod) mod.hidden = true;
    return;
  }
  if (mod) mod.hidden = sectionHidesReview();
  bindCoachPointer();                           // the portrait reacts to presses and follows the pointer
  if (id === _coachId && _coachFrame) return;   // same coach already mounted → keep it (no fl/reset)
  resetCoachAnimation();
  _coachId = id; _coachReady = false;
  const frame = el("iframe", {
    class: "coach-frame", title: "Coach", scrolling: "no",
    src: browserAPI.runtime.getURL(COACH_RIG_DIR + rig),
  });
  frame.addEventListener("load", () => {
    if (_coachFrame !== frame) return;   // a removed portrait may finish loading after a switch
    _coachReady = true;
    frame.classList.add("ready");   // fade the portrait in now that its document has loaded

    _coachCupUp = false; clearTimeout(_coachCupT);   // fresh rig → its cup is down; keep our flag in sync
    coachSend({ coachCmd: "look", value: "center" });
    coachSend({ coachCmd: "talk", value: _coachTalking });
    coachReactPly(S.idx);          // react to wherever we currently are in the game
    startCoachIdle();
  });
  _coachFrame = frame;
  UI.coach.replaceChildren(frame);
}
// Talk on/off — called by the typewriter so the mouth moves while a line is being "spoken".
function coachTalk(on) {
  on = !!on;
  if (on === _coachTalking) return;
  _coachTalking = on;
  coachSend({ coachCmd: "talk", value: on });
}
// Each rig's signature ability. One-shots play once (sip/photo/thread/pawn-toss); toggle props are
// lifted then lowered again so the gesture reads as a discrete action; ambient-special coaches
// (grandma's crochet, hustler's finger-tap) are already animating, so they get a nod instead.
const COACH_SPECIAL = {
  mentor: { cmd: "tossPawn" },
  drunk_uncle: { cmd: "sip" },
  conspiracy_theorist: { cmd: "findThread" },
  nature_documentarian: { cmd: "takePhoto" },
  professor: { toggle: true },     // raise book, then lower
  kid_prodigy: { toggle: true },   // hoist trophy, then lower
  life_coach: { journal: true },   // open journal, then close
};
let _coachSpecialT = null;
let _coachCupT = null, _coachCupUp = false;
// old_soviet's sip: raise the cup, hold 2–4s, then lower — on its OWN timer, so moving to the
// next move can't cut it short, and a re-trigger while it's already up is ignored. Never touches his
// emotion (raise only moves the cup), and it's thinned a little so it's not on every eligible move.
function coachSipCup() {
  if (_coachCupUp || Math.random() > 0.21) return;   // only ~21% of eligible triggers raise the cup
  _coachCupUp = true;
  coachSend({ coachCmd: "raise", value: true });
  clearTimeout(_coachCupT);
  _coachCupT = setTimeout(() => { coachSend({ coachCmd: "raise", value: false }); _coachCupUp = false; }, 2000 + Math.random() * 2000);
}
function coachSpecial() {
  if (_coachId === "old_soviet") { coachSipCup(); return; }
  const sp = COACH_SPECIAL[_coachId];
  if (!sp) { coachSend({ coachCmd: "nod" }); return; }   // ambient-special coaches → small nod
  clearTimeout(_coachSpecialT);
  if (sp.journal) {
    coachSend({ coachCmd: "openJournal", value: true });
    _coachSpecialT = setTimeout(() => coachSend({ coachCmd: "openJournal", value: false }), 2600);
  } else if (sp.toggle) {
    coachSend({ coachCmd: "raise" });
    _coachSpecialT = setTimeout(() => coachSend({ coachCmd: "raise" }), 2400);
  } else {
    coachSend({ coachCmd: sp.cmd });
  }
}
// React to landing on a ply: wear the move's expression, glance down-left at the board, and use the
// coach's gestures + signature ability so all of the rig's abilities get exercised over a game.
function coachReactPly(idx) {
  if (!_coachReady) return;
  const cls = idx > 0 ? S.classif[idx] : null;
  const emo = idx === 0 ? "neutral" : (COACH_QUALITY_EMOTION[cls] || "neutral");
  coachSend({ coachCmd: "emotion", value: emo });
  // glance down-and-to-the-left at the board, then return to centre
  coachSend({ coachCmd: "look", value: "downleft" });
  _coachGlanceUntil = performance.now() + 1700;
  clearTimeout(_coachGlanceT);
  _coachGlanceT = setTimeout(() => coachSend({ coachCmd: "look", value: "center" }), 1500);
  if (idx > 0) {
    const r = Math.random();
    if (cls === "brilliant" || cls === "great") { coachSend({ coachCmd: "nod" }); coachSpecial(); }
    // Forced keeps the old reaction (it used to read as Best), so only its badge changed.
    else if (cls === "best" || cls === "forced" || cls === "excellent") { coachSend({ coachCmd: "nod" }); if (r < 0.5) coachSpecial(); }
    else if (cls === "good" || cls === "book") { if (r < 0.35) coachSpecial(); }
    else if (cls === "inacc" || cls === "mistake" || cls === "miss") {
      // disapproval — frequently an eye-roll, otherwise a head-shake
      coachSend({ coachCmd: r < 0.55 ? "eyeRoll" : "shake" });
    } else if (cls === "blunder") {
      coachSend({ coachCmd: r < 0.3 ? "eyeRoll" : "shake" });
    }
  }
}
// Lifelike idle: glance around at random intervals (unless a board-glance is mid-flight), with the
// occasional small gesture. One shared loop drives whichever rig is mounted.
function startCoachIdle() {
  if (_coachIdleStarted) return;
  _coachIdleStarted = true;
  const dirs = ["left", "right", "up", "upleft", "upright", "downright", "center", "center"];
  const tick = () => {
    _coachIdleT = setTimeout(() => {
      if (_coachReady && !document.hidden && performance.now() > _coachGlanceUntil && !_coachTalking) {
        coachSend({ coachCmd: "look", value: dirs[Math.floor(Math.random() * dirs.length)] });
        const r = Math.random();
        if (r < 0.10) coachSend({ coachCmd: "nod" });
        else if (r < 0.16) coachSend({ coachCmd: "shrug" });
        else if (r < 0.24) coachSpecial();   // ~8%: show the signature ability during idle too
        else if (r < 0.30) coachSend({ coachCmd: "eyeRoll" });
      }
      tick();
    }, 2600 + Math.random() * 3400);
  };
  tick();
}
// Pick a random variant, avoiding an immediate repeat of the last one shown for this event.
function coachPick(arr, histKey) {
  if (!Array.isArray(arr) || !arr.length) return null;
  if (arr.length === 1) return arr[0];
  let i = Math.floor(Math.random() * arr.length);
  if (arr[i] === _coachPickHist[histKey]) i = (i + 1) % arr.length;
  _coachPickHist[histKey] = arr[i];
  return arr[i];
}
// Substitute {tokens}; leave any token we have no value for untouched (caller avoids those events).
function coachFill(text, tok) {
  return text.split(/(\{\w+\})/g).map(part => {
    const token = /^\{(\w+)\}$/.exec(part);
    if (!token) return categoryText(part);
    const k = token[1];
    return (tok && tok[k] != null && tok[k] !== "") ? tok[k] : part;
  }).join("");
}
// Grab the array for an event: top-level (weak_move_suffix / move_fallback) or nested section.key.
function coachArr(section, key) {
  const b = S.coach; if (!b) return null;
  return key == null ? (Array.isArray(b[section]) ? b[section] : null) : (b[section] ? b[section][key] : null);
}
// Max length of a coach reply — it must fit two lines at 18px in the insight panel. Bank variants
// whose filled text exceeds this are skipped (not deleted); if none fit, coachLine returns null and
// the caller falls back to the short legacy line.
const COACH_MAX_LEN = 115;
function coachLine(section, key, tok) {
  const all = coachArr(section, key);
  if (!Array.isArray(all) || !all.length) return null;
  const fit = all.filter((v) => coachFill(v, tok).length <= COACH_MAX_LEN);
  const v = coachPick(fit.length ? fit : null, section + "." + (key || ""));
  return v ? coachFill(v, tok) : null;
}
// --- cheap, reliable event detectors (SAN / FEN / eval only) ---
function _cpAt(i) { return S.evals[i] ? scoreToCp(S.evals[i]) : null; }
function _zone(cp) { if (cp == null) return null; return cp > 100 ? "w" : cp < -100 ? "b" : "e"; }
function _countMatch(fen, re) { return (fen.split(" ")[0].match(re) || []).length; }
function coachTurningPly() {
  if (S._turnPly !== undefined && S._turnPly !== null) return S._turnPly;
  let ply = -1, big = 0;
  for (let i = 1; i <= S.total; i++) {
    if (!S.evals[i] || !S.evals[i - 1]) continue;
    const sw = Math.abs(_cpAt(i) - _cpAt(i - 1));
    if (sw > big) { big = sw; ply = i; }
  }
  S._turnPly = big >= 150 ? ply : -1;
  return S._turnPly;
}
function coachSummaryKey() {
  const r = myResult();
  if (r === "draw") return "hard_fought_draw";
  if (r === "win") return "clean_win";
  if (r === "loss") {
    let maxUser = -Infinity;
    for (let i = 0; i <= S.total; i++) { if (!S.evals[i]) continue; let cp = _cpAt(i); if (S.meSide === "b") cp = -cp; if (cp > maxUser) maxUser = cp; }
    return maxUser >= 300 ? "slipped_win" : "loss";
  }
  return null;
}
// Decide the single most salient event for the played move at ply idx → { section, key, n? }.
function coachMoveEvent(idx) {
  const san = S.positions[idx].san || "";
  let cls = S.classif[idx]; if (cls === "inacc") cls = "inaccuracy";
  const weak = ["inaccuracy", "mistake", "miss", "blunder"].includes(cls);
  const cpNow = _cpAt(idx), cpPrev = _cpAt(idx - 1);
  const bestLine = S.bests[idx - 1] && S.bests[idx - 1].lines && S.bests[idx - 1].lines[0];
  const bestMate = bestLine && bestLine.score && bestLine.score.mate > 0;

  if (san.includes("#")) return { section: "derived_events", key: "checkmate" };
  if (idx === S.total) { const s = coachSummaryKey(); if (s) return { section: "summary", key: s }; }
  if (weak && bestMate && !(S.evals[idx] && S.evals[idx].mate)) return { section: "derived_events", key: "missed_mate" };
  if (weak) return { section: "move_quality", key: cls };
  if (cls === "brilliant" || cls === "great") return { section: "move_quality", key: cls };
  if (S.positions[idx].promotion || san.includes("=")) return { section: "derived_events", key: "promotion" };
  if (san.startsWith("O-O-O")) return { section: "derived_events", key: "castle_long" };
  if (san.startsWith("O-O")) return { section: "derived_events", key: "castle_short" };
  if (S.evals[idx] && S.evals[idx].mate) return { section: "derived_events", key: "mate_on_board" };
  const a = _zone(cpPrev), b = _zone(cpNow);
  if (a && b && a !== b) return { section: "derived_events", key: b === "w" ? "lead_change_white" : b === "b" ? "lead_change_black" : "lead_change_equal" };
  if (san.includes("+")) return { section: "derived_events", key: "check" };
  if (idx >= 1 && _countMatch(S.positions[idx - 1].fen, /[Qq]/g) > 0 && _countMatch(S.positions[idx].fen, /[Qq]/g) === 0) return { section: "derived_events", key: "queens_off" };
  if (idx >= 1 && _countMatch(S.positions[idx - 1].fen, /[QRBNqrbn]/g) > 6 && _countMatch(S.positions[idx].fen, /[QRBNqrbn]/g) <= 6) return { section: "derived_events", key: "enter_endgame" };
  if (idx >= 2 && S.classif[idx - 1] === "book" && S.classif[idx] !== "book") return { section: "derived_events", key: "leaving_theory" };
  if (cpPrev != null && cpNow != null && Math.abs(cpNow - cpPrev) >= 200) return { section: "derived_events", key: "eval_swing_large" };
  const runOf = (set) => { let n = 0; for (let i = idx; i >= 1; i--) { if (set.has(S.classif[i])) n++; else break; } return n; };
  // Forced counts here exactly as it did when it read as Best, so the streak insight is unchanged.
  if (runOf(new Set(["brilliant", "great", "best", "forced", "excellent"])) === 3) return { section: "derived_events", key: "streak_good", n: 3 };
  if (runOf(new Set(["blunder", "mistake"])) === 3) return { section: "derived_events", key: "streak_bad", n: 3 };
  if (cls && coachArr("move_quality", cls)) return { section: "move_quality", key: cls };
  if (idx === coachTurningPly()) return { section: "derived_events", key: "turning_point" };
  return { section: "move_fallback", key: null };
}
function coachTokens(idx, extra) {
  const o = S.opening || {}, ev = S.evals[idx];
  const cpNow = _cpAt(idx), cpPrev = _cpAt(idx - 1);
  let cls = S.classif[idx]; const q = cls && QUALITY[cls];
  const tok = {
    move: (S.positions[idx] && S.positions[idx].san) || "", best_move: bestSanBefore(idx) || "",
    eval: ev ? evalText(ev) : "", eco: o.eco || "", opening: o.name || "",
    label: q ? categoryName(cls) : "",
    swing: (cpPrev != null && cpNow != null) ? (Math.abs(cpNow - cpPrev) / 100).toFixed(1) : "",
  };
  if (ev && ev.mate) tok.mate_n = String(Math.abs(ev.mate));
  else { const bl = S.bests[idx - 1] && S.bests[idx - 1].lines && S.bests[idx - 1].lines[0]; if (bl && bl.score && bl.score.mate) tok.mate_n = String(Math.abs(bl.score.mate)); }
  return Object.assign(tok, extra || {});
}
// The coach's sentence for the played move at ply idx (null → caller uses the legacy line).
function coachMoveSentence(idx) {
  if (!S.coach) return null;
  const ev = coachMoveEvent(idx);
  const tok = coachTokens(idx, ev.n != null ? { n: String(ev.n) } : null);
  let line = coachLine(ev.section, ev.key, tok);
  if (line == null) {  // graceful fallback inside the bank
    let cls = S.classif[idx]; if (cls === "inacc") cls = "inaccuracy";
    line = (cls && coachLine("move_quality", cls, tok)) || coachLine("move_fallback", null, tok);
  }
  if (line == null) return null;
  // weak-move suffix, same rule as the legacy line (good / inacc / mistake / miss / blunder)
  let cls = S.classif[idx]; if (cls === "inacc") cls = "inaccuracy";
  if (ev.section === "move_quality" && ["good", "inaccuracy", "mistake", "miss", "blunder"].includes(ev.key)) {
    const bs = bestSanBefore(idx);
    if (bs && bs !== (S.positions[idx].san || "")) { const suf = coachLine("weak_move_suffix", null, tok); if (suf && (line + "  " + suf).length <= COACH_MAX_LEN) line += "  " + suf; }
  }
  return line;
}
function analysisProgressText() {
  // The initial position is searched too, but is not a played ply; keep the displayed
  // denominator aligned with the game's move count.
  const done = Math.min(S.total, S.completed == null ? S.progress : S.completed);
  // Detect Pass 2: progress > total means we're in deep re-analysis phase
  if (S.progress > S.total) {
    const refined = S.progress - S.total;
    return `Refining critical mistakes … ${refined}`;
  }
  // Say up front that a WASM build pays for depth 22 with time, so a long review is expected rather
  // than looking stuck. Native reaches the same depth fast and never shows this.
  const build = S.activeEngineBuild || S.settings.enginePath;
  const slow = isSf19Build(build) && build !== NATIVE_BUILD && publicScoringApplies(build);
  return `Analyzing … ${done}/${S.total}` + (slow ? " — Analysis runs at depth 22 on a WASM build and can take 10\u201320 minutes per game." : "");
}
function renderReview() {
  // The blank workspace shows the review archive's search in this panel (upstream's placement);
  // the form is kept mounted across renders so an in-flight search is not interrupted.
  if (S.blank) {
    const form = UI.archive?.form;
    UI.review.replaceChildren(el("div", { class: "panel insight-panel" },
      form || el("div", { class: "ip-body" }, el("div", { class: "ip-text" }, "No game loaded."))));
    return;
  }
  // In-place progress text during analysis (so the loader animation doesn't restart each move).
  if (S.analyzing && revRefs) { revRefs.head.textContent = analysisProgressText(); return; }

  const panel = el("div", { class: "panel insight-panel" }, openingStrip());

  if (S.analyzing) {
    const headEl = el("span", {}, analysisProgressText());
    panel.append(el("div", { class: "ip-body" }, el("div", { class: "ip-analyzing" }, loaderNode("", "var(--accent)"), headEl)));
    revRefs = { head: headEl };
    UI.review.replaceChildren(panel);
    return;
  }
  revRefs = null;

  if (S.analysisError) {
    _ipSig = null;
    panel.append(el("div", { class: "ip-body" },
      el("div", { class: "ip-head" }),
      el("div", { class: "ip-text" }, `Analysis stopped early: ${S.analysisError}`),
      el("button", { class: "engine-bestwalk", onclick: () => startAnalysis() }, "Retry analysis"),
    ));
    UI.review.replaceChildren(panel);
    return;
  }

  if (S.practice) { _ipSig = null; panel.append(renderPracticeCoach()); UI.review.replaceChildren(panel); return; }

  if (S.analysisMode && S.variation) {
    _ipSig = null;
    if (S.liveError) {
      panel.append(el("div", { class: "ip-body" },
        el("div", { class: "ip-text" }, S.liveError),
        el("button", { class: "engine-bestwalk", onclick: () => requestLiveEval() }, "Retry analysis")));
      UI.review.replaceChildren(panel);
      return;
    }
    // Exploring an engine sideline is not part of the played game, so the coach stays quiet here —
    // we show a plain, neutral note instead of a coach line (the eval still updates live below).
    // Mirror a move comment's layout exactly (empty .ip-head for the same top spacing + the note in
    // .ip-text) so the font, colour and vertical position match the mainline commentary.
    const body = el("div", { class: "ip-body" });
    body.append(el("div", { class: "ip-head" }));
    body.append(el("div", { class: "ip-text" }, S.meta?.explore ? "Analysis board. Move any piece to explore." : "Exploring a variation."));
    panel.append(body);
    UI.review.replaceChildren(panel);
    return;
  }

  panel.append(renderMoveComment());
  UI.review.replaceChildren(panel);
}
// Explain only evidence already stored for the move: never start a search or alter review scoring.
function playedMoveExplanation(ply) {
  if (!Number.isInteger(ply) || ply < 1 || !S.positions[ply - 1] || !S.positions[ply]) return null;
  try {
    return explainMove({
      beforeFen: S.positions[ply - 1].fen,
      afterFen: S.positions[ply].fen,
      category: S.classif[ply],
      brilliantOffer: S._offers?.[ply] || null,
      playedScore: S.annotationEvidence?.[ply]?.played || null,
      earlierFens: S.positions.slice(Math.max(0, ply - 13), ply - 1).map(position => position.fen),
      viewerSide: S.playerKnown === true ? S.meSide : null,
      beforeScore: S.evals[ply - 1], afterScore: S.evals[ply],
      beforePv: explanationPv(S.bests[ply - 1]), afterPv: explanationPv(S.bests[ply]),
      // The interface language's engine-explanation phrasebook (lib/i18n/explanations/<id>.js);
      // null for English, and any load failure keeps the built-in English phrases.
      language: i18n.explanations,
    });
  } catch { return null; }
}
// Commentary for the move on the mainline at S.idx.
function renderMoveComment() {
  // Dopamine mode restyles the commentary column (lib/review-effects.css keys off the class
  // and the category dataset). Upstream's full dopamine renderer (engine-line chips, threat
  // panel) belongs to its refactored comment engine and is NOT ported — the fork keeps its
  // own commentary; only the presentation layer comes over.
  const dopamine = S.settings.reviewMode === "dopamine";
  const body = el("div", { class: "ip-body" + (dopamine ? " dopamine-comment" : "") });
  if (dopamine) body.dataset.moveCategory = S.classif[S.idx] || "";
  if (S.idx === 0) {
    // Mirror a move comment's layout: an empty head row keeps the panel the same height, and the
    // note uses .ip-text so it shares the move comment's font/colour/position.
    body.append(el("div", { class: "ip-head" }));
    const sig = "start:" + (S.settings.coach || "");
    const fresh = sig !== _ipSig;
    if (fresh) { _ipText = (S.coach && coachLine("non_move_states", "starting_position", {})) || "Use ← and → to step through the game."; _ipSig = sig; }
    const txt = el("div", { class: "ip-text" });
    body.append(txt);
    if (fresh) { coachReactPly(0); typeWrite(txt, _ipText); } else txt.textContent = _ipText;
    return body;
  }
  const cls = S.classif[S.idx];
  const san = S.positions[S.idx].san || "";
  const cfg = cls && QUALITY[cls];
  // The exact number shown on the eval bar for this position (white-relative), on the right
  // instead of the quality label (the quality is already in the sentence below).
  const ev = S.evals[S.idx];
  const evCp = ev ? scoreToCp(ev) : null;
  const evTxt = ev ? evalText(ev) : "";

  const head = el("div", { class: "ip-head" });
  if (cfg) head.append(el("img", { class: "ip-badge", src: qIcon(cls), alt: "", draggable: "false" }));
  // Special coach phrasing can omit the category, so name it beside the move. Dopamine names
  // it with a middle dot (upstream's styling pairs the larger colored move with the category).
  const sanDisplay = dopamine && cfg ? `${san} · ${categoryName(cls)}`
    : !S.settings.coachPlain && cfg ? `${san} ${categoryName(cls)}` : san;
  head.append(el("span", { class: "ip-move" }, sanDisplay));
  // Score within the category (0-10), a finer reading than the category alone; never an input to accuracy.
  const grade = S.analysisMode ? activePos()?.moveGrade : S.moveGrades?.[S.idx];
  // The scored badge (upstream's gradeSvg disc, ported 2026-12-22) — coach panel only; every
  // other surface keeps the static category icon. Settings keys the art reads (badgeFont,
  // badgeAppearance, badgeSymbols) do not exist yet, so it renders the upstream defaults:
  // solid disc, Space Mono numerals. Book moves have no finite grade and keep the plain head.
  if (cfg && Number.isFinite(grade)) head.append(el("span", {
    class: "ip-grade-badge",
    title: "Move score within its category (0–10). It does not change accuracy or rating.",
    html: gradeSvg(cls, grade, categoryName(cls), false, S.settings),
  }));
  if (evTxt) head.append(el("span", { class: "ip-eval " + (evCp >= 0 ? "pos" : "neg") }, evTxt));
  body.append(head);

  // Pick the line once per (ply + coach + mode): a fresh signature → choose + type; otherwise
  // reuse the shown text (so unrelated re-renders don't re-pick or re-animate, and a coach
  // switch or a review-mode switch re-types).
  const sig = "m:" + S.idx + ":" + (S.settings.coach || "") + ":" + (dopamine ? "dopamine" : "normal");
  const fresh = sig !== _ipSig;
  if (fresh) {
    let sentence = S.coach ? coachMoveSentence(S.idx) : null;
    if (sentence == null) {   // legacy generic line
      sentence = (cfg && COMMENT_PHRASE[cls]) ? categoryText(COMMENT_PHRASE[cls](san)) : `${san}.`;
    }
    _ipText = sentence; _ipSig = sig;
  }
  const txt = el("div", { class: "ip-text" });
  body.append(txt);
  if (fresh) { coachReactPly(S.idx); typeWrite(txt, _ipText); } else txt.textContent = _ipText;
  if (S.settings.engineExplanations && !S.practice && !S.analysisMode && !S.analyzing) {
    const explanation = playedMoveExplanation(S.idx);
    if (explanation?.summary) body.append(el("details", { class: "ip-engine-explanation", "aria-label": "Engine explanation" },
      el("summary", { class: "ip-engine-explanation-label", title: "Expand engine explanation" },
        el("span", {}, "Engine"), el("span", { class: "ip-engine-explanation-teaser" }, explanation.summary)),
      el("p", { class: "ip-engine-explanation-summary" }, explanation.summary),
      explanation.detail ? el("p", { class: "ip-engine-explanation-detail" }, explanation.detail) : null));
  }
  return body;
}
// Practice coaching: what to do, attempt count, and a Hint button after 3 failed tries.
function renderPracticeCoach() {
  const p = S.practice;
  const body = el("div", { class: "ip-body practice-coach" });
  // Hint becomes available after 3 failed tries and lives in the top-right of the header — so the
  // panel's layout (and height) never shifts as you try (no attempt counter, no extra button row).
  const showHint = p.solving && (p.fails >= 3 || p.hinted);
  body.append(el("div", { class: "ip-head" },
    el("span", { class: "ip-tag practice" }, "Practice"),
    showHint ? el("button", { class: "ip-hint-btn ip-hint-top" + (S.practiceHint ? " on" : ""), title: "Highlight the piece to move", onclick: showPracticeHint }, "Hint") : null));

  // Coach phrase (or null) → otherwise the built-in default for each practice state.
  const cl = (key, tok) => S.coach ? coachLine("practice", key, tok) : null;
  if (p.rolling) {
    // After a correct answer keep the success message during the roll; only the very first
    // roll (before any solve) shows a neutral "getting ready" line.
    body.append(p.advancing
      ? el("div", { class: "ip-text ip-good" }, cl("correct_continue", {}) || "✓ Correct! Moving on…")
      : el("div", { class: "ip-text" }, cl("loading_first", {}) || "Getting your first mistake ready…"));
    return body;
  }
  if (!p.solving && !p.demoing) {
    const last = p.i >= p.spots.length - 1;   // just solved the final mistake → nothing to move on to
    body.append(el("div", { class: "ip-text ip-good" },
      last ? (cl("correct_final", {}) || "✓ Correct — last one. Well done!")
           : (cl("correct_continue", {}) || "✓ Correct! Moving on…")));
    return body;
  }
  // Demo replay OR solving — the SAME message, picked + typed once when we land on the spot so the
  // demo and the solve phase don't show two different lines back to back.
  const spot = p.spots[p.i];
  const badSan = S.positions[spot].san || "your move";
  const badCls = S.classif[spot];
  const label = (badCls && QUALITY[badCls]) ? categoryName(badCls) : "weak move";
  if (!p.coachTyped) {
    const tok = { move: badSan, label };
    // After a hint has been surfaced, switch to the coach's after-hint line if it has one.
    p.coachLine = (p.hinted && cl("after_hint", tok))
      || cl("prompt_find_better", tok)
      || `${badSan} is ${/^[aeiou]/i.test(label) ? "an" : "a"} ${label}.`;
  }
  const txt = el("div", { class: "ip-text" });
  body.append(txt);
  if (p.coachTyped) txt.textContent = p.coachLine;
  else { typeWrite(txt, p.coachLine); p.coachTyped = true; }
  return body;
}

/* ---------------- Accuracy + breakdown ---------------- */
// Small explanation tooltip for a move category. Anchored to the row (preferably on the
// left; otherwise on the right if there's no room), and kept within the screen.
function tipEl() {
  let tip = document.querySelector(".q-tip");
  if (!tip) { tip = el("div", { class: "q-tip" }); document.body.append(tip); }
  return tip;
}
// Position the tooltip (preferably to the left of the anchor, otherwise to the right), within the screen.
function positionTip(tip, target) {
  tip.style.visibility = "hidden";
  tip.classList.add("show");
  const r = target.getBoundingClientRect();
  const tw = tip.offsetWidth, th = tip.offsetHeight, M = 10;
  let left = r.left - tw - M;
  if (left < 8) left = Math.min(r.right + M, window.innerWidth - tw - 8);
  let top = r.top + r.height / 2 - th / 2;
  top = Math.max(8, Math.min(window.innerHeight - th - 8, top));
  tip.style.left = left + "px";
  tip.style.top = top + "px";
  tip.style.visibility = "";
}
function showQTip(target, cls) {
  const cfg = QUALITY[cls];
  if (!cfg) return;
  const tip = tipEl();
  tip.replaceChildren(
    el("div", { class: "q-tip-head" },
      el("img", { class: "q-tip-ic", src: qIcon(cls), alt: "", draggable: "false" }),
      el("span", { class: "q-tip-nm", style: { color: cfg.color } }, categoryName(cls))),
    el("div", { class: "q-tip-body" }, categoryText(QUALITY_DESC[cls] || "")),
  );
  positionTip(tip, target);
}
// General explanation tooltip (same look/placement as the category tooltip).
function showInfoTip(target, title, body) {
  const tip = tipEl();
  tip.replaceChildren(
    el("div", { class: "q-tip-head" }, el("span", { class: "q-tip-nm" }, title)),
    el("div", { class: "q-tip-body" }, body),
  );
  positionTip(tip, target);
}
// Compact single-line tooltip (just a label) — same .q-tip surface/placement as the panels, but
// without the head/body split. Used for the player flag's country name.
function showLabelTip(target, label) {
  const tip = tipEl();
  tip.replaceChildren(el("div", { class: "q-tip-nm" }, label));
  positionTip(tip, target);
}
function hideQTip() {
  const tip = document.querySelector(".q-tip");
  if (tip) tip.classList.remove("show");
}
// Clicking a count in the accuracy breakdown jumps to that player's FIRST move of that category
// (e.g. your first Blunder). A category with a 0 count finds no ply and does nothing — so clicking
// the opponent's "0 blunders" is a harmless no-op, exactly as expected.
function firstPlyForCategory(side, k) {
  for (let i = 1; i <= S.total; i++) {
    const pos = S.positions[i];
    if (pos && pos.color === side && S.classif[i] === k) return i;
  }
  return -1;
}
let _statJump = null;
function jumpToStatDecision(key, plies) {
  if (S.blank || S.practice || !Array.isArray(plies) || !plies.length) return;
  movePreview.cancel();
  const unique = [...new Set(plies)].filter(ply => Number.isInteger(ply) && ply > 0 && ply <= S.total);
  if (!unique.length) return;
  const repeat = !S.analysisMode && _statJump?.positions === S.positions && _statJump.key === key && _statJump.ply === S.idx;
  const current = unique.indexOf(S.idx), ply = repeat && current >= 0 ? unique[(current + 1) % unique.length] : unique[0];
  gotoMainline(ply);
  _statJump = {positions: S.positions, key, ply};
}
function jumpToCategory(side, k) {
  const ply = firstPlyForCategory(side, k);
  if (ply > 0) gotoMainline(ply);
}
function setCategoryName(cls, value) {
  const name = cleanCategoryName(value);
  const names = { ...S.settings.categoryNames };
  if (!name || name === QUALITY[cls].name) delete names[cls];
  else names[cls] = name;
  S.settings.categoryNames = names;
  browserAPI.storage.local.set({ settings: settingsForStorage() });
  hideQTip(); hideBoardBadgeTip();
  _movesSig = null; _ipSig = null;
  if (S.practice) { S.practice.coachLine = null; S.practice.coachTyped = false; }
  UI.stats.querySelectorAll("[data-category]").forEach(label => {
    label.replaceWith(categoryLabel(label.dataset.category));
  });
  renderMoves(); buildBoard(); renderReview();
}
// Great detection needs a runner-up line; at one line the Quality page offers to enable it rather
// than showing an empty counter (upstream 514c0a61).
const GREAT_LINES_HINT = 'Click to add a second analysis line and detect Great moves.';
function greatUnavailable(cls) {
  return cls === "great" && S.settings.classifyLines === 1;
}
function categoryLabel(cls) {
  const label = el("button", {
    type: "button", class: "qlabel", "data-category": cls,
    "aria-label": "Rename " + categoryName(cls), title: "Click to rename",
    onmouseenter: e => showQTip(e.currentTarget, cls), onmouseleave: hideQTip,
    onclick: () => {
      hideQTip();
      let finished = false;
      const finish = (save, value = input.value, focus = false) => {
        if (finished) return;
        finished = true;
        if (save) setCategoryName(cls, value);
        else editor.replaceWith(categoryLabel(cls));
        if (focus) UI.stats.querySelector('[data-category="' + cls + '"]')?.focus();
      };
      const input = el("input", {
        class: "category-name-input", type: "text", maxlength: CATEGORY_NAME_LIMIT,
        value: categoryName(cls), "aria-label": "Name for " + QUALITY[cls].name,
        onkeydown: e => {
          e.stopPropagation();
          if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); finish(e.key === "Enter", input.value, true); }
        },
      });
      const editor = el("div", {
        class: "qlabel category-name-editor", "data-category": cls,
        onfocusout: e => { if (!editor.contains(e.relatedTarget)) finish(true); },
        onkeydown: e => { e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); finish(false, input.value, true); } },
      }, input,
        el("button", {
          type: "button", class: "category-name-reset", title: "Restore default name",
          "aria-label": "Restore " + QUALITY[cls].name,
          onpointerdown: e => e.preventDefault(), onmousedown: e => e.preventDefault(),
          onclick: () => finish(true, "", true),
        }, "↺"));
      label.replaceWith(editor); input.focus(); input.select();
    },
  }, el("img", { class: "qsym", src: qIcon(cls), alt: "", draggable: "false" }),
  el("span", { class: "nm" }, categoryName(cls)));
  return label;
}
// The accuracy panel's three pages, ported from upstream: the Accuracy overview (scores, Elo and
// phase lines), Move quality (the category breakdown) and Advanced (game statistics).
const ACCURACY_PAGES = ["Accuracy", "Move quality", "Advanced"];
let accuracyNavigation = null;
function setAccuracyPage(page, focus = false) {
  const next = ((page % ACCURACY_PAGES.length) + ACCURACY_PAGES.length) % ACCURACY_PAGES.length;
  S.accuracyPage = next;
  statsRefs = null;
  renderStats();
  if (focus) UI.stats.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
}
// The retained navigation rail is created once and only synced afterwards, so result updates do not
// reset its painted position (upstream's createAccuracyNavigation).
// The banded overview's two-sided rows (display-only; the values come from phaseModernStats).
const ACC_SITUATIONS = [
  ["balanced", "Balanced", "Position within ±1 pawn — neither side clearly ahead."],
  ["defending", "Defending", "Starting the move at least 1 pawn behind."],
  ["winning", "Winning", "Starting the move at least 1 pawn ahead."],
  ["punish", "Punish", "Replying well right after the opponent made a mistake."],
  ["bounceBack", "Bounce-back", "Playing well right after making an error yourself."],
  ["onlyMove", "Only move", "Found the move when the engine's first choice was 1+ pawn clearer than its second."],
];
const ACC_CLOCK = [
  ["thinkAvg", "Avg think", v => v.toFixed(1) + "s", "Average time spent per move."],
  ["thinkLongest", "Longest think", v => (v < 10 ? v.toFixed(1) : Math.round(v)) + "s", "The longest single think."],
  ["pressure", "Low time", v => Math.round(v) + "%", "Share of moves played with under a tenth of the starting time left."],
  ["quick", "Quick <5s", v => Math.round(v) + "%", "Share of moves played in under five seconds."],
  ["deep", "Deep >2× avg", v => Math.round(v) + "%", "Share of moves that took more than twice the running average think."],
];
function accuracyPager() {
  accuracyNavigation ||= createAccuracyNavigation({ doc: document, el, names: ACCURACY_PAGES,
    select: (page, focus = false) => setAccuracyPage(page, focus),
    motion: () => !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches });
  return accuracyNavigation.element;
}
// The Quality page's share bars (ported from upstream's "distribution" design): each category row
// paints its side's share of that side's classified moves behind the count, and the summary carries
// both totals plus a per-category spectrum. Safe to run on a fresh or mounted page.
function updateQualityShares(root, sides) {
  if (!root) return;
  const totals = sides.map((side) => QBREAK_FULL.reduce((sum, k) => sum + (S.counts[side][k] || 0), 0));
  sides.forEach((side, i) => {
    for (const node of root.querySelectorAll('[data-quality-total="' + side + '"]')) {
      node.textContent = totals[i];
      node.setAttribute("aria-label", S.players[side].name + ": " + totals[i] + " moves classified" + (S.analyzing ? " so far" : ""));
    }
    for (const k of QBREAK_FULL) {
      const share = totals[i] ? (S.counts[side][k] || 0) / totals[i] * 100 : 0;
      root.querySelector('[data-quality-segment="' + side + "-" + k + '"]')?.style.setProperty("width", share + "%");
      root.querySelector('.qbreak-row[data-quality-cat="' + k + '"]')
        ?.style.setProperty(i === 0 ? "--share-left" : "--share-right", share + "%");
    }
  });
}
// The overview reveal (ported from upstream's lib/overview-reveal.js): one count-up / writing
// pass over the banded accuracy overview when a fresh review completes. renderStats guards it so
// restored reviews open with their full results and background refinements never replay it.
const overviewReveal = createOverviewReveal({ requestFrame: callback => requestAnimationFrame(callback), cancelFrame: id => cancelAnimationFrame(id) });

// The hover move preview (ported from upstream's lib/move-preview.js): a disposable board layer
// shows a decision's move when an insight value is hovered. The preview is decoration — any
// pointerdown, blur, hidden tab, Escape or navigation cancels it (upstream's global guards).
const movePreview = createMovePreview();
// The Dopamine review mode's board effects (upstream's lib/review-effects.js, adopted
// 2026-12-22): presentation only — it consumes the existing categories and never changes
// grading. Default OFF ("normal"), so the fork's current review is untouched.
const reviewEffects = createReviewEffects(document);
document.addEventListener("pointerdown", () => movePreview.cancel(), true);
window.addEventListener("blur", () => movePreview.cancel());
document.addEventListener("visibilitychange", () => { if (document.hidden) movePreview.cancel(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") movePreview.cancel(); });

// Hover preview for an insight's decision ply (adapted from upstream's explanationPreview):
// the layer paints the position BEFORE the decision and slides the move played there, so the
// real board, review state and engine data are never touched. Same shape of guards upstream
// uses — nothing mid-analysis, and not in explore/practice/live/reorganize.
function showMovePreview(ply, owner) {
  const pos = S.positions?.[ply], base = S.positions?.[ply - 1];
  const board = UI.boardWrap?.querySelector?.(".board");
  if (!board || !pos?.from || !pos?.to || !base?.fen || !owner?.isConnected) return;
  if (S.analyzing || S.practice || S.analysisMode || S.blank || S.live || S.layoutMode === "custom") return;
  const cls = S.classif?.[ply];
  movePreview.show({
    board, squares: sqByName, makePiece,
    makeBadge: cls && QUALITY[cls]
      ? () => el("img", { class: "sq-badge", src: qIcon(cls), alt: categoryName(cls), draggable: "false" })
      : undefined,
    currentFen: base.fen, baseFen: base.fen, played: base,
    uci: pos.from + pos.to + (pos.promotion || ""), owner,
    onMove: playSanSound, hold: true, duration: animDuration(),
    motion: S.settings.moveAnim !== false && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
  });
}

function renderStats() {
  const isExplore = S.meta?.explore === true;
  if (isExplore) {
    // In explore mode, show a simple panel with current position info
    const pos = activePos();
    const cls = pos.classif; // Use variation position's own classification
    const cfg = cls && QUALITY[cls];
    const ev = activeEval();
    const evTxt = ev ? evalText(ev) : "—";
    UI.stats.replaceChildren(el("div", { class: "panel soft-card" },
      el("div", { class: "panel-head" }, el("h3", {}, "Position")),
      el("div", { class: "panel-body" },
        el("div", { class: "acc-row" },
          el("div", { class: "acc-cell" },
            cfg ? el("img", { class: "qb icon", src: qIcon(cls), alt: categoryName(cls), title: categoryName(cls), draggable: "false" }) : null,
            el("span", { class: "acc-name" }, cfg ? categoryName(cls) : "—"),
            el("span", { class: "acc-val", style: { color: "var(--accent)" } }, evTxt),
          ),
        ),
      ),
    ));
    statsRefs = null;
    return;
  }
  const opSide = S.meSide === "w" ? "b" : "w";
  const sides = [S.meSide, opSide];
  const design = panelDesign("accuracy", S.settings);
  const phaseBand = design === "phases-band";
  const phaseModern = phaseBand || design === "phases-modern" || design === "phases-modern-v2";
  const meAcc = S.acc[S.meSide], opAcc = S.acc[opSide];
  // The Elo model is fit to reference accuracy values, so feed it our best estimate of that number:
  // the accBias-corrected win%-based accuracy (same quantity the displayed accuracy uses in
  // win% mode). The actual rating anchors the estimate; accuracy nudges it.
  // Compact list by default; the expander arrow unfolds the whole list (incl. book moves).
  const list = S.qbreakExpanded ? QBREAK_FULL : QBREAK_SUMMARY;

  const page = S.accuracyPage === 1 ? 1 : S.accuracyPage === 2 ? 2 : 0;
  // Overview reveal (upstream): skip the re-render entirely while the SAME reveal is still
  // running, and stop any other reveal before building fresh content. `once` names the review
  // (design + batch generation + side) so background refinements of a finished review — which
  // change the values but not the review — never count the totals up again.
  const revealOnce = JSON.stringify([design, S.batchGen, S.meSide]);
  const revealKey = JSON.stringify([design, S.batchGen, S.meSide, S.acc]);
  const animate = S.settings.uiAnim !== false && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (phaseBand && !S.analyzing && !page && animate
      && overviewReveal.matches(UI.stats.firstChild, S.positions, revealKey)) return;
  overviewReveal.stop();
  // In-place counter update during analysis on the quality page (so the loader animation doesn't
  // restart); the other pages keep their built skeleton until the next full render.
  if (S.analyzing && statsRefs && statsRefs.expanded === S.qbreakExpanded && statsRefs.page === page) {
    if (page === 1) {
      for (const k of list) {
        const r = statsRefs.rows[k]; if (!r) continue;
        const cMe = S.counts[S.meSide][k] || 0, cOp = S.counts[opSide][k] || 0;
        r.me.textContent = cMe; r.me.classList.toggle("zero", !cMe);
        r.op.textContent = cOp; r.op.classList.toggle("zero", !cOp);
      }
      updateQualityShares(UI.stats, sides);
    }
    return;
  }

  const rows = {};
  const qrows = list.map((k) => {
    // At one analysis line Great cannot be detected (it needs a runner-up line), so the row is the
    // action that enables two lines instead of an empty counter (upstream 514c0a61). It is kept out
    // of statsRefs: there are no live counters to update in place.
    if (greatUnavailable(k)) {
      return el("button", {
        type: "button", class: "qbreak-row unavailable", "data-quality-cat": k,
        style: { "--quality-color": QUALITY[k].color },
        title: GREAT_LINES_HINT, "aria-description": GREAT_LINES_HINT,
        onclick: async () => { await setSetting("classifyLines", 2); renderStats(); },
      },
        el("span", { class: "ct left", "aria-hidden": "true" }, "—"),
        categoryLabel(k),
        el("span", { class: "ct", "aria-hidden": "true" }, "—"),
      );
    }
    const cMe = S.counts[S.meSide][k] || 0, cOp = S.counts[opSide][k] || 0;
    const meCt = el("span", { class: "ct left " + (cMe ? "" : "zero"), onclick: () => jumpToCategory(S.meSide, k) }, cMe);
    const opCt = el("span", { class: "ct " + (cOp ? "" : "zero"), onclick: () => jumpToCategory(opSide, k) }, cOp);
    rows[k] = { me: meCt, op: opCt };
    return el("div", { class: "qbreak-row", "data-quality-cat": k, style: { "--quality-color": QUALITY[k].color } },
      meCt,
      // The category explainer tooltip lives on the label only — hovering the counts (which are
      // clickable jump targets) must not trigger it.
      categoryLabel(k),
      opCt,
    );
  });
  const expander = el("button", {
    class: "qbreak-toggle" + (S.qbreakExpanded ? " open" : ""),
    title: S.qbreakExpanded ? "Show fewer categories" : "Show all categories",
    "aria-expanded": S.qbreakExpanded ? "true" : "false",
    onclick: () => { S.qbreakExpanded = !S.qbreakExpanded; renderStats(); reflowAccuracy(S.qbreakExpanded); },
  }, icon("chevron"));
  const qbreak = el("div", { class: "qbreak" }, ...qrows, expander);
  // Upstream's quality summary: both sides' classified-move totals above a coloured spectrum of the
  // categories (each segment is that category's share of the side's classified moves).
  const quality = el("div", { class: "acc-quality quality-distribution" },
    el("div", { class: "quality-summary" },
      el("div", { class: "quality-totals" },
        el("strong", { "data-quality-total": S.meSide }),
        el("span", {}, "Moves classified"),
        el("strong", { "data-quality-total": opSide })),
      el("div", { class: "quality-spectrums", "aria-hidden": "true" },
        ...sides.map((side) => el("div", { class: "quality-spectrum" },
          ...QBREAK_FULL.map((k) => el("i", { "data-quality-segment": side + "-" + k, style: { background: QUALITY[k].color } })))))),
    qbreak);
  updateQualityShares(quality, sides);
  // Game statistics (public scoring only): one row per measure, the two players either side.
  const gs = !S.analyzing && S.gameStats ? [S.gameStats[S.meSide], S.gameStats[opSide]] : null;
  const moveNo = (ply) => Math.ceil(ply / 2);
  const seconds = (v) => (v == null ? "–" : v < 10 ? v.toFixed(1) + "s" : Math.round(v) + "s");
  const sampleValue = sample => sample?.accuracy == null ? "–" : sample.accuracy.toFixed(1) + "%";
  const ratioValue = sample => sample?.total ? Math.round(100 * sample.found / sample.total) + "%" : "–";
  const statRows = gs ? [
    {key: "top-match", label: "Top-move match", value: g => g.topMatch == null ? "–" : g.topMatch.toFixed(0) + "%", tip: "Share of your non-forced moves that were the engine's first choice."},
    {key: "average-loss", label: "Average loss", value: g => g.averageCpLoss == null ? "–" : (g.averageCpLoss / 100).toFixed(2), tip: "Average pawns lost per move against the engine's best (mate scores excluded)."},
    {key: "largest-loss", label: "Largest loss", value: g => g.largestLoss ? `${(g.largestLoss.loss / 100).toFixed(1)} · move ${moveNo(g.largestLoss.ply)}` : "–", tip: "The single move that cost the most, in pawns."},
    {key: "clean-streak", label: "Clean streak", value: g => g.cleanStreak?.count ? String(g.cleanStreak.count) : "–", tip: "Longest run of non-forced moves rated Good or better (Brilliant, Great, Best, Excellent, Good, Book)."},
    {key: "think-time", label: "Think time", value: g => seconds(g.clock?.averageThink), tip: "Average time per move from the game's clock record, when it has one."},
    {key: "balanced", label: "Accuracy in balanced positions", value: g => sampleValue(g.insights?.balanced), plies: g => g.insights?.balanced?.plies, note: g => g.insights?.balanced?.count ? `${g.insights.balanced.count} decisions` : "", tip: "Accuracy when the engine evaluation before your move was within one pawn. Click a value to step through the decisions."},
    {key: "defending", label: "Accuracy while defending", value: g => sampleValue(g.insights?.defending), plies: g => g.insights?.defending?.plies, note: g => g.insights?.defending?.count ? `${g.insights.defending.count} decisions` : "", tip: "Accuracy when you began a move at least one pawn behind. Click a value to step through the decisions."},
    {key: "winning", label: "Accuracy while ahead", value: g => sampleValue(g.insights?.winning), plies: g => g.insights?.winning?.plies, note: g => g.insights?.winning?.count ? `${g.insights.winning.count} decisions` : "", tip: "Accuracy when you began a move at least one pawn ahead. Click a value to step through the decisions."},
    {key: "punished", label: "Punished opponent mistakes", value: g => ratioValue(g.replies?.punished), plies: g => g.replies?.punished?.plies, note: g => g.replies?.punished?.total ? `${g.replies.punished.found} of ${g.replies.punished.total} replies` : "", tip: "Share of replies after an opponent's Mistake, Miss or Blunder rated Excellent or better. Click a value to revisit replies."},
    {key: "recovery", label: "Bounce-back accuracy", value: g => sampleValue(g.replies?.recovery), plies: g => g.replies?.recovery?.plies, note: g => g.replies?.recovery?.count ? `${g.replies.recovery.count} decisions` : "", tip: "Accuracy on your next non-forced decision after each of your own errors. Click a value to step through those decisions."},
    {key: "critical", label: "Only moves found", value: g => ratioValue(g.critical), plies: g => g.critical?.plies, note: g => g.critical?.total ? `${g.critical.found} of ${g.critical.total} critical decisions` : g.critical ? "No decisions with a 1+ pawn gap" : "Needs complete exact two-line evidence", tip: "How often you found the best move where it led the runner-up by at least one pawn. This uses existing exact line pairs; it never starts a new search. Click a value to revisit critical decisions.", always: true},
    {key: "pressure", label: "Accuracy in time trouble", value: g => sampleValue(g.timing?.pressure), plies: g => g.timing?.pressure?.plies, note: g => g.timing?.pressure?.count ? `${g.timing.pressure.count} decisions` : "", tip: "Accuracy with under a tenth of your starting time left (or under ten seconds). Needs clock data and a simple time control. Click a value to step through decisions."},
    {key: "quick", label: "Accuracy on snap moves", value: g => sampleValue(g.timing?.quick), plies: g => g.timing?.quick?.plies, note: g => g.timing?.quick?.count ? `${g.timing.quick.count} decisions` : "", tip: "Accuracy on moves that took under five seconds after removing increments. Click a value to step through those decisions."},
    {key: "deep", label: "Accuracy on long thinks", value: g => sampleValue(g.timing?.deep), plies: g => g.timing?.deep?.plies, note: g => g.timing?.deep?.count ? `${g.timing.deep.count} decisions` : "", tip: "Accuracy on moves that took at least twice your average think time. Click a value to step through those decisions."},
  ].filter(row => row.always || gs.some(g => row.value(g) !== "–")) : [];
  const statCell = (row, sideIndex) => {
    const value = row.value(gs[sideIndex]), plies = row.plies?.(gs[sideIndex]) || [];
    const note = row.note?.(gs[sideIndex]);
    const title = row.tip + (note ? ` ${note}.` : "");
    if (!plies.length) return el("span", { class: "gstat-v", title }, value);
    const side = sides[sideIndex], key = row.key + ":" + side;
    return el("button", { type: "button", class: "gstat-v gstat-jump", title: title + " Repeated clicks step through the matching moves.",
      "aria-label": `${S.players[side].name}: ${value}. ${title}`, onclick: () => jumpToStatDecision(key, plies),
      // Hover previews the decision's move on a disposable layer (adapted from upstream's
      // explanationPreview); leave/cancel/release tear it down, and any navigation cancels it.
      onpointerenter: e => showMovePreview(plies[0], e.currentTarget),
      onpointerleave: e => movePreview.release(e.currentTarget),
      onpointercancel: () => movePreview.cancel() }, value);
  };
  const gstats = statRows.length ? el("div", { class: "gstats", "aria-label": "Game statistics" },
    ...statRows.map(row => el("div", { class: "gstat-row", title: row.tip },
      statCell(row, 0), el("span", { class: "gstat-l" }, row.label), statCell(row, 1)))) : null;
  const phaseVal = (v) => (v == null ? "–" : v.toFixed(0));
  const phaseLine = (side) => el("div", { class: "phase-line", "aria-label": "Accuracy and estimated Elo by game phase" },
    ...PHASES.map((p) => {
      const v = S.phaseAcc?.[side]?.[p], e = S.phaseElo?.[side]?.[p];
      return el("span", { class: "phase-cell" + (v == null ? " none" : ""), title: `${PHASE_LABEL[p]} accuracy and estimated Elo` },
        el("i", {}, { opening: "Open", middlegame: "Mid", endgame: "End" }[p]),
        el("b", {}, S.analyzing ? "·" : phaseVal(v)),
        S.publicScoring ? null : el("span", { class: "phase-elo", onmouseenter: (ev) => showInfoTip(ev.currentTarget, "Estimated Elo", ELO_INFO), onmouseleave: hideQTip }, S.analyzing ? "≈ ·" : (e == null ? "≈ —" : "≈ " + e)));
    }));
  // Compact player row shown above the quality and advanced pages (the overview page carries its
  // own full accuracy cells), so both names stay on screen while paging.
  const players = el("div", { class: "acc-players" },
    ...sides.map((side) => el("div", { class: "acc-player" },
      el("span", { class: "acc-side " + side, "aria-label": side === "w" ? "White" : "Black" }),
      el("span", { class: "acc-name" }, S.players[side].name))));
  let content;
  if (page === 0 && !phaseModern) {
    content = el("div", { class: "acc-row" },
      el("div", { class: "acc-cell" },
        el("span", { class: "acc-name" }, S.players[S.meSide].name),
        S.analyzing
          ? loaderNode("acc-val", "var(--accent)")
          : el("span", { class: "acc-val", style: { color: "var(--accent)" }, onmouseenter: (e) => showInfoTip(e.currentTarget, "Accuracy", ACCURACY_INFO), onmouseleave: hideQTip }, meAcc == null ? "—" : meAcc.toFixed(1)),
        el("span", { class: "acc-bar" }, el("i", { style: { width: (S.analyzing ? 0 : (meAcc || 0)) + "%", background: "var(--accent)" } })),
        el("span", { class: "est-rating", onmouseenter: (e) => showInfoTip(e.currentTarget, "Estimated Elo", eloInfoText()), onmouseleave: hideQTip }, S.analyzing ? "≈ ··· elo" : "≈ " + (ratingEstimate(S.meSide) ?? "—") + " elo"),
        phaseLine(S.meSide)),
      el("span", { class: "acc-vs" }, "VS"),
      el("div", { class: "acc-cell right" },
        el("span", { class: "acc-name" }, S.players[opSide].name),
        S.analyzing
          ? loaderNode("acc-val", "var(--accent)")
          : el("span", { class: "acc-val", style: { color: "var(--ink-2)" }, onmouseenter: (e) => showInfoTip(e.currentTarget, "Accuracy", ACCURACY_INFO), onmouseleave: hideQTip }, opAcc == null ? "—" : opAcc.toFixed(1)),
        el("span", { class: "acc-bar" }, el("i", { style: { width: (S.analyzing ? 0 : (opAcc || 0)) + "%", background: "var(--ink-3)", marginLeft: (100 - (S.analyzing ? 100 : (opAcc || 0))) + "%" } })),
        el("span", { class: "est-rating", onmouseenter: (e) => showInfoTip(e.currentTarget, "Estimated Elo", eloInfoText()), onmouseleave: hideQTip }, S.analyzing ? "≈ ··· elo" : "≈ " + (ratingEstimate(opSide) ?? "—") + " elo"),
        phaseLine(opSide)),
    );
  } else if (page === 0 && phaseModern) {
    content = renderPhaseModernOverview(sides, S.analyzing, phaseBand, phaseLine);
  } else if (page === 1) {
    content = quality;
  } else {
    content = gstats || el("p", { class: "acc-note" }, S.analyzing
      ? "Stats appear when analysis finishes."
      : "No game statistics for this review.");
  }
  UI.stats.replaceChildren(el("div", { class: "panel soft-card accuracy-panel accuracy-pages" + (phaseBand ? " accuracy-phase-band" : "") },
    // The button is always rendered (disabled while analyzing or already practicing) so the
    // header height never changes between states. The page rail below already marks the page.
    el("div", { class: "panel-head acc-head" }, el("h3", {}, "Accuracy"),
      el("button", { type: "button", class: "practice-btn", disabled: S.analyzing || !!S.practice,
        title: "Practice your mistakes: replay the game and re-solve every mistake you made",
        "aria-label": "Practice your mistakes", onclick: startPractice }, "Practice")),
    accuracyPager(),
    el("div", { class: "panel-body acc-page", id: "accuracy-page", role: "tabpanel", tabindex: 0 },
      page === 0 && (!phaseModern || phaseBand) ? null : players,
      content),
  ));
  // Play the reveal only for a freshly completed review on the Accuracy page: restored reviews
  // open with their full results, and a blank workspace has nothing to count up (upstream's rule).
  if (phaseBand && !S.analyzing && !page && !S.blank && !S.restoredAnalysis
      && Object.values(S.acc || {}).some(Number.isFinite)) {
    overviewReveal.mount(UI.stats.firstChild, { game: S.positions, key: revealKey, once: revealOnce, enabled: animate, includePhases: true });
  }
  statsRefs = S.analyzing ? { expanded: S.qbreakExpanded, page, rows } : null;
  accuracyNavigation?.sync(page);
// Circular accuracy gauge (SVG). value: 0-100 or null; busy: analyzing; banded: color ring by band.
function accuracyDial(value, busy, { banded = false } = {}) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 120 120");
  svg.setAttribute("aria-hidden", "true");
  const band = banded && !busy ? accuracyBandCategory(value) : null;
  const fillLength = busy || value == null ? 0 : 0.75 * Math.max(0, Math.min(100, value));
  for (const [className, length] of [["acc-dial-track", 75], ["acc-dial-fill", fillLength]]) {
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "60");
    circle.setAttribute("cy", "60");
    circle.setAttribute("r", "51");
    circle.setAttribute("pathLength", "100");
    circle.setAttribute("fill", "none");
    circle.setAttribute("transform", "rotate(135 60 60)");
    circle.setAttribute("class", className);
    circle.setAttribute("stroke-dasharray", length + " 100");
    if (className === "acc-dial-fill" && length === 0) circle.setAttribute("stroke-opacity", "0");
    svg.append(circle);
  }
  const text = !Number.isFinite(value) ? "—" : value >= 100 ? "100" : value.toFixed(1);
  return el("div", { class: "acc-dial",
    "data-phase-category": band || null,
    style: band ? { "--score-color": QUALITY[band].color } : null }, svg,
    busy ? loaderNode("acc-val", "var(--accent)") : el("strong", { class: "acc-val" }, text),
    el("span", { class: "acc-dial-label" }, "Accuracy"));
}

// Phases-modern accuracy overview (ported from upstream): a row per modern phase — balanced,
// defending, winning, punish, bounce-back, only-moves — each showing the side's accuracy and move
// count, plus clock-based metrics below (think average/longest, pressure, quick, deep). Display-only;
// never affects scoring or classification.
function accuracyBandCategory(value) {
  // The single threshold table lives in lib/phase-performance.js (ported from upstream), so the
  // dials, scorecards and phase rows can never drift apart — and its guard keeps a corrupt
  // out-of-range value ("no data") instead of banding it.
  return phasePerformance(value)?.category ?? null;
}
// The default (banded) overview, condensed: one score card per player carrying the score, the Elo
// estimate and the phase line, then ONE two-sided table for the situations and the clock. Rows with no
// data for either player are left out once the review is done, so an empty measure costs no space.
function renderBandOverview(sides, stats, analyzing, phaseLine) {
  const dials = el("div", { class: "acc-scorecards", role: "group", "aria-label": "Overall accuracy" },
    ...sides.map(side => {
      const value = S.acc[side], band = analyzing ? null : accuracyBandCategory(value);
      const estimate = analyzing ? null : ratingEstimate(side);
      const score = analyzing ? "…" : !Number.isFinite(value) ? "—" : value >= 100 ? "100" : value.toFixed(1);
      const label = `${S.players[side].name}: ${score} accuracy` + (band ? `, ${categoryName(band)}` : "");
      return el("div", { class: "acc-scorecard", "data-phase-category": band || null, "aria-label": label,
        style: band ? { "--score-color": QUALITY[band].color } : null },
        accuracyDial(value, analyzing, { banded: true }),
        el("div", { class: "acc-band-info" },
          el("strong", { class: "acc-elo-label", onmouseenter: (e) => showInfoTip(e.currentTarget, "Accuracy", ACCURACY_INFO), onmouseleave: hideQTip },
            S.players[side].name),
          el("span", { class: "acc-estimate", onmouseenter: (e) => showInfoTip(e.currentTarget, "Estimated Elo", eloInfoText()), onmouseleave: hideQTip },
            analyzing ? "≈ … Elo" : "≈ " + (estimate ?? "—") + " Elo")));
    }));
  // Per-phase breakdown below the dials (Opening / Middlegame / Endgame).
  const phaseRows = el("div", { class: "acc-phases", "aria-label": "Accuracy by game phase" },
    // Column header row so each number is clearly labelled (White acc, Black acc, White ≈Elo, Black ≈Elo).
    el("div", { class: "acc-phase-row acc-phase-header" },
      el("span", { class: "acc-phase-label" }, "Phase"),
      el("span", { class: "acc-phase-value" }, "White"),
      el("span", { class: "acc-phase-value right" }, "Black"),
      el("span", { class: "acc-phase-elo" }, "White ≈Elo"),
      el("span", { class: "acc-phase-elo right" }, "Black ≈Elo")),
    ...PHASES.map((p, i) => {
      const values = sides.map(side => S.phaseAcc?.[side]?.[p]);
      const scores = values.map(value => analyzing ? "···" : (value == null ? "—" : value.toFixed(1)));
      // Upstream bands each phase accuracy like the scorecards do (renderPhaseReport's cells);
      // the Elo columns stay neutral, and a missing score is never banded.
      const bands = values.map(value => !analyzing && value != null ? accuracyBandCategory(value) : null);
      const labels = ["Opening", "Middlegame", "Endgame"];
      const elos = sides.map((side, si) => {
        const e = S.phaseElo?.[side]?.[p];
        return analyzing ? "…" : (e == null ? "—" : "≈ " + e);
      });
      const valueCell = (text, band, right) => el("span", {
        class: "acc-phase-value" + (right ? " right" : ""),
        ...(band ? { "data-phase-category": band, style: { color: QUALITY[band].color } } : {}),
      }, text);
      return el("div", { class: "acc-phase-row", "data-phase": p },
        el("span", { class: "acc-phase-label" }, labels[i]),
        valueCell(scores[0], bands[0], false),
        valueCell(scores[1], bands[1], true),
        el("span", { class: "acc-phase-elo" }, elos[0]),
        el("span", { class: "acc-phase-elo right" }, elos[1]));
    }));
  const pct = v => v == null ? "–" : v.toFixed(0) + "%";
  const cell = (c, i, lead) => el("span", { class: "acc-cmp-v" + (i ? " right" : "") + (lead === i ? " lead" : ""),
    title: `${S.players[sides[i]].name}: ${c.title || ""}`.trim() }, c.text);
  const row = (label, tip, cells, lead = null) => el("div", { class: "acc-cmp-row", title: tip },
    cell(cells[0], 0, lead), el("span", { class: "acc-cmp-l" }, label), cell(cells[1], 1, lead));
  const better = (a, b) => a == null || b == null || a === b ? null : a > b ? 0 : 1;
  const situationRows = ACC_SITUATIONS
    .filter(([key]) => analyzing || stats.some(st => st[key] != null))
    .map(([key, label, tip]) => row(label, tip, stats.map(st => ({
      text: analyzing ? "·" : pct(st[key]),
      title: `${tip} ${st.counts?.[key] || 0} move${st.counts?.[key] === 1 ? "" : "s"}.`,
    })), analyzing ? null : better(stats[0][key], stats[1][key])));
  const clockRows = analyzing ? [] : ACC_CLOCK
    .filter(([key]) => stats.some(st => st.clock[key] != null))
    .map(([key, label, fmt, tip]) => row(label, tip, stats.map(st => ({ text: st.clock[key] == null ? "–" : fmt(st.clock[key]), title: tip }))));
  const head = (title) => el("div", { class: "acc-cmp-head" },
    el("span", { class: "acc-side " + sides[0], "aria-hidden": "true" }),
    el("span", {}, title),
    el("span", { class: "acc-side " + sides[1], "aria-hidden": "true" }));
  const table = el("div", { class: "acc-cmp acc-modern-grid", role: "group", "aria-label": "Accuracy by situation and clock use" },
    head("By situation"),
    ...(situationRows.length ? situationRows : [el("p", { class: "acc-cmp-empty" }, "No scored decisions to group yet.")]),
    clockRows.length ? head("On the clock") : null, ...clockRows);
  return el("div", { class: "acc-modern acc-band" }, dials, phaseRows, table);
}
function renderPhaseModernOverview(sides, analyzing, banded = false, phaseLine = null) {
  if (banded) return renderBandOverview(sides, sides.map(side => phaseModernStats(side)), analyzing, phaseLine);
  const rows = [];
  for (const side of sides) {
    const st = phaseModernStats(side);
    const accCell = (label, value, note) => el("div", { class: "acc-modern-row" },
      el("span", { class: "acc-modern-label", title: note }, label),
      el("span", { class: "acc-modern-value", title: note },
        analyzing ? "·" : (value == null ? "–" : value.toFixed(0) + "%")),
      el("span", { class: "acc-modern-count", title: note }, st.n != null ? String(st.n) : "–"));
    rows.push(el("div", { class: "acc-modern-side" },
      el("div", { class: "acc-modern-head" },
        el("span", { class: "acc-side " + side }),
        el("span", { class: "acc-modern-side-name" }, S.players[side].name)),
      el("div", { class: "acc-modern-grid" },
        accCell("Balanced", st.balanced, "Position within ±1 pawn — neither side clearly ahead."),
        accCell("Defending", st.defending, "Starting the move at least 1 pawn behind."),
        accCell("Winning", st.winning, "Starting the move at least 1 pawn ahead."),
        accCell("Punish", st.punish, "Replying well right after the opponent made a mistake."),
        accCell("Bounce-back", st.bounceBack, "Playing well right after making an error yourself."),
        accCell("Only move", st.onlyMove, "Found the move when the engine's first choice was 1+ pawn clearer than its second."))));
  }
  const clk = sides.map(s => phaseModernStats(s).clock);
  const clockRow = (label, fn) => el("div", { class: "acc-modern-row" },
    el("span", { class: "acc-modern-label", title: "" }, label),
    el("span", { class: "acc-modern-value" },
      analyzing ? "·" : (fn(clk[0]) == null ? "–" : fn(clk[0]).toFixed(1))),
    el("span", { class: "acc-modern-value" },
      analyzing ? "·" : (fn(clk[1]) == null ? "–" : fn(clk[1]).toFixed(1))));
  const clockSection = el("div", { class: "acc-modern-clock" },
    el("div", { class: "acc-modern-head" }, el("span", { class: "acc-modern-side-name" }, "On the clock")),
    el("div", { class: "acc-modern-grid" },
      clockRow("Think avg", c => c.thinkAvg),
      clockRow("Think longest", c => c.thinkLongest),
      clockRow("Pressure <10s", c => c.pressure),
      clockRow("Quick <5s", c => c.quick),
      clockRow("Deep >2× avg", c => c.deep)));
  return el("div", { class: "acc-modern" }, ...rows, clockSection);
}
}

/* ---------------- Eval graph ---------------- */
// The end-of-game action under the graph. It exists only for a finished live game: during play there
// is nothing to decide, and once the player has asked for the review the button is gone for good.
function renderGraphFoot() {
  const mount = UI.graphFoot;
  if (!mount) return;
  const pending = liveFinishPending();
  mount.hidden = !pending;
  if (!pending) { mount.replaceChildren(); fitGraphFoot(); return; }
  const ended = S.meta.liveEnd === "resign" ? "Resigned"
    : S.meta.liveEnd === "checkmate" ? "Checkmate" : "Game drawn";
  mount.replaceChildren(
    el("span", { class: "gf-text" }, `${ended} — analyse this game formally and save it, or stay on this board.`),
    el("button", { class: "gf-btn", type: "button", onclick: reviewFinishedLiveGame }, "Analyse this game"),
  );
  fitGraphFoot();
}
// The footer is a real row under the graph, so the graph module has to grow by that row: otherwise
// the 120px evaluation curve keeps its height, overflows the module and ends up covering the button
// it is supposed to sit above. Height is recomputed from what is measured (never accumulated), so a
// layout rebuild that resets the module cannot drift, and hiding the footer gives the space back.
function fitGraphFoot() {
  const mod = UI.graph && UI.graph.closest(".mod");
  const foot = UI.graphFoot;
  if (!mod || !foot) return;
  // The reference composition and the responsive grid own the module height; only the free canvas
  // grows a panel so its footer row stays visible.
  if (!isCustomLayout()) { mod.style.minHeight = ""; return; }
  const scale = panelScale(S.layout.graph);
  const svg = UI.graph.querySelector(".evalgraph svg");
  // The graph's rect arrives in screen pixels; convert it back to the canvas's own pixels so a
  // scaled panel keeps its proportions when the footer row appears.
  const graphH = svg ? svg.getBoundingClientRect().height / scale : 0;
  if (!graphH) return;
  const chrome = 38;                                   // module padding/head that the graph sits inside
  const extra = foot.hidden ? 0 : foot.offsetHeight + 22;
  const h = Math.max(Math.ceil(DEFAULT_LAYOUT.graph.h * scale / GRID) * GRID,
    Math.ceil((graphH + chrome + extra) / GRID) * GRID * scale);
  if (S.layout.graph && S.layout.graph.h !== h) { S.layout.graph.h = h; growCanvas(); }
  mod.style.height = h + "px";
}
// The graph's design comes from the shared registry (lib/panel-designs.js): the menu offers
// Default (bars3), Original, Timeline and Colored bars. "original" keeps the classic curve
// (graphStyle: area / line / color / minimal); the modern designs replace it with their own drawing
// — the Move bars and the timeline fields whose HTML overlay keeps the move dots round — and this
// fork's earlier stand-in values (bars / bars2 / minimal) remain renderable for saved reviews and
// migrate on load.
function graphDesign() {
  return panelDesign("graph", S.settings);
}
function graphPositionText(ply) {
  if (!ply) return "Starting position";
  return `${Math.ceil(ply / 2)}${ply % 2 ? "." : "…"} ${S.positions[ply]?.san || ""}`.trim();
}
// The score readout above the plot, plus the plot's slider semantics for keyboard users.
function updateGraphReadout(refs) {
  if (!refs.chart) return;
  const e = S.evals[S.idx], cp = e == null ? null : scoreToCp(e);
  const rounded = cp == null ? null : Math.abs(cp / 100).toFixed(1);
  const side = cp > 0 ? "White" : "Black";
  const label = e == null ? (S.total < 1 ? "Load a game" : "Calculating…")
    : e.mate != null ? `${side} mates` : rounded === "0.0" ? "Equal position" : `${side} ahead`;
  if (refs.readout) {
    refs.readout.textContent = e == null ? "—" : e.mate != null ? "M" + Math.abs(e.mate) : rounded === "0.0" ? "0.0" : evalText(e);
    refs.readout.dataset.side = cp == null || (rounded === "0.0" && e.mate == null) ? "equal" : cp > 0 ? "white" : "black";
  }
  const description = e == null ? label : e.mate != null ? `${side} has mate in ${Math.abs(e.mate)}`
    : rounded === "0.0" ? label : `${side} is ahead by ${rounded} pawns`;
  const category = !["original", "minimal"].includes(graphDesign()) && S.idx > 0 && e && S.classif[S.idx]
    ? ` ${categoryName(S.classif[S.idx])}.` : "";
  refs.chart.setAttribute("aria-valuenow", Math.min(S.idx, refs.lastPly));
  refs.chart.setAttribute("aria-valuetext", `${graphPositionText(S.idx)}. ${description}.${category} Positive scores favor White; negative scores favor Black.`);
  refs.chart.setAttribute("aria-disabled", String(!!S.practice || refs.lastPly === 0));
}
function renderGraph() {
  renderGraphFoot();
  const isExplore = S.meta?.explore === true;
  if (isExplore) {
    const mod = UI.graph.closest(".mod");
    if (mod) mod.hidden = true;
    UI.graph.replaceChildren();
    return;
  }
  const show = S.settings.evalView === "both" || S.settings.evalView === "graph";
  const mod = UI.graph.closest(".mod");
  // hidden, not just emptied, so the layout closes the gap - except while the end-of-game choice is
  // waiting there, which must stay reachable however the graph itself is configured.
  if (mod) mod.hidden = sectionHidesReview() || !(show || liveFinishPending());
  if (!show) { UI.graph.replaceChildren(); return; }
  const restoreFocus = document.activeElement === UI.graphRefs?.chart;
  const design = graphDesign();
  const modern = design !== "original";
  const compact = design === "minimal";
  const bars = ["bars", "bars2", "bars3", "bars4"].includes(design);
  const W = 384, H = 120, mid = H / 2;
  const maxPly = Math.max(1, S.total);
  // Move bars centre each ply's bar in its own slot; the curve styles map ply to the plot edge.
  // The slot span never drops below BAR_SLOTS, so a nearly empty game cannot stretch its few
  // columns into slabs: on a freshly started live board one +0.3 position used to fill a third of
  // the plot as a white block that read as a big White advantage. Eight slots keep a bar a bar
  // (at most 9% of the width) and the rest of the plot stays empty until the game fills it.
  const BAR_SLOTS = 8;
  const slots = Math.max(maxPly + 1, BAR_SLOTS);
  const toX = (p) => (bars ? ((p + .5) / slots) * W : (p / maxPly) * W);
  const fromFraction = (f) => (bars ? f * slots - .5 : f * maxPly);
  const style = S.settings.graphStyle || "area";
  const lastPly = mainlineNavigationLimit();
  // The retention key is one cheap numeric pass over the evaluations — the same information the
  // old JSON key carried (which plies have an evaluation, its centipawn value, and the
  // classifications the dots and the bars4 tint read), without serialising ~160 objects on every
  // navigation. barLimit comes from the same pass (see the toY comment below).
  let evalSig = "", barLimit = 100;
  for (let p = 0; p <= S.total; p++) {
    const e = S.evals[p];
    if (!e) { evalSig += ","; continue; }
    const cp = scoreToCp(e);
    evalSig += p + "," + cp + ";";
    if (e.mate == null) barLimit = Math.max(barLimit, Math.min(1000, Math.abs(cp)));
  }
  // classifyLine always stores an array; the join is the cheap case, JSON the fallback for any
  // other shape a caller may have set (tests do), so the key can never throw on it.
  const classifSig = Array.isArray(S.classif) ? S.classif.join(",") : JSON.stringify(S.classif ?? null);
  const graphKey = `${design}|${style}|${W}|${H}|${S.total}|${lastPly}|${evalSig}|${classifSig}`;
  const markerX = toX(Math.min(S.idx, maxPly));
  const markerVisible = modern ? !!S.evals[S.idx] : S.idx > 0 && S.idx < S.total;
  // Move bars fit the analyzed range (at least one pawn, at most ten). asinh is nearly linear near
  // equality and compresses large advantages smoothly, keeping small changes legible; mate scores
  // reach the edge without squeezing the finite evaluations.
  const toY = (cp) => {
    const fraction = bars
      ? Math.asinh(Math.max(-barLimit, Math.min(barLimit, cp)) / 100) / Math.asinh(barLimit / 100)
      : Math.max(-500, Math.min(500, cp)) / 500;
    return mid - fraction * (mid - 8);
  };
  // The "color" style flips the y-axis (White advantage pushes the boundary DOWN); the hover marker
  // re-uses whichever mapping the active style draws with, so the dot rides the visible curve.
  const toYc = (cp) => { const c = Math.max(-500, Math.min(500, cp)); return mid + (c / 500) * (mid - 8); };
  // Stop the v3 guide at the bar's tip, including the minimum-height equal bar.
  const barTip = (cp) => cp >= 0 ? Math.min(mid - .8, toY(cp)) : Math.max(mid + .8, toY(cp));
  const updateBarGuide = (chart) => {
    const guide = chart.querySelector(".evaluation-position-guide");
    if (!guide) return;
    const x = toX(Math.min(S.idx, maxPly));
    guide.setAttribute("x1", x); guide.setAttribute("x2", x);
    if (markerVisible) guide.setAttribute("y1", barTip(scoreToCp(S.evals[S.idx])));
    guide.style.display = markerVisible ? "" : "none";
  };
  // The graph is re-rendered on every analysis flush and on every navigation, but almost all of
  // those draws are identical: only the position marker moves. Rebuilding the SVG (and the panel
  // around it) invalidated layout for nothing, so an unchanged plot is kept and just the marker is
  // moved. The check runs BEFORE any path or string building — a retained draw never needs them.
  const retained = UI.graphRefs;
  if (retained && retained.key === graphKey && retained.svg?.isConnected && retained.marker) {
    retained.marker.setAttribute("x1", markerX); retained.marker.setAttribute("x2", markerX);
    retained.marker.style.display = markerVisible ? "" : "none";
    if (retained.htmlMarker) retained.htmlMarker.style.left = (markerX / W * 100) + "%";
    if (design === "bars3") updateBarGuide(retained.chart);
    syncTimingChart();
    updateGraphReadout(retained);
    return;
  }
  // ---- A retained draw ended above; everything below rebuilds the plot. ----
  // Workers finish out of order. Draw every evaluation that has come back, leaving gaps where a
  // position is still pending, so one slow search cannot hide the results behind it.
  const pts = [], runs = [];
  for (let p = 0; p <= S.total; p++) {
    if (!S.evals[p]) continue;
    const point = { ply: p, cp: scoreToCp(S.evals[p]) };
    if (pts.at(-1)?.ply !== p - 1) runs.push([]);
    runs.at(-1).push(point);
    pts.push(point);
  }
  const pathFor = (run, y, closeY) => {
    let points = run.map((p) => ({ x: toX(p.ply), y: y(p.cp) }));
    if (points.length === 1) {
      // Give an isolated result a visible sliver until its neighbours arrive.
      const { x, y: py } = points[0], half = Math.min(1, W / maxPly / 2);
      points = [{ x: Math.max(0, x - half), y: py }, { x: Math.min(W, x + half), y: py }];
    }
    const path = "M" + points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" L");
    return closeY == null ? path : path + ` L${points.at(-1).x.toFixed(1)},${closeY} L${points[0].x.toFixed(1)},${closeY} Z`;
  };
  const line = runs.map((run) => pathFor(run, toY)).join(" ");
  const fill = runs.map((run) => pathFor(run, toY, mid)).join(" ");
  const dots = pts.filter((s) => ["blunder", "mistake", "miss", "brilliant", "great"].includes(S.classif[s.ply]));
  const midLine = `<line x1="0" y1="${mid}" x2="${W}" y2="${mid}" stroke="var(--line)" stroke-width="1" stroke-dasharray="3 3"/>`;
  const marker = `<line class="eg-pos" x1="${markerX}" y1="0" x2="${markerX}" y2="${H}" stroke="var(--accent)" stroke-width="1.5" opacity="0.7" style="display:${markerVisible ? "" : "none"}"/>`;
  // Classification dots are drawn on every style except the bare "minimal" one.
  const dotsSvg = style => style === "minimal" ? "" : dots.map((s) =>
    `<circle cx="${toX(s.ply)}" cy="${toY(s.cp)}" r="3.2" fill="${QUALITY[S.classif[s.ply]].color}" stroke="var(--panel)" stroke-width="1.4"/>`).join("");
  // The classic curve (design "original"); the modern designs replace it below.
  let inner;
  if (style === "color") {
    // Black/White: the graph is split into a white field (top) and a black field (bottom) by the
    // eval curve, so a single glance tells you who's ahead — when White is winning the white field
    // swells downward and dominates the chart, and vice-versa. (Uses its own y-mapping where a White
    // advantage pushes the boundary DOWN, matching the familiar eval-graph look.)
    // Each field is drawn per contiguous run, so a position whose evaluation is still pending stays
    // empty instead of being painted over by its neighbours.
    const boundary = runs.map((run) => pathFor(run, toYc)).join(" ");
    const whiteArea = runs.map((run) => pathFor(run, toYc, 0)).join(" ");
    const blackArea = runs.map((run) => pathFor(run, toYc, H)).join(" ");
    // Classification dots ride on the boundary (re-projected with this style's y-mapping).
    const dotsC = dots.map((s) =>
      `<circle cx="${toX(s.ply)}" cy="${toYc(s.cp)}" r="3.2" fill="${QUALITY[S.classif[s.ply]].color}" stroke="var(--panel)" stroke-width="1.4"/>`).join("");
    // The 0.00 "ground" line sits dead-centre, drawn over both fields in a light grey so it reads
    // against the white above and the black below.
    const groundLine = `<line x1="0" y1="${mid}" x2="${W}" y2="${mid}" stroke="#c7c5bc" stroke-width="1.4"/>`;
    inner = (whiteArea ? `<path d="${whiteArea}" fill="#f4f2ea"/>` : "")
      + (blackArea ? `<path d="${blackArea}" fill="#262626"/>` : "")
      + groundLine
      + (boundary ? `<path d="${boundary}" fill="none" stroke="#9a9a9a" stroke-width="1.2" stroke-linejoin="round"/>` : "")
      + dotsC + marker;
  } else if (style === "line") {
    // Just the evaluation curve (no fill) + dots.
    inner = midLine + (line ? `<path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>` : "") + dotsSvg(style) + marker;
  } else if (style === "minimal") {
    // Thin, quiet curve — no fill, no dots.
    inner = midLine + (line ? `<path d="${line}" fill="none" stroke="color-mix(in oklab, var(--accent) 80%, var(--ink-3))" stroke-width="1.4" stroke-linejoin="round"/>` : "") + marker;
  } else {
    // "area" (default): tinted top half + filled area under the curve + curve + dots.
    inner = `<rect x="0" y="0" width="${W}" height="${mid}" fill="color-mix(in oklab, var(--accent) 8%, transparent)"/>`
      + (fill ? `<path d="${fill}" fill="color-mix(in oklab, var(--accent) 22%, transparent)"/>` : "")
      + midLine
      + (line ? `<path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>` : "")
      + dotsSvg(style) + marker;
  }
  if (modern) {
    const guides = `<line x1="0" y1="${mid}" x2="${W}" y2="${mid}" class="evaluation-zero"/>`;
    if (compact) {
      // White grows downward as its advantage increases. Leave pending positions empty.
      const whiteArea = runs.map((run) => pathFor(run, toYc, 0)).join(" ");
      const blackArea = runs.map((run) => pathFor(run, toYc, H)).join(" ");
      inner = pts.length
        ? `<path class="evaluation-field-white" d="${whiteArea}" fill="#fff"/>`
          + `<path class="evaluation-field-black" d="${blackArea}" fill="#000"/>` + marker
        : marker;
    } else if (design === "timeline") {
      inner = guides + (fill ? `<path d="${fill}" class="evaluation-area"/>` : "")
        + (line ? `<path d="${line}" class="evaluation-curve" vector-effect="non-scaling-stroke"/>` : "")
        + dotsSvg(style) + marker;
    } else {
      // Keep every analyzed position: a bar represents its evaluation, not a score change.
      const unit = W / slots, width = Math.max(.25, unit * .72);
      inner = pts.map((p) => {
        const y = toY(p.cp), height = Math.max(.8, Math.abs(y - mid));
        const category = design === "bars4" && p.ply > 0 && QUALITY[S.classif[p.ply]] ? S.classif[p.ply] : null;
        const color = category ? ` data-category="${category}" style="fill:${QUALITY[category].color}"` : "";
        return `<rect class="evaluation-column ${p.cp >= 0 ? "white" : "black"}"${color} x="${(p.ply * unit + (unit - width) / 2).toFixed(2)}" y="${(p.cp >= 0 ? mid - height : mid).toFixed(2)}" width="${width.toFixed(2)}" height="${height.toFixed(2)}" rx="${Math.min(1.5, width / 3).toFixed(2)}"/>`;
      }).join("") + guides + marker;
      if (design === "bars3") inner += `<line class="evaluation-position-guide" x1="${markerX}" y1="${mid}" x2="${markerX}" y2="${mid}" vector-effect="non-scaling-stroke" style="display:${markerVisible ? "" : "none"}"/>`;
    }
  }
  // Hover marker: a vertical guide + a dot that rides the curve, both hidden until the mouse enters.
  const hoverY = compact || (!modern && style === "color") ? toYc : toY;
  const hover = `<g class="eval-hover" style="display:none">${bars ? "" : `<line class="eval-hover-line" x1="0" y1="0" x2="0" y2="${H}" vector-effect="non-scaling-stroke"/>`}<circle class="eval-hover-dot" cx="0" cy="0" r="4.7"/></g>`;
  const svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${inner}${hover}</svg>`;
  // Map a pointer event to the nearest plotted ply (0..last ply that has an eval).
  const plyFromEvent = (e) => {
    const badge = e.target.closest?.(".evaluation-move-badge");
    if (badge) return Number(badge.dataset.ply);
    const r = e.currentTarget.getBoundingClientRect();
    if (!r.width || !pts.length) return null;
    // Only positions that actually have an evaluation answer; a pending gap reads as no reading.
    const ply = Math.max(0, Math.min(pts.at(-1).ply, Math.round(fromFraction((e.clientX - r.left) / r.width))));
    return S.evals[ply] ? ply : null;
  };
  // Click anywhere on the graph → jump straight to that move (instant, no stepping through).
  const jumpFromEvent = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (!r.width) return;
    const ply = Math.max(0, Math.min(S.total, Math.round(fromFraction((e.clientX - r.left) / r.width))));
    gotoMainline(ply);
  };
  // Move the hover marker to the pointed ply and float its eval value above the dot.
  const evalTip = () => { let t = document.querySelector(".eval-tip"); if (!t) { t = el("div", { class: "eval-tip" }); document.body.append(t); } return t; };
  const hideHover = () => {
    const g = UI.graph.querySelector(".eval-hover"); if (g) g.style.display = "none";
    const t = document.querySelector(".eval-tip"); if (t) t.classList.remove("show");
  };
  const hoverMove = (e) => {
    const ply = plyFromEvent(e);
    if (ply == null) { hideHover(); return; }
    const x = toX(ply), y = hoverY(scoreToCp(S.evals[ply]));
    const g = e.currentTarget.querySelector(".eval-hover");
    if (g) {
      const guide = g.querySelector(".eval-hover-line");
      if (guide) { guide.setAttribute("x1", x); guide.setAttribute("x2", x); }
      const dot = g.querySelector(".eval-hover-dot");
      dot.setAttribute("cx", x); dot.setAttribute("cy", y);
      g.style.display = "";
    }
    const r = e.currentTarget.getBoundingClientRect();
    const t = evalTip();
    t.textContent = evalText(S.evals[ply]);
    t.style.left = (r.left + (x / W) * r.width) + "px";
    t.style.top = (r.top + (y / H) * r.height - 10) + "px";
    t.classList.add("show");
  };
  // Keyboard navigation without leaving the plot (role=slider).
  const onkey = (e) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    if (S.practice || S.total < 1) return;
    const target = e.key === "Home" ? 0 : e.key === "End" ? lastPly
      : S.idx + (["ArrowLeft", "ArrowDown"].includes(e.key) ? -1 : 1);
    gotoMainline(Math.max(0, Math.min(lastPly, target)));
  };
  const chart = el("div", { class: "evalgraph clickable-graph", html: svg, role: "slider", tabindex: 0,
    title: "Click to jump to a move", "aria-label": "Game evaluation. Use arrow keys to explore moves.",
    "aria-valuemin": 0, "aria-valuemax": lastPly,
    onclick: jumpFromEvent, onmousemove: hoverMove, onmouseleave: hideHover, onblur: hideHover, onkeydown: onkey });
  // Fixed-size HTML circles keep the move dots round even when the SVG stretches to fit the panel.
  if (modern) {
    for (const p of dots.filter((p) => design !== "bars4" && p.ply > 0 && (design !== "bars" || S.classif[p.ply] !== "mistake"))) {
      chart.append(el("span", { class: "evaluation-move-dot", "data-ply": p.ply, "data-category": S.classif[p.ply], "aria-hidden": "true",
        style: { left: `clamp(3.5px, ${toX(p.ply) / W * 100}%, calc(100% - 3.5px))`,
          top: `clamp(3.5px, ${toY(p.cp) / H * 100}%, calc(100% - 3.5px))`,
          background: QUALITY[S.classif[p.ply]].color } }));
    }
  }
  const htmlMarker = bars
    ? el("span", { class: "evaluation-position-marker", "aria-hidden": "true",
        style: { left: (markerX / W * 100) + "%", display: markerVisible ? "" : "none" } })
    : null;
  if (htmlMarker) chart.append(htmlMarker);
  const refs = { key: graphKey, svg: chart.querySelector("svg"), marker: chart.querySelector(".eg-pos"),
    chart, htmlMarker, readout: null, lastPly };
  if (compact) {
    UI.graph.replaceChildren(el("div", { class: "panel eval-side evaluation-panel evaluation-minimal", "data-design": design, "aria-label": "Evaluation" },
      chart,
      !pts.length ? el("span", { class: "evaluation-empty" }, S.total < 1 ? "Load a game to see its evaluation" : "Waiting for analysis…") : null));
    UI.graphRefs = refs;
    updateGraphReadout(refs);
    if (restoreFocus) chart.focus({ preventScroll: true });
    return;
  }
  const readout = el("strong", { class: "evaluation-score", title: "Positive favors White; negative favors Black. M means mate." });
  refs.readout = readout;
  UI.graph.replaceChildren(el("div", { class: "panel eval-side evaluation-panel evaluation-" + design + (bars && design !== "bars" ? " evaluation-bars" : ""), "data-design": design, "aria-label": "Evaluation" },
    readout,
    el("div", { class: "evaluation-plot" }, chart,
      !pts.length ? el("span", { class: "evaluation-empty" }, S.total < 1 ? "Load a game to see its evaluation" : "Waiting for analysis…") : null)));
  UI.graphRefs = refs;
  updateGraphReadout(refs);
  if (restoreFocus) chart.focus({ preventScroll: true });
  // Time-per-move chart beneath the eval graph: the panel was just rebuilt, so this re-adds it.
  syncTimingChart();
}
// The time-per-move chart lives inside UI.graph, so both draws must agree on it: the rebuilding
// draw wipes it with the panel and re-adds it when enabled, while the retained draw keeps the
// panel and must add or remove it explicitly — otherwise toggling the setting on a retained graph
// did nothing at all (the old chart stayed, or no chart ever appeared).
function syncTimingChart() {
  const want = S.settings.showTiming && S.clocks && S.clocks.some(Boolean);
  const existing = UI.graph.querySelector(".timing-chart");
  if (want && !existing) renderTimingChart();
  else if (!want && existing) existing.remove();
}

/* ---------------- Time-per-move chart ----------------
   Draws one bar per move whose height is the seconds the player spent thinking on that move.
   Clock data comes from [%clk] PGN comments parsed by parseClocks() into S.clocks. */
function renderTimingChart() {
  const container = UI.graph;
  const existing = container.querySelector(".timing-chart");
  if (existing) existing.remove();
  // Compute seconds-per-move per side from the clock deltas.
  const moveSeconds = {}; // ply -> seconds
  const prevClock = {};
  for (let ply = 1; ply <= S.total; ply++) {
    const ck = S.clocks[ply];
    if (!ck) continue;
    const side = S.positions[ply]?.color;
    if (!side) continue;
    const parts = ck.split(":").map(Number);
    const seconds = parts.length === 3 ? parts[0] * 60 + parts[1] : parts[0] * 60 + parts[1];
    const prev = prevClock[side];
    if (prev != null) moveSeconds[ply] = Math.max(0, prev - seconds);
    prevClock[side] = seconds;
  }
  const entries = Object.entries(moveSeconds).map(([ply, secs]) => ({ ply: Number(ply), secs }));
  if (!entries.length) return;
  const maxSecs = Math.max(...entries.map((e) => e.secs));
  const W = 384, H = 60, pad = 2;
  const slots = Math.max(S.total + 1, 8);
  const toX = (p) => ((p + 0.5) / slots) * W;
  const barW = (W / slots) - pad * 2;
  // Colour by side: White = light, Black = dark, with intensity by share of max.
  const bars = entries.map((e) => {
    const side = S.positions[e.ply]?.color;
    const share = e.secs / maxSecs;
    const hue = side === "w" ? 210 : 340; // blue for White, rose for Black
    const light = 35 + share * 50;
    const x = toX(e.ply);
    const h = Math.round(share * (H - 12));
    return `<rect x="${x + pad}" y="${H - 8 - h}" width="${Math.max(2, barW)}" height="${h}" fill="hsla(${hue},70%,${light}%,0.85)" data-ply="${e.ply}" title="${e.ply}. ${e.secs.toFixed(0)}s"/>`;
  }).join("");
  const svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="display:block;margin-top:4px">${bars}</svg>`;
  const wrap = el("div", { class: "timing-chart" }, el("span", { class: "timing-label", style: { fontSize: "11px", opacity: 0.7 } }, "Time per move (s)"), el("div", { class: "timing-plot", html: svg }));
  container.append(wrap);
}
/* ---------------- Move list ---------------- */
function moveCell(ply) {
  if (ply > S.total || ply < 1) return el("span");
  const pos = S.positions[ply];
  const cls = S.classif[ply];
  const showBadge = cls && (NOTEWORTHY.has(cls) || S.settings.badgeStyle === "dot");
  const glyph = GLYPH[pos.san && /^[KQRBN]/.test(pos.san) ? pos.san[0] : "P"];
  return el("span", { class: "ml-move" + (!S.analysisMode && ply === S.idx ? " current" : ""), "data-ply": ply,
    "data-class": cls || "", onclick: () => gotoMainline(ply) },
    el("span", { class: "pc", style: { color: pos.color === "w" ? "var(--ink)" : "var(--ink-2)" } }, glyph),
    el("span", {}, pos.san),
    showBadge ? qBadge(cls) : null,
  );
}
function qBadge(k) {
  const cfg = QUALITY[k]; const st = S.settings.badgeStyle;
  if (st === "dot") return el("span", { class: "qb dot", style: { background: cfg.color }, title: categoryName(k) });
  if (st === "label") return el("span", { class: "qb label", style: { background: cfg.color } }, categoryName(k));
  // "icon" → the real SVG badge
  return el("img", { class: "qb icon", src: qIcon(k), alt: categoryName(k), title: categoryName(k), draggable: "false" });
}
// Move the .current highlight to the cell for S.idx and auto-scroll it into view, without
// touching the rest of the list. Used both after a full rebuild and on a plain step.
function highlightCurrentMove(forceScroll = false) {
  const prev = UI.movesBody.querySelector(".ml-move.current");
  const previousPly = prev?.dataset.ply;
  if (prev) prev.classList.remove("current");
  // In analysis mode no mainline cell is "current" (the original render never marked one).
  const cur = S.analysisMode ? null : UI.movesBody.querySelector('.ml-move[data-ply="' + S.idx + '"]');
  if (cur) {
    cur.classList.add("current");
    if (forceScroll || previousPly !== cur.dataset.ply) {
      const cr = cur.getBoundingClientRect(), sr = UI.movesBody.getBoundingClientRect();
      UI.movesBody.scrollTop += (cr.top - sr.top) - (UI.movesBody.clientHeight - cr.height - 14);
    }
  }
}
let _movesSig = null;
let _movesClassSig = null;
let _varSig = null;

// Move filters are presentation-only: they never modify the PGN, score, classifications or review data.
const MOVE_FILTER_CLASSES = Object.freeze({
  errors: new Set(["inacc", "mistake", "miss", "blunder"]),
  mistakes: new Set(["mistake", "miss"]),
  blunders: new Set(["blunder"]),
});
let activeMoveFilter = "all";
function moveMatchesFilter(ply, filter = activeMoveFilter) {
  if (filter === "all") return true;
  const classes = MOVE_FILTER_CLASSES[filter];
  return !!classes && classes.has(S.classif[ply]);
}
function moveFilterCount(filter) {
  if (filter === "all") return Math.max(0, S.total || 0);
  const classes = MOVE_FILTER_CLASSES[filter];
  if (!classes) return 0;
  let count = 0;
  for (let ply = 1; ply <= (S.total || 0); ply++) if (classes.has(S.classif[ply])) count++;
  return count;
}
function criticalMovePlies() {
  const classes = MOVE_FILTER_CLASSES.errors;
  const limit = Math.max(0, Math.min(S.total || 0, mainlineNavigationLimit()));
  const plies = [];
  for (let ply = 1; ply <= limit; ply++) if (classes.has(S.classif[ply])) plies.push(ply);
  return plies;
}
function renderMovesTools() {
  if (!UI.movesTools) return;
  for (const button of UI.movesTools.querySelectorAll("[data-move-filter]")) {
    const filter = button.dataset.moveFilter;
    const active = filter === activeMoveFilter;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
    const count = button.querySelector(".move-filter-count");
    if (count) count.textContent = String(moveFilterCount(filter));
  }
  const issues = criticalMovePlies();
  for (const button of UI.movesTools.querySelectorAll("[data-move-issue]")) button.disabled = issues.length === 0;
}
function setMoveFilter(filter) {
  if (filter !== "all" && !MOVE_FILTER_CLASSES[filter]) return;
  activeMoveFilter = filter;
  renderMovesTools();
  refreshMoveFilter();
}
function navigateCriticalMove(direction) {
  const issues = criticalMovePlies();
  if (!issues.length) return;
  const current = Number.isInteger(S.idx) ? S.idx : 0;
  const target = direction < 0
    ? [...issues].reverse().find(ply => ply < current) ?? issues[issues.length - 1]
    : issues.find(ply => ply > current) ?? issues[0];
  gotoMainline(target);
}
function refreshMoveFilter() {
  if (!UI.movesBody) return;
  const list = UI.movesBody.querySelector(".movelist");
  if (!list) return;
  const cells = [...list.querySelectorAll(".ml-move[data-ply]")];
  let visible = 0;
  for (const cell of cells) {
    const show = moveMatchesFilter(Number(cell.dataset.ply));
    cell.hidden = !show;
    if (show) visible++;
  }
  for (const row of list.querySelectorAll(".ml-pair")) {
    const rowCells = [...row.querySelectorAll(":scope > .ml-move[data-ply]")];
    if (rowCells.length) row.hidden = !rowCells.some(cell => !cell.hidden);
  }
  let empty = UI.movesBody.querySelector(".moves-filter-empty");
  if (activeMoveFilter !== "all" && !visible) {
    if (!empty) {
      empty = el("div", { class: "moves-filter-empty", role: "status" }, "No moves match this filter yet.");
      UI.movesBody.append(empty);
    }
    empty.hidden = false;
  } else if (empty) empty.hidden = true;
}

// The move-list design lives in the panel's data-design attribute; the stylesheet hides the
// heading/footer for the modern designs (upstream removes those nodes — this fork's fixed skeleton
// is switched by CSS instead, which keeps the count element alive for the analysis flush).
function updateMovesDesign() {
  const panel = UI.movesBody?.closest(".moves-panel");
  if (!panel) return;
  const design = panelDesign("moves", S.settings);
  if (panel.dataset.design === design) return;
  panel.dataset.design = design;
  highlightCurrentMove(true);
}
function renderMoves() {
  updateMovesDesign();
  const isExplore = S.meta?.explore === true;
  if (UI.movesTools) UI.movesTools.hidden = !!S.blank || isExplore || !!(S.analysisMode && S.variation);
  renderMovesTools();
  if (isExplore && S.variation) {
    // In explore mode, show the variation moves
    const v = S.variation;
    const ml = S.settings.mlStyle;
    // Position identity and selected move are part of the cache key.
    const varClassifSig = v.positions.slice(1).map(p => [p.fen, p.san, p.classif]);
    const sig = JSON.stringify([ml, S.settings.badgeStyle, v.idx, varClassifSig]);
    if (sig === _movesSig && UI.movesBody.firstChild) { return; }
    _movesSig = sig;
    let list;
    if (ml === "compact") {
      list = el("div", { class: "movelist ml-compact ml-scroll" });
      for (let i = 1; i < v.positions.length; i++) {
        const pos = v.positions[i];
        const cls = pos.classif; // Use variation position's own classification
        const showBadge = cls && (NOTEWORTHY.has(cls) || S.settings.badgeStyle === "dot");
        const glyph = GLYPH[pos.san && /^[KQRBN]/.test(pos.san) ? pos.san[0] : "P"];
        const cell = el("span", { class: "ml-move" + (i === v.idx ? " current" : ""), "data-ply": i, onclick: () => gotoVar(i) },
          el("span", { class: "pc", style: { color: pos.color === "w" ? "var(--ink)" : "var(--ink-2)" } }, glyph),
          el("span", {}, pos.san),
          showBadge ? qBadge(cls) : null,
        );
        list.append(cell);
      }
    } else {
      list = el("div", { class: "movelist " + (ml === "cards" ? "ml-cards" : "ml-rows") + " ml-scroll" });
      for (let i = 1; i < v.positions.length; i++) {
        const pos = v.positions[i];
        const cls = pos.classif; // Use variation position's own classification
        const showBadge = cls && (NOTEWORTHY.has(cls) || S.settings.badgeStyle === "dot");
        const glyph = GLYPH[pos.san && /^[KQRBN]/.test(pos.san) ? pos.san[0] : "P"];
        const cell = el("span", { class: "ml-move" + (i === v.idx ? " current" : ""), "data-ply": i, onclick: () => gotoVar(i) },
          el("span", { class: "pc", style: { color: pos.color === "w" ? "var(--ink)" : "var(--ink-2)" } }, glyph),
          el("span", {}, pos.san),
          showBadge ? qBadge(cls) : null,
        );
        list.append(el("div", { class: "ml-pair" }, cell));
      }
    }
    UI.movesBody.style.padding = ml === "rows" ? "0" : "var(--pad)";
    UI.movesBody.replaceChildren(list);
    UI.movesCount.textContent = "";
    UI.movesFoot.hidden = true;
    return;
  }
  const nMoves = Math.ceil(S.total / 2);
  const ml = S.settings.mlStyle;
  // Keep move cells mounted while classifications arrive. Replacing the list during analysis
  // drops the hovered element and makes its hover state flicker; only changed badges need updates.
  const sig = ml + "|" + S.settings.badgeStyle + "|" + S.total + "|" + (S.analysisMode ? 1 : 0);
  const classSig = S.classif.join("|");
  if (sig === _movesSig && UI.movesBody.firstChild) {
    if (classSig !== _movesClassSig) {
      for (const cell of UI.movesBody.querySelectorAll(".ml-move[data-ply]")) {
        const cls = S.classif[+cell.dataset.ply];
        if (cell.dataset.class === (cls || "")) continue;
        cell.dataset.class = cls || "";
        const old = cell.querySelector(".qb");
        if (old) old.remove();
        if (cls && (NOTEWORTHY.has(cls) || S.settings.badgeStyle === "dot")) cell.append(qBadge(cls));
      }
      _movesClassSig = classSig;
    }
    highlightCurrentMove(); renderVarBlocks(); refreshMoveFilter(); renderMovesTools(); return;
  }
  _movesSig = sig;
  _movesClassSig = classSig;
  _varSig = null;                      // the list is rebuilt below, so the inline variation lines must be redrawn
  let list;
  if (ml === "compact") {
    list = el("div", { class: "movelist ml-compact ml-scroll" });
    for (let n = 1; n <= nMoves; n++) list.append(el("span", { class: "ml-num" }, n + "."), moveCell(n * 2 - 1), moveCell(n * 2));
  } else {
    list = el("div", { class: "movelist " + (ml === "cards" ? "ml-cards" : "ml-rows") + " ml-scroll" });
    for (let n = 1; n <= nMoves; n++) list.append(el("div", { class: "ml-pair" }, el("span", { class: "ml-num" }, n), moveCell(n * 2 - 1), moveCell(n * 2)));
  }
  UI.movesBody.style.padding = ml === "rows" ? "0" : "var(--pad)";
  UI.movesBody.replaceChildren(list);
  // The Moves header stays clean — no "Start" placeholder and no running current-move readout.
  UI.movesCount.textContent = "";
  // Book moves are now shown in the Accuracy breakdown (expanded), no longer here in "Moves".
  UI.movesFoot.hidden = true;
  renderVarBlocks();
  refreshMoveFilter();
  renderMovesTools();
  // auto-scroll to the current move
  highlightCurrentMove(true);
}

/* ---------------- Inline variation lines (Lichess-style) ----------------
   Every line you explore is shown in the Moves list right under the mainline move it replaces,
   e.g.  4…a6 5.♞g5 d6 …, with the same classification badges as the mainline. Lines are kept in
   memory only (S.savedVars): they survive clicking back to the mainline, but are never written to
   storage, so they are gone when you close the review or load another game. */
function registerVariation() {
  const v = S.variation;
  if (!v || S.meta?.explore || v.positions.length < 2 || S.savedVars.includes(v)) return;
  // Re-playing the same first move from the same position replaces the older line.
  S.savedVars = S.savedVars.filter(o => !(o.branchIdx === v.branchIdx && o.positions[1]?.san === v.positions[1]?.san));
  S.savedVars.push(v);
}
// Click a move inside an inline variation line: enter that line at that move.
function openVar(v, idx) {
  if (S.practice) return;
  stopLineWalk();
  if (S.variation !== v) {
    S.variation = v; S.analysisMode = true; S.liveToken++;
    if (S.idx !== v.branchIdx) { S.idx = v.branchIdx; renderGraph(); }   // keep S.idx on the branch point
  }
  gotoVar(idx);
}
function varMoveEl(v, j) {
  const pos = v.positions[j];
  const cls = pos.classif;
  const showBadge = !!cls;   // variation lines are short, so every classified move gets its badge (Best, Good, Book… too)
  const isPiece = pos.san && /^[KQRBN]/.test(pos.san);
  const cur = S.analysisMode && S.variation === v && v.idx === j;
  return el("span", { class: "vm" + (cur ? " current" : ""), "data-vply": j, onclick: (e) => { e.stopPropagation(); openVar(v, j); } },
    isPiece ? el("span", { class: "pc", style: { color: pos.color === "w" ? "var(--ink)" : "var(--ink-2)" } }, GLYPH[pos.san[0]]) : null,
    el("span", {}, isPiece ? pos.san.slice(1) : pos.san),
    showBadge ? qBadge(cls) : null,
  );
}
function renderVarBlocks() {
  const root = UI.movesBody.querySelector(".movelist");
  if (!root || S.meta?.explore) return;
  registerVariation();
  const vars = S.savedVars.filter(v => v.positions.length > 1).sort((a, b) => a.branchIdx - b.branchIdx);
  const active = S.analysisMode && S.variation ? S.variation : null;
  const sig = JSON.stringify([S.settings.mlStyle, S.settings.badgeStyle, active ? vars.indexOf(active) : -1, active ? active.idx : -1,
    vars.map(v => [v.branchIdx, v.positions.slice(1).map(p => [p.san, p.classif || ""])])]);
  if (sig === _varSig) return;
  _varSig = sig;
  root.querySelectorAll(".ml-var").forEach(n => n.remove());
  if (!vars.length || S.total < 1) return;
  const compact = S.settings.mlStyle === "compact";
  const tails = new Map();
  for (const v of vars) {
    // Anchor: the mainline row (or, in compact style, the move pair) holding the move this line replaces.
    const n = Math.ceil(Math.min(v.branchIdx + 1, S.total) / 2);
    let anchor = null;
    if (compact) {
      const white = root.querySelector('.ml-move[data-ply="' + (n * 2 - 1) + '"]');
      anchor = white ? (white.nextElementSibling || white) : null;
    } else {
      anchor = root.children[n - 1] || null;
    }
    if (!anchor) continue;
    const block = el("div", { class: "ml-var" });
    for (let j = 1; j < v.positions.length; j++) {
      const ply = v.branchIdx + j;                       // 1-based ply of this variation move
      const white = v.positions[j].color === "w";
      if (white || j === 1) block.append(el("span", { class: "vn" }, Math.ceil(ply / 2) + (white ? "." : "…")));
      block.append(varMoveEl(v, j));
    }
    (tails.get(anchor) || anchor).after(block);
    tails.set(anchor, block);
  }
}

/* ---------------- Engine lines ---------------- */

// Focus and Minimal share the variation controls; Minimal moves playback into the header and adds
// the add/remove-line buttons (upstream's engine designs; "minimal" is the Modern setup's choice).
function focusedEnginePanel(content, { locked = false, playable = false } = {}) {
  const name = activeEngineName();
  const minimal = panelDesign("engine", S.settings) === "minimal";
  const count = Math.max(1, S.settings.engineLines || 1);
  const limit = ENGINE_MAX_LINES;
  const lineControl = (delta, label) => el("button", {
    type: "button", class: delta > 0 ? "engine-minimal-add" : "engine-minimal-remove",
    disabled: locked || (delta > 0 ? !playable : false),
    "aria-label": delta > 0 ? "Add another engine line" : "Remove the last engine line",
    onclick: async (e) => {
      e.currentTarget.disabled = true;
      await setEngineSetting("engineLines", Math.max(1, Math.min(limit, count + delta)));
      const target = UI.engine.querySelector(delta > 0 ? ".engine-minimal-add" : ".engine-minimal-remove")
        || UI.engine.querySelector(".engine-minimal-controls button");
      target?.focus({ preventScroll: true });
    },
  }, label);
  const play = el("button", { type: "button", class: "engine-focus-play" + (S.bestWalking ? " on" : ""),
    disabled: locked || (!playable && !S.bestWalking),
    "aria-label": S.bestWalking ? "Stop playing best moves" : "Play best moves from this position",
    onclick: () => { if (S.bestWalking) { stopBestWalk(); renderControls(); renderEngineCurrent(); } else playBestMoves(); },
  }, minimal ? (S.bestWalking ? "■" : "▶") : S.bestWalking ? "■ Stop" : "▶ Play best moves");
  const panel = el("div", { class: "panel soft-card engine-panel engine-focus" + (minimal ? " engine-minimal" : ""),
    "data-design": minimal ? "minimal" : "focus", "aria-label": "Engine" },
    el("div", { class: "panel-head engine-focus-head" }, el("h3", {}, "Engine"),
      el("span", { class: "count", title: locked ? "Engine lines are hidden during practice" : name + " · target search depth " + S.settings.engineDepth },
        locked ? "Practice" : minimal ? "Depth " + S.settings.engineDepth : engineHeaderText()),
      minimal ? play : null),
    el("div", { class: "panel-body engine-body" }, content,
      minimal ? el("div", { class: "engine-minimal-controls" },
        count > 1 ? lineControl(-1, "− Remove line") : null,
        count < limit ? lineControl(1, "+ Add line") : null) : null),
    minimal ? null : el("div", { class: "engine-focus-foot" }, play));
  UI.engine.replaceChildren(panel);
  fitEnginePanel();
}
// While solving a practice position, the engine lines would give the answer away → hide them.
function renderEnginePractice() {
  UI.engineRenderKey = null;                 // whatever the normal panel rendered is no longer shown
  if (panelDesign("engine", S.settings) !== "original") {
    focusedEnginePanel(el("div", { class: "engine-empty", role: "status" },
      "Find a stronger move — engine lines are hidden until you solve it."), { locked: true });
    return;
  }
  UI.engine.replaceChildren(el("div", { class: "panel soft-card engine-panel" },
    el("div", { class: "panel-head" }, el("h3", {}, "Engine"), el("span", { class: "count" }, "Practice")),
    el("div", { class: "panel-body engine-body" },
      el("div", { class: "engine-empty" }, "Find a stronger move — engine lines are hidden until you solve it.")),
  ));
}
// Choose the source of the engine lines for the shown position and draw the panel.
function renderEngineCurrent() {
  // Hide the engine lines for the whole practice flow, not just the solve: while rolling/skipping to
  // the next mistake (or replaying the demo) the lines would briefly flash the answer for the upcoming
  // position. They only reappear once practice is fully finished/exited.
  if (S.practice && (S.practice.solving || S.practice.rolling || S.practice.demoing)) { renderEnginePractice(); return; }
  if (S.analysisMode && S.variation) {
    const b = activePos().best;
    renderEngine(b ? b.lines : null);
  } else {
    const b = S.bests[S.idx];
    let lines = b ? b.lines : null;
    // The batch only stored the single best line. If the user wants more, show the richer set we
    // searched on demand for THIS position (requestPanelLines) or already have cached for it, then
    // ensure that search is running.
    const panelReady = !!(S._panelCache && S._panelCache.idx === S.idx && S._panelCache.lines);
    const extra = panelReady ? S._panelCache.lines : panelCachedLines(S.idx, S.settings.engineLines);
    if (extra && (!lines || extra.length > lines.length)) lines = extra;
    // While the richer search for THIS position is still pending, keep the previous render's extra
    // lines on screen so the panel doesn't shrink to one line then grow back on every move.
    const padFromCache = S.settings.engineLines > 1 && !panelReady && !!lines && lines.length < S.settings.engineLines;
    renderEngine(lines, padFromCache);
    requestPanelLines();
    // Side-by-side engine comparison: display-only, never scoring evidence.
    requestEngineComparison();
  }
}
// Live, on-demand search of the position you're viewing on the mainline, to fill the extra engine-
// panel candidate lines beyond the single line the batch stored. Cheap: it only runs for the
// position currently shown, is cancelled when you navigate away, and no-ops when 1 line is enough.
// The extra candidate lines exist only to be displayed - they are not scoring evidence - so they are
// cached by exact context (position + move history + effective build + search settings + line count)
// and a request that is already running is shared instead of searched twice. Bounded, because a long
// game only revisits a handful of positions (upstream fdeda4b8 + 0c0328f8).
const PANEL_CACHE_MAX = 16;
const panelLineCache = new Map();
const panelPending = new Map();
function panelContextKey(i, want) {
  const node = S.positions[i];
  return JSON.stringify([node?.fen || "", searchHistory(S.positions, i), want,
    S.activeEngineBuild || S.settings.enginePath, S.settings.engineDepth, S.settings.engineHash, S.settings.engineSkill]);
}
function panelCachedLines(i, want) {
  const entry = panelLineCache.get(panelContextKey(i, want));
  return entry ? entry.lines : null;
}
function rememberPanelLines(i, want, lines) {
  if (!lines) return;
  const key = panelContextKey(i, want);
  panelLineCache.delete(key);                        // re-insert so the newest use is last
  panelLineCache.set(key, { lines });
  while (panelLineCache.size > PANEL_CACHE_MAX) panelLineCache.delete(panelLineCache.keys().next().value);
}
async function requestPanelLines() {
  if (S.analyzing || S.analysisMode) return;          // not during the batch, not in variation mode
  schedulePanelPrecalculation();                      // warming the rest of the game keeps the panel instant
  const want = S.settings.engineLines;
  if (!want || want <= 1) return;                     // user only wants the single line
  const i = S.idx;
  const stored = S.bests[i];
  if (!stored || !stored.lines) return;               // position not analysed yet
  if (stored.lines.length >= want) return;            // batch already has enough (old saved games)
  if (S._panelCache && S._panelCache.idx === i && S._panelCache.lines.length >= want) return; // on screen
  const fen = S.positions[i].fen;
  if (terminalScore(fen)) return;
  // Already searched for this exact context: show it instead of searching it again.
  const cached = panelCachedLines(i, want);
  if (cached && cached.length >= want) { S._panelCache = { idx: i, fen, lines: cached }; renderEngineCurrent(); return; }
  const key = panelContextKey(i, want);
  const generation = S.liveEngineGeneration;
  let pending = panelPending.get(key);
  if (!pending) {
    pending = (async () => {
      pauseBackgroundAnalysis();   // the on-demand search owns the engine from here; the job yields
      const eng = await ensureLiveEngine();
      eng.cancelPending(); eng.stop();
      return (await eng.analyse(fen, S.settings.engineDepth, want)).lines;
    })();
    panelPending.set(key, pending);
    pending.catch(() => {}).finally(() => { if (panelPending.get(key) === pending) panelPending.delete(key); });
  }
  let lines = null;
  try { lines = await pending; } catch { return; }
  rememberPanelLines(i, want, lines);
  // Only show it if we are still on the position that asked for it, on the same engine.
  if (generation !== S.liveEngineGeneration || S.idx !== i || S.analysisMode || activePos().fen !== fen) return;
  S._panelCache = { idx: i, fen, lines };
  renderEngineCurrent();
}

/* ---------------- Side-by-side engine comparison ----------------
   Runs the current position through additional engine builds purely for display — never scoring
   evidence. Results are cached per position context so re-navigating is instant. Each comparison
   engine is created on demand and terminated after use, so it never holds the engine pool or
   blocks the scored review batch. */
const COMPARISON_CACHE_MAX = 12;
const comparisonCache = new Map();
const comparisonPending = new Map();
// At most one comparison search at a time (see requestEngineComparison).
let comparisonRunning = false;
function comparisonContextKey(i, builds) {
  const node = S.positions[i];
  return JSON.stringify([node?.fen || "", searchHistory(S.positions, i), builds.join(","),
    S.activeEngineBuild || S.settings.enginePath, S.settings.engineDepth]);
}
function comparisonCached(i, builds) {
  const entry = comparisonCache.get(comparisonContextKey(i, builds));
  return entry ? entry.results : null;
}
function rememberComparison(i, builds, results) {
  if (!results) return;
  const key = comparisonContextKey(i, builds);
  comparisonCache.delete(key);
  comparisonCache.set(key, { results });
  while (comparisonCache.size > COMPARISON_CACHE_MAX) comparisonCache.delete(comparisonCache.keys().next().value);
}
async function requestEngineComparison() {
  if (S.analyzing || S.analysisMode) return;
  const builds = (S.settings.comparisonBuilds || []).filter(isComparableBuild);
  if (!builds.length) return;
  const i = S.idx;
  const stored = S.bests[i];
  if (!stored || !stored.lines) return;
  const fen = S.positions[i].fen;
  if (terminalScore(fen)) return;
  const cached = comparisonCached(i, builds);
  if (cached) {
    // Already painted for this position: re-rendering here would call renderEngineCurrent →
    // requestEngineComparison → this branch again, forever (a synchronous stack overflow).
    if (S.engineComparison === cached && S.engineComparisonIdx === i) return;
    S.engineComparison = cached; S.engineComparisonIdx = i; S.engineComparisonPending = false;
    renderEngineCurrent(); return;
  }
  // One comparison job at a time: walking through positions must never stack searches from
  // other engine builds (each one is a real, sometimes slow, analysis).
  if (comparisonRunning) return;
  const key = comparisonContextKey(i, builds);
  comparisonRunning = true;
  S.engineComparisonPending = true;
  // Safe to repaint here: the guard above makes the re-entrant request return immediately.
  renderEngineCurrent();
  let pending = comparisonPending.get(key);
  if (!pending) {
    pending = (async () => {
      const results = await compareEngines(fen, searchHistory(S.positions, i), builds, S.settings);
      // Attach display names
      results.forEach(r => { r.name = ENGINE_NAME[r.build] || r.build; });
      rememberComparison(i, builds, results);
      return results;
    })();
    comparisonPending.set(key, pending);
    pending.catch(() => {}).finally(() => { if (comparisonPending.get(key) === pending) comparisonPending.delete(key); });
  }
  let results = null;
  try { results = await pending; } catch { return; } finally { comparisonRunning = false; }
  // Only show it if we are still on the same position; otherwise the position in view now asks
  // again (one job, so the next search starts only after this one finished).
  if (S.idx !== i || S.analysisMode || activePos().fen !== fen) {
    S.engineComparisonPending = false;
    requestEngineComparison();
    return;
  }
  if (S.engineComparison === results && S.engineComparisonIdx === i) return;
  S.engineComparison = results;
  S.engineComparisonIdx = i;
  S.engineComparisonPending = false;
  renderEngineCurrent();
}

/* ---------------- Background panel pre-calculation (ported from upstream) ----------------
   After a review finishes, one extra engine keeps warming the extra engine-panel candidate lines
   for every position, starting with the one in view, so navigating finds its lines already cached.
   A warmed root that also satisfies the annotation rules (exact, one depth, legal distinct PVs) is
   stored as that position's annotation search, so the Great/Brilliant pass can use it without
   another search. The job yields to everything that owns the engine or the screen: any pointer /
   key / wheel interaction, a hidden tab, a running review or live search, practice, a line walk or
   an on-demand panel search interrupts it, and an interrupted search is thrown away (a partial
   search can never become evidence) and retried after the interaction settles. It only ever writes
   panel display lines and annotationSearch - never the scored best/played pair. */
let panelWarmJob = null;
let backgroundActivityBound = false, backgroundInteractionAt = 0;
function pauseBackgroundAnalysis() {
  backgroundInteractionAt = Date.now();
  const job = panelWarmJob;
  if (job?.pending) {
    job.interrupted = true;
    job.engine?.cancelPending(); job.engine?.stop();
  }
}
function bindBackgroundAnalysisActivity() {
  if (backgroundActivityBound) return;
  backgroundActivityBound = true;
  for (const type of ["pointerdown", "keydown", "wheel"]) document.addEventListener(type, pauseBackgroundAnalysis, { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => { if (document.hidden) pauseBackgroundAnalysis(); });
}
function waitForBackgroundAnalysis(job, delay) {
  return new Promise((resolve) => {
    job.resume = resolve;
    job.timer = setTimeout(() => { job.resume = null; resolve(!job.cancelled); }, delay);
  });
}
// Anything that owns the engine or the screen right now beats a warm-up search.
function backgroundAnalysisBusy() {
  return document.hidden || S.analysisMode || !!S.practice || !!S.bestWalking || !!S.lineWalking
    || profileOwnsBoard() || panelPending.size > 0 || !!S.liveEngine?.current || Date.now() - backgroundInteractionAt < 500;
}
// Store a warmed search as annotation evidence when it passes the very validation the on-demand
// key-move pass uses; the scored pair is never touched. If that changes a move's category, repaint
// and re-save exactly like a finished key-move search would.
function rememberAnnotationSearch(i, key, count, result) {
  if (count < 2 || key !== panelContextKey(i, count)) return false;
  const root = S.bests[i];
  if (!root || i >= S.total) return false;   // the final position decides no move
  const search = annotationSearchFor(i, result, count);
  if (!search) {
    dbg("warm annotation rejected", i, "lines", (result?.lines || []).map((l) => [l.multipv, l.depth, l.bound, l.score?.cp]));
    return false;
  }
  root.annotationSearch = search;
  if (S.analysisMode || !["best", "excellent", "great", "brilliant"].includes(S.classif?.[i + 1])) return true;
  const before = JSON.stringify(S.classif);
  computeDerived();
  if (before !== JSON.stringify(S.classif)) {
    paintBoard(); renderBestArrow(); renderReview(); renderStats(); renderGraph(); renderMoves();
    saveToLibrary();
  }
  return true;
}
// The count a warm search produces: the panel's candidate count and the review's own multi-line
// count both come from it, and its results serve either purpose.
function panelPrecalcCount() {
  return Math.max(S.settings.engineLines || 1, S.settings.classifyLines || 1);
}
function stopPanelPrecalculation() {
  if (!panelWarmJob) return;
  panelWarmJob.cancelled = true;
  clearTimeout(panelWarmJob.timer);
  panelWarmJob.resume?.(false);
  panelWarmJob.engine?.terminate();
  panelWarmJob = null;
}
function schedulePanelPrecalculation() {
  const count = panelPrecalcCount();
  // A single line everywhere means there is nothing display-only to warm: the panel needs no
  // candidates, and the review's own key-move pass already covers the categories.
  if (!S.pgn || S.analyzing || S.analysisError || count <= 1) return;
  const context = JSON.stringify([S.batchGen, S.pgn, panelContextKey(0, count), count, S.settings.classifyLines]);
  if (panelWarmJob?.context === context) return;
  stopPanelPrecalculation();
  const job = { context, cancelled: false, engine: null, idx: null, pending: null, interrupted: false, dirty: false };
  panelWarmJob = job;
  const positions = S.positions;
  // Let the foreground settle first: a fresh review or a navigation must not race the warm-up.
  job.timer = setTimeout(() => { job.promise = (async () => {
    try {
      dbg("warm job started", count);
      if (!await waitForBackgroundAnalysis(job, 500)) return;
      // The position in view first, then the rest in game order.
      const order = [S.idx, ...positions.map((_, i) => i).filter((i) => i !== S.idx)];
      for (let cursor = 0; cursor < order.length; cursor++) {
        const i = order[cursor];
        if (job.cancelled || S.positions !== positions || S.analyzing) return;
        if (!S.bests[i]?.lines || terminalScore(positions[i].fen, i)) continue;
        const key = panelContextKey(i, count);
        const cached = panelCachedLines(i, count);
        if (cached?.length >= count || S.bests[i].lines.length >= count) continue;
        // The review's own key-move search may already be exactly the multi-line search this
        // position wants; reuse it instead of searching the same root twice.
        const extra = S.bests[i].annotationSearch;
        if (extra?.count >= count && extra.key === engineContextKey(positions[i].fen, searchHistory(positions, i))) {
          rememberPanelLines(i, count, extra.result.lines);
          continue;
        }
        while (backgroundAnalysisBusy()) { if (!await waitForBackgroundAnalysis(job, 500)) return; }
        // One worker regardless of the foreground pool size, with a small hash: the warm-up must
        // never starve a review or the live board for CPU.
        if (!job.engine) job.engine = await createEngine({ Hash: 16, "Skill Level": S.settings.engineSkill });
        if (job.cancelled) { job.engine.terminate(); return; }
        while (backgroundAnalysisBusy()) { if (!await waitForBackgroundAnalysis(job, 500)) return; }
        job.idx = i;
        job.interrupted = false;
        const started = Date.now();
        job.pending = job.engine.analyse(positions[i].fen, S.settings.engineDepth, count, searchHistory(positions, i));
        const result = await job.pending;
        if (job.cancelled || S.positions !== positions || panelContextKey(i, count) !== key) return;
        job.idx = null; job.pending = null;
        if (job.interrupted) {
          // An interrupted search cannot certify a category or leave a partial result in the cache.
          if (!await waitForBackgroundAnalysis(job, 500)) return;
          cursor--; continue;
        }
        rememberPanelLines(i, count, result.lines);
        job.dirty = rememberAnnotationSearch(i, key, count, result) || job.dirty;
        if (!S.analysisMode && S.idx === i) {
          S._panelCache = { idx: i, fen: positions[i].fen, lines: result.lines };
          renderEngineCurrent();
        }
        // Leave the engine idle about three times as long as the search took (~25% of one core).
        if (!await waitForBackgroundAnalysis(job, Math.max(250, (Date.now() - started) * 3))) return;
      }
    } catch (error) { dbg("background warm-up stopped:", error); /* a foreground navigation can retry the rest */ }
    finally {
      job.engine?.terminate(); job.engine = null; job.idx = null; job.pending = null;
      if (job.dirty && !job.cancelled && S.positions === positions) saveToLibrary();
    }
  })(); }, 0);
}
const ENGINE_NAME = { nnue: "Stockfish 18 NNUE", sf19full: "Stockfish 19 Full", sf19lite: "Stockfish 19 Lite", native19: "Stockfish 19 (Native)" };
// Keep all candidate lines and the action visible. Only the bottom edge moves, including
// when narrowing a custom panel wraps its heading/button or extra lines are selected.
function fitEnginePanel() {
  const mod = UI.engine?.closest('.mod');
  const head = UI.engine?.querySelector('.panel-head');
  const body = UI.engine?.querySelector('.engine-body');
  if (!mod || !head || !body) return;
  // The reference composition and the responsive grid own the module height; only the free canvas
  // grows the engine panel so its candidate lines and the action stay visible.
  if (!isCustomLayout()) { mod.style.minHeight = ""; return; }
  const scale = panelScale(S.layout.engine);
  // Measurements arrive in screen pixels (the panel's content is scaled); convert them back to the
  // canvas's own pixels so a scaled panel keeps its proportions when it grows.
  const need = Math.ceil(((head.getBoundingClientRect().height / scale) + body.scrollHeight + 4) * scale / GRID) * GRID;
  const height = Math.max(Math.ceil(DEFAULT_LAYOUT.engine.h * scale / GRID) * GRID, need);
  mod.style.minHeight = height + "px";
  if (S.layout.engine) {
    S.layout.engine.h = Math.max(S.layout.engine.h, height);
    mod.style.height = S.layout.engine.h + "px";
    growCanvas();
  }
}
function renderEngine(lines, padFromCache = false) {
  const curFen = activePos().fen;
  // The engine panel's design (lib/panel-designs.js): "original" is the classic panel, "minimal"
  // (the Modern setup) shrinks each candidate to one line with the controls in the header.
  const design = panelDesign("engine", S.settings), focus = design !== "original";
  const want = Math.max(1, S.settings.engineLines || 1);
  // The last full set of real lines we rendered, kept (with the fen they were computed for, so the
  // SAN stays correct) to fill slots that the new position hasn't searched yet — and to hold the
  // panel steady while the engine re-computes (lines === null, e.g. "Play best moves from here").
  const cached = S._lastEngineLines?.fen === curFen ? S._lastEngineLines : null;
  // The panel is rebuilt on every navigation and every analysis flush, but its content only depends
  // on the lines for the shown position and a few labels - so an unchanged panel is left mounted
  // (upstream 852839b4 keeps unchanged engine panels for the same reason). The display-only extras
  // are part of the key too: a comparison result or a motif that arrives after the lines were
  // rendered must repaint the panel, and leaving them out froze those rows out of the panel.
  const compPending = !S.analysisMode && !!S.engineComparisonPending;
  const compKey = !S.analysisMode && S.engineComparisonIdx === S.idx && S.engineComparison
    ? S.engineComparison.map((r) => r.build + ":" + (r.error ? "!" : scoreText(r.score) + (r.bestmove || ""))).join("|")
    : (compPending ? "…" : "");
  const motifKey = !S.analysisMode && S.motifs ? (S.motifs[S.idx] || []).map((m) => m.type).join(",") : "";
  const renderKey = JSON.stringify([design, curFen, lines, padFromCache, want, S.settings.engineDepth,
    activeEngineName(), S.bestWalking, S.liveError || null, compKey, motifKey]);
  if (UI.engineRenderKey === renderKey && UI.engine.firstChild?.isConnected) return;
  UI.engineRenderKey = renderKey;
  let body;
  if (S.analysisMode && S.liveError) {
    body = el("div", { class: "engine-empty" }, S.liveError);
  } else if (lines && !lines.length) {
    S._lastEngineLines = null; // final position: nothing worth keeping
    body = el("div", { class: "engine-empty" }, "Final position.");
  } else if (!lines && !cached) {
    body = el("div", { class: "engine-empty" }, "Analyzing …");
  } else {
    // Build up to `want` slots. Each slot carries its OWN fen: new lines use the current position,
    // any slot the new search hasn't filled yet falls back to the previous render's line for that
    // slot — so the second line stays visible until the new one lands and the panel never resizes.
    const cur = lines || [];
    const useCache = padFromCache || !lines; // null lines → keep the whole previous set on screen
    const slots = [];
    for (let i = 0; i < want; i++) {
      if (cur[i]) slots.push({ l: cur[i], fen: curFen });
      else if (useCache && cached && cached.lines[i]) slots.push({ l: cached.lines[i], fen: cached.fen });
      else slots.push(null); // no line for this slot (e.g. a forced move) → keep a blank row so the panel height never changes
    }
    // Only overwrite the cache with a complete fresh set, so partial (single-line) batch renders
    // don't wipe the previous second line we still want to show.
    if (cur.length >= want) S._lastEngineLines = { lines: cur, fen: curFen };
    body = el("div", {},
      ...slots.map((slot, index) => {
        // Empty slot (a forced move with no second line, etc.) → a blank row of the same height so
        // the panel keeps the size of `want` lines and never resizes between moves.
        if (!slot) return focus ? el("div", { class: "engine-focus-pending", role: "status" },
          padFromCache ? "Finding another line…" : "No other candidate")
          : el("div", { class: "engine-line" }, el("span", { class: "ev" }, " "), el("span", { class: "moves" }, " "));
        const { l, fen } = slot;
        const wr = whiteRel(l.score, fen); const cp = scoreToCp(wr);
        const evTxt = wr.mate != null ? evalText(wr) : (cp >= 0 ? "+" : "") + (cp / 100).toFixed(2);
        const toks = uciLineToSan(fen, (l.pv || "").split(/\s+/).filter(Boolean), 6);
        if (focus) {
          // Score on the left, notation on the right (upstream's focus rows). Click a row → play the
          // whole line out as a variation, like the classic rows.
          const moves = [...toks];
          if (moves.length && fen.split(" ")[1] === "b") moves[0] = fen.split(" ")[5] + "… " + moves[0];
          const evaluation = wr.mate != null ? `${cp >= 0 ? "White" : "Black"} can force mate in ${Math.abs(wr.mate)}`
            : cp === 0 ? "Equal position" : `${cp > 0 ? "White" : "Black"} has an advantage of ${Math.abs(cp / 100).toFixed(2)} pawns`;
          return el("button", { type: "button", class: "engine-focus-candidate", disabled: !moves.length,
            "aria-label": `${index === 0 ? "Best line" : "Alternative " + (index + 1)}: ${moves.join(" ")}. ${evaluation}. Explore variation.`,
            onclick: () => playLine(l.pv) },
            el("span", { class: "ev engine-focus-eval " + (cp >= 0 ? "pos" : "neg") }, evTxt),
            el("span", { class: "moves engine-focus-variation" }, ...moves.flatMap((move, i) => {
              const number = move.match(/^\d+[.…]\s*/)?.[0] || "";
              return [el("span", { class: "engine-focus-token" },
                number ? el("span", { class: "engine-focus-number" }, number) : null,
                el(i === 0 ? "strong" : "span", {}, move.slice(number.length))), " "];
            })));
        }
        // Click a line → play the whole line out as a variation (analysis mode).
        return el("div", { class: "engine-line clickable", onclick: () => playLine(l.pv) },
          el("span", { class: "ev " + (cp >= 0 ? "pos" : "neg") }, evTxt),
          el("span", { class: "moves" }, ...toks.map((t) => /^\d/.test(t) ? el("b", {}, t + " ") : el("span", {}, t + " "))),
        );
      }),
    );
  }
  // "Play best moves from here": re-analyzes each position and plays the engine's actual best
  // move until mate/draw (or until the user takes over). Not a fixed line — so the moves are
  // always the genuine best, unlike an engine line's (unreliable) tail.
  if (focus) {
    const playable = !S.liveError && lines?.length !== 0
      && !!(lines?.some((line) => line.pv?.trim()) || cached?.lines?.some((line) => line.pv?.trim()));
    focusedEnginePanel(el("div", { class: "engine-candidates" }, body), { playable });
    return;
  }
  const bestWalkBtn = el("button", {
    type: "button", class: "engine-bestwalk" + (S.bestWalking ? " on" : ""),
    title: S.bestWalking ? "Stop playing best moves" : "Play the engine's best move from each position, re-analysing as it goes, until the game ends or you take over",
    "aria-label": S.bestWalking ? "Stop playing best moves" : "Play best moves from this position",
    onclick: () => { if (S.bestWalking) { stopBestWalk(); renderControls(); renderEngineCurrent(); } else playBestMoves(); },
  }, S.bestWalking ? "■ Stop" : "▶ Play best moves");
  // Side-by-side comparison: other engines' scores for the same position, display-only.
  const compCells = !S.analysisMode && S.engineComparison && S.engineComparisonIdx === S.idx && S.engineComparison.length
    ? S.engineComparison.map((r) => {
        const val = r.error ? "⚠" : scoreText(r.score);
        const mv = r.error ? "" : (r.bestmove ? " " + r.bestmove : "");
        return el("span", { class: "engine-comp-cell",
          title: r.error ? (r.name + ": " + r.error) : (r.name + ": " + val + (mv ? " → " + r.bestmove : "")) },
          val + mv);
      })
    : null;
  // While the comparison search runs, say so instead of showing an empty space (it can take a while
  // on a depth-22 build, and a silent gap reads as "the feature is broken").
  const comp = compCells ? el("div", { class: "engine-comparison" },
    el("div", { class: "engine-comp-head" }, el("span", { class: "engine-comp-lbl" }, "Compare")),
    ...compCells)
    : (!S.analysisMode && S.engineComparisonPending ? el("div", { class: "engine-comparison" },
      el("div", { class: "engine-comp-head" }, el("span", { class: "engine-comp-lbl" }, "Compare")),
      el("span", { class: "engine-comp-cell engine-comp-wait" }, "checking…")) : null);
  // Tactical motifs for the current position: forks, pins, skewers, etc. Display-only.
  const motifs = !S.analysisMode && S.motifs && S.motifs[S.idx] && S.motifs[S.idx].length
    ? el("div", { class: "engine-motifs" },
      el("div", { class: "engine-motifs-head" }, el("span", { class: "engine-motifs-lbl" }, "Tactics")),
      ...S.motifs[S.idx].map((m) => el("span", { class: "engine-motif",
        title: m.description || m.type,
        "data-type": m.type },
        el("b", {}, m.type.charAt(0).toUpperCase() + m.type.slice(1)))))
    : null;
  UI.engine.replaceChildren(el("div", { class: "panel soft-card engine-panel" },
    el("div", { class: "panel-head" }, el("h3", {}, "Engine"),
      el("span", { class: "count", title: `${activeEngineName()} · target search depth ${S.settings.engineDepth}` }, engineHeaderText()),
      bestWalkBtn),
    el("div", { class: "panel-body engine-body" }, el("div", { class: "engine-candidates" }, body), comp, motifs),
  ));
  fitEnginePanel();
}

/* ---------------- Topbar meta ---------------- */
function metaChips() {
  const isExplore = S.meta?.explore === true;
  if (isExplore) {
    return [el("span", { class: "meta-chip" }, el("b", {}, "Explore"))];
  }
  if (S.meta?.live === true) {
    const res = (S.meta.result || S.players?.[S.meSide]?.result || "").trim();
    const label = !S.meta.liveOver ? "Live"
      : res === "1-0" ? "White wins"
      : res === "0-1" ? "Black wins"
      : res.includes("1/2") ? "Draw"
      : "Finished";
    return [el("span", { class: "meta-chip" }, el("b", {}, label))];
  }
  const res = S.players[S.meSide].result;
  let outcome = "Result unknown";
  if (res === "1-0") outcome = S.meSide === "w" ? "Victory" : "Loss";
  else if (res === "0-1") outcome = S.meSide === "b" ? "Victory" : "Loss";
  else if (res && res.includes("1/2")) outcome = "Draw";
  const tcRaw = S.meta.timeClass || S.headers.TimeControl || "";
  const tc = tcRaw ? tcRaw.charAt(0).toUpperCase() + tcRaw.slice(1) : "";
  const date = S.headers.UTCDate || S.headers.Date || "";
  const chips = [el("span", { class: "meta-chip" }, el("b", {}, outcome))];
  if (tc) chips.push(el("span", { class: "meta-dot" }), el("span", { class: "meta-chip" }, icon("bolt"), el("b", {}, tc)));
  if (date) chips.push(el("span", { class: "meta-dot" }), el("span", { class: "meta-chip" }, el("b", {}, date.replace(/\./g, "-"))));
  return chips;
}

/* ---------------- Settings ---------------- */
// A setting label. If `info` is given, hovering it shows the same explanation tooltip as the
// accuracy panel (with a subtle dotted underline to hint it's there).
function setLabel(label, info) {
  const props = { class: "set-lbl" + (info ? " has-info" : "") };
  if (info) {
    props.onmouseenter = (e) => showInfoTip(e.currentTarget, label, info);
    props.onmouseleave = hideQTip;
  }
  return el("span", props, label);
}
// Collapsible settings section. Open/closed is remembered per title in S.setOpen (default open).
function section(title, ...children) {
  const kids = children.filter(Boolean);
  if (S.setOpen[title] == null) S.setOpen[title] = false; // default closed for a cleaner overview
  const open = S.setOpen[title];
  const head = el("button", {
    class: "set-sect-head" + (open ? " open" : ""),
    "aria-expanded": open ? "true" : "false",
    onclick: () => { S.setOpen[title] = !S.setOpen[title]; renderSettings(); },
  }, el("span", {}, title), icon("chevron"));
  const body = el("div", { class: "set-sect-body" }, ...kids);
  return el("div", { class: "set-section" + (open ? " open" : "") }, head, body);
}
function seg(label, key, options, info, labelOf = null) {
  return el("div", { class: "set-row" },
    setLabel(label, info),
    el("div", { class: "set-seg" },
      ...options.map((o) => el("button", { class: S.settings[key] === o ? "on" : "", onclick: () => setSetting(key, o) }, labelOf ? labelOf(o) : o))),
  );
}
// Generic slider. opts: { fmt(v)→text, onChange(v) }. Updates + saves live
// without rebuilding the whole panel (so you can drag smoothly without losing the slider).
function slider(label, key, min, max, step, opts = {}) {
  const fmt = opts.fmt || ((v) => v.toFixed(2));
  const out = el("b", {}, fmt(+S.settings[key]));
  return el("div", { class: "set-ctrl" },
    el("div", { class: "set-ctrl-top" }, setLabel(label, opts.info), out),
    el("input", {
      type: "range", min, max, step, value: S.settings[key],
      oninput: (e) => {
        const v = +e.target.value;
        out.textContent = fmt(v);
        S.settings[key] = v;
        browserAPI.storage.local.set({ settings: settingsForStorage() });
        opts.onChange?.(v);
      },
    }),
  );
}
function pieceGrid() {
  return el("div", { class: "set-row" },
    el("span", { class: "set-lbl" }, "Pieces"),
    el("div", { class: "set-pieces" },
      ...PIECE_STYLES.map((o) => el("button", { class: S.settings.pieceStyle === o ? "on" : "", onclick: () => setSetting("pieceStyle", o) }, PIECE_STYLE_LABEL[o] || o))),
  );
}
function colorChips(label, key, entries) {
  return el("div", { class: "set-row" + (key === "accent" ? " accent-row" : "") },
    label ? el("span", { class: "set-lbl" }, label) : null,
    el("div", { class: "set-chips" },
      ...entries.map((e) => { const chip = el("button", { class: "set-chip" + (S.settings[key] === e.value ? " on" : ""), title: e.title || e.value, onclick: e.onClick || (() => setSetting(key, e.value)) }); e.render(chip); return chip; })),
  );
}
let _accentPickCleanup = null;
function openAccentColorPicker(anchor) {
  if (_accentPickCleanup) _accentPickCleanup();
  S.settings.accent = "custom";
  applySettings();
  anchor.parentElement.querySelectorAll(".set-chip").forEach((chip) => chip.classList.toggle("on", chip === anchor));
  const picker = buildColorPicker(S.settings.accentCustom || DEFAULT_SETTINGS.accentCustom,
    (hex) => { S.settings.accentCustom = hex; anchor.style.background = hex; applySettings(); },
    (hex) => { S.settings.accentCustom = hex; anchor.style.background = hex;
      browserAPI.storage.local.set({ settings: settingsForStorage() }); },
  );
  const pop = el("div", { class: "board-cpick" },
    el("div", { class: "cpick-title" }, "Custom accent"), picker.el);
  document.body.append(pop);
  const r = anchor.getBoundingClientRect(), pr = pop.getBoundingClientRect();
  pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pr.width - 8)) + "px";
  pop.style.top = Math.max(8, r.bottom + pr.height + 6 > innerHeight ? r.top - pr.height - 6 : r.bottom + 6) + "px";
  const onDown = (e) => { if (!pop.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const close = () => {
    document.removeEventListener("pointerdown", onDown);
    document.removeEventListener("keydown", onKey);
    pop.remove(); _accentPickCleanup = null;
    browserAPI.storage.local.set({ settings: settingsForStorage() });
  };
  setTimeout(() => document.addEventListener("pointerdown", onDown), 0);
  document.addEventListener("keydown", onKey);
  _accentPickCleanup = close;
}
// Current custom board colours [light, dark] (with sane fallbacks).
function customBoardColors() {
  return [S.settings.boardCustomLight || "#e6e1d4", S.settings.boardCustomDark || "#7d6b58"];
}
// --- colour maths (hex ↔ HSV) for the in-app picker ---
const _clamp01 = (x) => Math.max(0, Math.min(1, x));
function hexToRgb(hex) {
  let h = String(hex || "").replace("#", "").trim();
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16) || 0;
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function rgbToHex(r, g, b) {
  const t = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return "#" + t(r) + t(g) + t(b);
}
function accentFromHex(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex || "")) hex = DEFAULT_SETTINGS.accentCustom;
  const { r, g, b } = hexToRgb(hex);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return { accent: hex, strong: rgbToHex(r * .82, g * .82, b * .82),
    ink: luminance > .58 ? "#11111a" : "#ffffff" };
}
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = h * 60; if (h < 0) h += 360;
  }
  return { h, s: mx ? d / mx : 0, v: mx };
}
function hsvToRgb(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; } else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; } else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}
const hexToHsv = (hex) => { const { r, g, b } = hexToRgb(hex); return rgbToHsv(r, g, b); };
const hsvToHex = (h, s, v) => { const { r, g, b } = hsvToRgb(h, s, v); return rgbToHex(r, g, b); };

// A themed HSV colour picker (saturation/value square + hue slider + hex input). onLive fires
// continuously while dragging; onCommit fires when a drag/edit settles. Returns { el, setHex }.
function buildColorPicker(initialHex, onLive, onCommit) {
  let { h, s, v } = hexToHsv(initialHex);
  const sv = el("div", { class: "cpick-sv" }), svThumb = el("div", { class: "cpick-sv-thumb" });
  sv.append(svThumb);
  const hue = el("div", { class: "cpick-hue" }), hueThumb = el("div", { class: "cpick-hue-thumb" });
  hue.append(hueThumb);
  const hex = el("input", { class: "cpick-hexin mono", type: "text", spellcheck: "false", maxlength: "7" });
  const render = () => {
    const cur = hsvToHex(h, s, v);
    sv.style.backgroundColor = `hsl(${h} 100% 50%)`;
    svThumb.style.left = (s * 100) + "%";
    svThumb.style.top = ((1 - v) * 100) + "%";
    svThumb.style.background = cur;
    hueThumb.style.left = (h / 360 * 100) + "%";
    if (document.activeElement !== hex) hex.value = cur.toUpperCase();
  };
  const live = () => { render(); onLive(hsvToHex(h, s, v)); };
  const drag = (elm, onPos) => {
    const at = (e) => { const r = elm.getBoundingClientRect(); onPos(_clamp01((e.clientX - r.left) / r.width), _clamp01((e.clientY - r.top) / r.height)); live(); };
    elm.addEventListener("pointerdown", (e) => {
      e.preventDefault(); try { elm.setPointerCapture(e.pointerId); } catch {} at(e);
      const mv = (ev) => at(ev);
      const up = (ev) => { elm.removeEventListener("pointermove", mv); elm.removeEventListener("pointerup", up); try { elm.releasePointerCapture(ev.pointerId); } catch {} onCommit(hsvToHex(h, s, v)); };
      elm.addEventListener("pointermove", mv); elm.addEventListener("pointerup", up);
    });
  };
  drag(sv, (x, y) => { s = x; v = 1 - y; });
  drag(hue, (x) => { h = x * 360; });
  hex.addEventListener("input", () => {
    const m = hex.value.trim().match(/^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/);
    if (m) { const o = hexToHsv("#" + m[1]); h = o.h; s = o.s; v = o.v; render(); onLive(hsvToHex(h, s, v)); }
  });
  hex.addEventListener("change", () => { render(); onCommit(hsvToHex(h, s, v)); });
  render();
  return {
    el: el("div", { class: "cpick-pick" }, sv, hue, el("div", { class: "cpick-hexrow" }, hex)),
    setHex: (hx) => { const o = hexToHsv(hx); h = o.h; s = o.s; v = o.v; render(); },
  };
}

// Use the same themed picker and swatch as the custom board colours.
let _arrowPickCleanup = null;
function closeArrowColorPicker() { if (_arrowPickCleanup) _arrowPickCleanup(); }
function openArrowColorPicker(anchor) {
  closeArrowColorPicker();
  const update = (hex) => {
    S.settings.bestArrowColor = hex;
    anchor.style.background = hex;
    refreshArrows();
  };
  const save = () => browserAPI.storage.local.set({ settings: settingsForStorage() });
  const picker = buildColorPicker(S.settings.bestArrowColor || ARROW_COLOR, update, save);
  const pop = el("div", { class: "board-cpick", role: "dialog", "aria-label": "Best-move arrow color" },
    el("div", { class: "cpick-title" }, "Best-move arrow"), picker.el);
  document.body.append(pop);
  const r = anchor.getBoundingClientRect(), pr = pop.getBoundingClientRect();
  pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - pr.width - 8)) + "px";
  pop.style.top = Math.max(8, r.bottom + pr.height + 6 > window.innerHeight - 8
    ? r.top - pr.height - 6 : r.bottom + 6) + "px";
  const onDown = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) closeArrowColorPicker(); };
  const onKey = (e) => {
    if (e.key === "Escape") { e.stopPropagation(); closeArrowColorPicker(); anchor.focus(); }
  };
  const listenTimer = setTimeout(() => document.addEventListener("pointerdown", onDown), 0);
  document.addEventListener("keydown", onKey);
  _arrowPickCleanup = () => {
    _arrowPickCleanup = null;
    clearTimeout(listenTimer);
    document.removeEventListener("pointerdown", onDown);
    document.removeEventListener("keydown", onKey);
    pop.remove();
    save();
  };
}

// Themed colour-picker popover for the custom board chip: pick Light/Dark squares with an in-app
// HSV picker (matches the app's dark theme). The board updates live; the choice persists on commit.
let _boardPickCleanup = null;
function closeBoardColorPicker() { if (_boardPickCleanup) { _boardPickCleanup(); _boardPickCleanup = null; } }
function openBoardColorPicker(anchor) {
  closeBoardColorPicker();
  setSetting("boardTheme", "custom"); // select custom so these colours are shown on the board now
  let target = "boardCustomLight"; // which square colour is being edited
  const swL = el("button", { class: "cpick-target on" }), swD = el("button", { class: "cpick-target" });
  const paint = () => {
    const [lt, dk] = customBoardColors();
    swL.replaceChildren(el("span", { class: "cpick-tsw", style: { background: lt } }), el("span", {}, "Light"));
    swD.replaceChildren(el("span", { class: "cpick-tsw", style: { background: dk } }), el("span", {}, "Dark"));
  };
  const picker = buildColorPicker(S.settings[target],
    (hex) => { S.settings[target] = hex; applySettings(); paint(); },         // live
    (hex) => { S.settings[target] = hex; browserAPI.storage.local.set({ settings: settingsForStorage() }); }, // commit
  );
  const setActive = (key, btn) => {
    target = key;
    swL.classList.toggle("on", btn === swL); swD.classList.toggle("on", btn === swD);
    picker.setHex(S.settings[key]);
  };
  swL.addEventListener("click", () => setActive("boardCustomLight", swL));
  swD.addEventListener("click", () => setActive("boardCustomDark", swD));
  paint();
  const pop = el("div", { class: "board-cpick" },
    el("div", { class: "cpick-title" }, "Custom board"),
    el("div", { class: "cpick-targets" }, swL, swD),
    picker.el,
  );
  document.body.append(pop);
  // Anchor under the chip, kept inside the viewport.
  const r = anchor.getBoundingClientRect(), pr = pop.getBoundingClientRect();
  let left = r.left, top = r.bottom + 6;
  if (left + pr.width > window.innerWidth - 8) left = window.innerWidth - 8 - pr.width;
  if (top + pr.height > window.innerHeight - 8) top = r.top - 6 - pr.height;
  pop.style.left = Math.max(8, left) + "px";
  pop.style.top = Math.max(8, top) + "px";
  const onDown = (e) => { if (!pop.contains(e.target)) closeBoardColorPicker(); };
  const onKey = (e) => { if (e.key === "Escape") closeBoardColorPicker(); };
  setTimeout(() => document.addEventListener("pointerdown", onDown), 0);
  document.addEventListener("keydown", onKey);
  _boardPickCleanup = () => {
    document.removeEventListener("pointerdown", onDown);
    document.removeEventListener("keydown", onKey);
    pop.remove();
    // refresh the chip preview behind the popover
    if (UI.settings && !UI.settings.hidden) { const sc = UI.settings.scrollTop; renderSettings(); UI.settings.scrollTop = sc; }
  };
}
// On/Off toggle row (reused in several places).
function toggleRow(label, key, onSet = setSetting, info) {
  return el("div", { class: "set-row" },
    setLabel(label, info),
    el("div", { class: "set-seg" },
      el("button", { class: S.settings[key] ? "on" : "", onclick: () => onSet(key, true) }, "On"),
      el("button", { class: !S.settings[key] ? "on" : "", onclick: () => onSet(key, false) }, "Off"),
    ),
  );
}
// Engine segment/slider: changing it saves + triggers re-analysis (scheduleReanalyze via setEngineSetting).
function engineSeg(label, key, options, fmt, info) {
  return el("div", { class: "set-row" },
    setLabel(label, info),
    el("div", { class: "set-seg" },
      ...options.map((o) => el("button", { class: S.settings[key] === o ? "on" : "", onclick: () => setEngineSetting(key, o) }, fmt ? fmt(o) : String(o)))),
  );
}
function engineSlider(label, key, min, max, step, opts = {}) {
  const fmt = opts.fmt || ((v) => String(v));
  const out = el("b", {}, fmt(+S.settings[key]));
  return el("div", { class: "set-ctrl" },
    el("div", { class: "set-ctrl-top" }, setLabel(label, opts.info), out),
    el("input", {
      type: "range", min, max, step, value: S.settings[key],
      oninput: (e) => {
        const v = +e.target.value;
        out.textContent = fmt(v);
        S.settings[key] = v;
        rememberExplicitSetting(key, v);
        browserAPI.storage.local.set({ settings: settingsForStorage() });
        // Worker count affects throughput, never scores. Keep a completed review intact; a live
        // batch still restarts below so its worker pool can adopt the new size.
        if (key === "engineWorkers" && !S.analyzing) return;
        S.engineFallbackBuild = null; S.activeEngineBuild = null;
        resetLiveEngine();
        invalidateVariationEvals();
        if (S.helperEngine) { try { S.helperEngine.terminate(); } catch {} S.helperEngine = null; }
        S.threatCache.clear();
        scheduleReanalyze();
      },
    }),
  );
}
// A live-tuning slider for the classification / accuracy knobs: saves the value and re-labels the
// game from the already-searched evals — no engine work, so dragging gives instant feedback.
function clsSlider(label, key, min, max, step, opts = {}) {
  const fmt = opts.fmt || ((v) => String(v));
  const out = el("b", {}, fmt(+S.settings[key]));
  return el("div", { class: "set-ctrl" },
    el("div", { class: "set-ctrl-top" }, setLabel(label, opts.info), out),
    el("input", {
      type: "range", min, max, step, value: S.settings[key],
      oninput: (e) => {
        const v = +e.target.value;
        out.textContent = fmt(v);
        S.settings[key] = v;
        browserAPI.storage.local.set({ settings: settingsForStorage() });
        applyClassificationChange();
      },
    }),
  );
}
let _clsT = null;
// Re-run only the classification + accuracy (computeDerived) on the existing engine evals and
// refresh everything the labels feed. Debounced so dragging a slider stays smooth.
function applyClassificationChange() {
  if (!S.positions || !S.positions.length) return;
  clearTimeout(_clsT);
  _clsT = setTimeout(() => {
    computeDerived();
    if (S.analysisMode && S.variation) refreshVariation();
    else paintBoard();
    renderStats(); renderMoves(); renderReview(); renderGraph();
    if (!S.analysisMode) { renderBestArrow(); renderEngineCurrent(); }
  }, 60);
}
// Reset every Engine-tab setting to its default and re-run the analysis.
async function resetEngineSettings() {
  for (const k of ENGINE_SETTING_KEYS) S.settings[k] = DEFAULT_SETTINGS[k];
  for (const k of ENGINE_SETTING_KEYS) rememberExplicitSetting(k, DEFAULT_SETTINGS[k]);
  S.engineFallbackBuild = null;
  S.activeEngineBuild = null;
  await browserAPI.storage.local.set({ settings: settingsForStorage() });
  resetLiveEngine();
  invalidateVariationEvals();
  if (S.helperEngine) { try { S.helperEngine.terminate(); } catch {} S.helperEngine = null; }
  S.threatCache.clear();
  scheduleReanalyze();
  if (UI.settings && !UI.settings.hidden) renderSettings();
}
const ARROW_SETTING_KEYS = ["bestArrow", "showThreat", "bestArrowColor", "arrowOpacity", "arrowShaft", "arrowHead"];
const BACKGROUND_SETTING_KEYS = ["bg", "bgFit", "bgTile", "bgCustom", "bgHue", "bgSat", "bgLight"];
const VISUAL_SETTING_KEYS = [
  "theme", "accent", "accentCustom", "density", "evalView", "mlStyle", "badgeStyle", "badgeScale", "checkmateBadge",
  "graphStyle", "barStyle", "uiSetup", ...PANEL_DESIGNS.map((design) => design.setting),
  "panelSizePct", "layoutGridSize", "showCoords", "coordSize", "boardFrame", "coordsOutside",
  ...BACKGROUND_SETTING_KEYS,
  "boardTheme", "pieceStyle", "boardCustomLight", "boardCustomDark", ...ARROW_SETTING_KEYS,
  "moveAnim", "animSpeed", "loaderStyle",
];
function resetSettingKeys(keys) {
  for (const key of keys) S.settings[key] = structuredClone(DEFAULT_SETTINGS[key]);
  return browserAPI.storage.local.set({ settings: settingsForStorage() });
}
function resetArrowSettings() {
  closeArrowColorPicker();
  resetSettingKeys(ARROW_SETTING_KEYS);
  refreshArrows(); renderSettings();
}
function resetBackgroundSettings() {
  resetSettingKeys(BACKGROUND_SETTING_KEYS);
  applyBackground(); renderSettings();
}
async function resetVisualSettings() {
  closeArrowColorPicker();
  if (_accentPickCleanup) _accentPickCleanup();
  closeBoardColorPicker();
  delete S.settings.wrongSound; // remove obsolete saved choices from older versions
  await resetSettingKeys(VISUAL_SETTING_KEYS);
  resetLayout();
  applySettings(); buildBoard(); renderEvalBar(); renderGraph(); renderMoves();
  renderCoachAvatar(); renderReview(); renderStats(); renderControls();
  renderSettings();
}
// Review & Coach: the commentary and the character. The reset reloads the coach bank, so the default
// personality comes back with its own voice settings.
const REVIEW_SETTING_KEYS = ["coach", "coachPlain", "insightFont", "engineExplanations", "badgeAppearance", "badgeFont", "badgeSymbols", "reviewMode"];
async function resetReviewSettings() {
  await resetSettingKeys(REVIEW_SETTING_KEYS);
  S.coach = null;
  _ipSig = null;
  if (S.practice) S.practice.coachTyped = false;
  applySettings();
  renderCoachAvatar(); renderReview();
  if (UI.settings && !UI.settings.hidden) renderSettings();
}
// Coach-panel badge settings (upstream's badge-settings UI, ported 2026-12-22 minus the
// checkmate picker, the hover-label picker and the size slider — the fork's badgeScale owns
// the MOVE LIST size, and the coach disc stays a fixed 24px). The disc itself renders in
// renderMoveComment from these same keys, so every change here repaints the panel.
async function setCategoryBadgeSymbol(category, symbol) {
  if (!Object.hasOwn(CATEGORY_SYMBOL_OPTIONS, category)) return;
  // cleanBadgeSymbols filters the pair: an invalid symbol (or the redundant book/book) maps to
  // undefined, which removes the override and falls back to the category default.
  const selected = cleanBadgeSymbols({ [category]: symbol })[category];
  const symbols = { ...S.settings.badgeSymbols };
  if (selected === undefined) delete symbols[category];
  else symbols[category] = selected;
  await setSetting("badgeSymbols", symbols);
}
function badgeSymbolPicker(category) {
  const allowed = CATEGORY_SYMBOL_OPTIONS[category] || [];   // the fork-only `forced` has no emblems
  const selected = categoryBadgeSymbol(category, S.settings);
  const options = [
    ...(category === "book" ? [] : [["numbers", "Number notation (default)"]]),
    ...allowed.map((id) => [id, CATEGORY_SYMBOLS[id].name + (category === "book" && id === "book" ? " (default)" : "")]),
  ];
  const field = ddField(selected, options, async (symbol) => {
    await setCategoryBadgeSymbol(category, symbol);
    UI.settings?.querySelector(`[data-badge-picker="${category}"]`)?.focus({ preventScroll: true });
  }, (id, label) => el("span", { class: "badge-symbol-choice" },
    el("span", { class: "badge-symbol-sample", "aria-hidden": "true",
      html: gradeSvg(category, null, categoryName(category), true, { ...S.settings, badgeSymbols: { [category]: id } }) }),
    el("span", {}, label)));
  field.classList.add("set-dropdown", "badge-symbol-dropdown");
  const button = field.querySelector(".lib-dd-btn"), menu = field.querySelector(".lib-dd-menu");
  button.dataset.badgePicker = category;
  const currentName = options.find(([id]) => id === selected)?.[1] ?? options[0][1];
  button.setAttribute("aria-label", categoryName(category) + " badge: " + currentName);
  button.title = currentName;
  button.setAttribute("aria-haspopup", "listbox");
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", categoryName(category) + " badge symbol");
  menu.querySelectorAll(".lib-dd-opt").forEach((option, i) => {
    option.dataset.symbol = options[i][0];
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(options[i][0] === selected));
  });
  return el("div", { class: "badge-symbol-row", "data-symbol-category": category },
    el("span", { class: "badge-symbol-name" }, categoryName(category)), field);
}
function badgeNumberFontPicker() {
  const options = Object.entries(BADGE_FONTS).map(([id, font]) => [id, font.name]);
  const field = ddField(S.settings.badgeFont, options, async (id) => {
    await setSetting("badgeFont", id);
    UI.settings?.querySelector(".lib-dd-btn[data-setting='badgeFont']")?.focus({ preventScroll: true });
  }, (id, label) => el("span", { class: "badge-font-choice" },
    el("span", { class: "badge-font-name" }, label, el("small", {}, BADGE_FONTS[id].style)),
    el("span", { class: "badge-font-sample", "aria-hidden": "true", style: { fontFamily: BADGE_FONTS[id].family } }, "9.0 6.4")));
  field.classList.add("set-dropdown", "badge-font-dropdown");
  const button = field.querySelector(".lib-dd-btn"), menu = field.querySelector(".lib-dd-menu");
  button.dataset.setting = "badgeFont";
  button.setAttribute("aria-label", "Number font: " + (BADGE_FONTS[S.settings.badgeFont]?.name || options[0][1]));
  button.setAttribute("aria-haspopup", "listbox");
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", "Number font");
  menu.querySelectorAll(".lib-dd-opt").forEach((option, index) => {
    Object.assign(option.dataset, { setting: "badgeFont", value: options[index][0] });
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(options[index][0] === S.settings.badgeFont));
  });
  return field;
}
// The board's checkmate "#" marker style (upstream's CHECKMATE_BADGES picker). Lives in the
// Visual category — it is a board badge, not a coach-panel one — and follows badgeAppearance
// (Ink & mineral / Enamel) for its disc, like the coach disc does.
function checkmateBadgePicker() {
  const options = Object.entries(CHECKMATE_BADGES).map(([id, badge]) => [id, badge.name]);
  const field = ddField(S.settings.checkmateBadge, options, async (value) => {
    await setSetting("checkmateBadge", value);
    UI.settings?.querySelector(".lib-dd-btn[data-setting='checkmateBadge']")?.focus({ preventScroll: true });
  }, (id, label) => el("span", { class: "badge-symbol-choice" },
    el("span", { class: "badge-symbol-sample", "aria-hidden": "true",
      html: checkmateBadgeSvg({ ...S.settings, checkmateBadge: id }) }),
    el("span", {}, label)));
  field.classList.add("set-dropdown", "badge-symbol-dropdown");
  const button = field.querySelector(".lib-dd-btn"), menu = field.querySelector(".lib-dd-menu");
  button.dataset.setting = "checkmateBadge";
  const currentName = CHECKMATE_BADGES[S.settings.checkmateBadge]?.name || options[0][1];
  button.setAttribute("aria-label", "Checkmate marker: " + currentName);
  button.title = currentName;
  button.setAttribute("aria-haspopup", "listbox");
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", "Checkmate marker");
  menu.querySelectorAll(".lib-dd-opt").forEach((option, index) => {
    Object.assign(option.dataset, { setting: "checkmateBadge", value: options[index][0] });
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(options[index][0] === S.settings.checkmateBadge));
  });
  return el("div", { class: "badge-symbol-row", "data-checkmate-picker": "" },
    el("span", { class: "badge-symbol-name" }, "Checkmate"), field);
}
function coachBadgeSection() {
  return el("div", { class: "badge-settings" },
    el("div", { class: "set-row hint" }, el("span", { class: "set-note" },
      "The scored badge beside the move in the coach panel. Every other badge keeps its static icon.")),
    seg("Appearance", "badgeAppearance", Object.keys(BADGE_APPEARANCES),
      "How the disc is painted: solid category colour, an ink-mineral wash, or an enamel face with a saturated rim.",
      (id) => BADGE_APPEARANCES[id]),
    el("div", { class: "badge-preview badge-category-grid", "aria-label": "Badge preview" },
      ...QUALITY_ORDER.map((category) => el("div", { class: "badge-category-preview" },
        el("span", { class: "badge-preview-item", "aria-hidden": "true",
          html: gradeSvg(category, null, categoryName(category), true, S.settings) }),
        el("span", {}, categoryName(category))))),
    el("div", { class: "badge-symbol-editor" }, ...QUALITY_ORDER.map(badgeSymbolPicker)),
    QUALITY_ORDER.some((category) => categoryBadgeSymbol(category, S.settings) === "numbers")
      ? el("div", { class: "set-row" },
          setLabel("Number font", "The typeface inside the disc's numeral — shown while any category uses numbers."),
          badgeNumberFontPicker())
      : null,
  );
}
/* ---------------- Interface language (upstream's, wired 2026-12-22) ----------------
   The flag beside Settings shows the interface language and opens the list of languages.
   Choosing applies at once — the game, analysis and layout stay exactly as they are — and
   saves the choice under its own key (LANGUAGE_STORAGE_KEY, never inside settings, so
   "Reset all …" buttons cannot touch it). The popup's picker writes the same key and every
   open tab follows via storage.onChanged. The browser's language is never used to guess
   one. Upstream's first-choice notice card is NOT ported (documented follow-up). */
let i18n = createTranslator(DEFAULT_LANGUAGE);
let workspaceLocalization = null;
function currentLanguage() {
  return LANGUAGES.find(language => language.id === i18n.language) || LANGUAGES.find(language => language.id === DEFAULT_LANGUAGE);
}
function languageToggle() {
  const button = el("button", { type: "button", class: "icon-btn lang-toggle", "data-language-toggle": "",
    "aria-haspopup": "menu", "aria-expanded": "false", "aria-controls": "languageMenu", translate: "no",
    onclick: event => { event.stopPropagation(); UI.languageMenu ? closeLanguageMenu() : openLanguageMenu(); } },
    el("img", { class: "lang-toggle-flag", alt: "", width: 22, height: 16, draggable: "false" }));
  updateLanguageToggle(button);
  return button;
}
function updateLanguageToggle(button = document.querySelector("[data-language-toggle]")) {
  if (!button) return;
  const language = currentLanguage();
  button.querySelector("img").setAttribute("src", "flags/" + language.flag + ".svg");
  button.setAttribute("aria-label", i18n.t("language.settings.title") + ": " + language.nativeName);
}
function languageMenu() {
  const options = LANGUAGES.map(language => {
    const checked = language.id === i18n.language, alt = i18n.t("language.name." + language.id);
    return el("button", { type: "button", class: "lang-option", role: "menuitemradio",
      "aria-checked": String(checked), tabindex: "-1", "data-language": language.id,
      // Pressing keeps focus where it was, so no language is ever focused for the arrow keys.
      onmousedown: event => event.preventDefault(),
      onclick: event => {
        event.stopPropagation(); document.activeElement?.blur();
        chooseUiLanguage(language.id).then(() => closeLanguageMenu());
      } },
      el("img", { class: "lang-option-flag", src: "flags/" + language.flag + ".svg", alt: "", width: 24, height: 18, draggable: "false" }),
      el("span", { class: "lang-option-names" },
        el("span", { class: "lang-option-native", lang: language.id, translate: "no" }, language.nativeName),
        alt !== language.nativeName ? el("span", { class: "lang-option-alt", translate: "no" }, alt) : null),
      el("span", { class: "lang-option-check", "aria-hidden": "true" }, checked ? "✓" : ""));
  });
  return el("div", { class: "lang-menu", id: "languageMenu", role: "menu", lang: i18n.language,
    "aria-label": i18n.t("language.settings.title") }, ...options);
}
// A language is chosen only by pressing it with the mouse. The list never takes
// keyboard focus, so the arrow keys keep moving through the game (see languageMenuKey).
function openLanguageMenu() {
  const button = document.querySelector("[data-language-toggle]");
  if (!button) return;
  closeLanguageMenu(); closeOpenDropdowns(); closeArrowColorPicker();
  // Only one top-bar popover at a time: the language list replaces an open Settings panel.
  if (UI.settings && !UI.settings.hidden) UI.settings.hidden = true;
  const menu = languageMenu();
  (button.closest(".app") || document.body).append(menu);
  UI.languageMenu = menu;
  button.setAttribute("aria-expanded", "true");
  positionLanguageMenu();
  menu.querySelector('[aria-checked="true"]')?.scrollIntoView?.({ block: "nearest" });
}
function closeLanguageMenu({ focus = false } = {}) {
  if (!UI.languageMenu) return;
  UI.languageMenu.remove();
  UI.languageMenu = null;
  const button = document.querySelector("[data-language-toggle]");
  button?.setAttribute("aria-expanded", "false");
  if (focus) button?.focus({ preventScroll: true });
}
// The list hangs below the flag, its right edge on the flag's right edge, and
// scrolls when the window is too short to show every language.
function languagePopupTop(button) {
  return (button.closest(".topbar") || button).getBoundingClientRect().bottom + 12;
}
function positionLanguageMenu() {
  const menu = UI.languageMenu, button = document.querySelector("[data-language-toggle]");
  if (!menu || !button) return;
  const rect = button.getBoundingClientRect(), top = languagePopupTop(button);
  menu.style.top = top + "px";
  menu.style.right = Math.max(8, window.innerWidth - rect.right) + "px";
  menu.style.maxHeight = Math.max(120, window.innerHeight - top - 8) + "px";
}
// While the list is open, Escape closes it and the game keys close it and then do
// what they always do. Returns true when the key is used up here.
const GAME_NAVIGATION_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
function languageMenuKey(event) {
  if (!UI.languageMenu) return false;
  if (event.key === "Escape") { event.preventDefault(); closeLanguageMenu(); return true; }
  if (event.key === "Tab" || GAME_NAVIGATION_KEYS.includes(event.key)) closeLanguageMenu();
  return false;
}
// Switch the interface language in place. A language whose catalog is not loaded
// shows English. (Upstream also refreshes the profile workspace and the settings
// button's label here — neither exists in this fork yet.)
function applyUiLanguage(id) {
  const next = isSupportedLanguage(id) ? createTranslator(id).language : DEFAULT_LANGUAGE;
  if (next === i18n.language) return false;
  i18n = createTranslator(next);
  if (i18n.hasWorkspace) workspaceLocalization ||= createWorkspaceLocalization(document.body);
  if (workspaceLocalization) {
    workspaceLocalization.setLanguage(i18n);
    placeSectionRail();   // the rail's labels come from the catalog too
  }
  // The profile workspace translates its own copy; a language switch rewrites it in place.
  profileWorkspace?.refreshLanguage();
  updateLanguageToggle();
  // A list left open (a language followed from another tab) is written again in place.
  if (UI.languageMenu) { const scroll = UI.languageMenu.scrollTop; openLanguageMenu(); if (UI.languageMenu) UI.languageMenu.scrollTop = scroll; }
  // Engine explanations are worded in the language, so the shown one is written again.
  if (UI.review && S.positions?.length) renderReview();
  hideQTip();
  if (UI.settings && !UI.settings.hidden) renderSettings();
  return true;
}
// Loads the catalog, then switches. Resolves false (and stays English) when the
// catalog cannot be loaded; it never throws, so startup always continues.
// Only the latest request applies when choices arrive faster than catalogs load.
let uiLanguageRequest = 0;
async function loadUiLanguage(id) {
  const request = ++uiLanguageRequest;
  const loaded = isSupportedLanguage(id) && await loadLanguage(id);
  if (request !== uiLanguageRequest) return false;
  applyUiLanguage(loaded ? id : DEFAULT_LANGUAGE);
  return loaded;
}
async function chooseUiLanguage(id) {
  if (!isSupportedLanguage(id)) return false;
  if (!await loadUiLanguage(id)) return false;
  try { await browserAPI.storage.local.set({ [LANGUAGE_STORAGE_KEY]: id }); }
  catch (error) { console.warn("[Chess Review] language choice could not be saved:", error); }
  return true;
}
// The popup's picker (and any other tab) writes the same key — every open tab follows.
function languageStorageChanged(changes, area) {
  if (area && area !== "local") return;
  const change = changes?.[LANGUAGE_STORAGE_KEY];
  if (!change || !isSupportedLanguage(change.newValue)) return;
  return loadUiLanguage(change.newValue);
}
function reviewSettings() {
  return el("div", {},
    section("Review mode",
      seg("Mode", "reviewMode", ["normal", "dopamine"],
        "Normal is the standard review. Dopamine is the presentation mode: vivid board colors, celebration effects on big moves and a styled commentary column. It changes nothing about scoring or classification.",
        (v) => (v === "dopamine" ? "Dopamine" : "Normal")),
    ),
    section("Coach",
      el("div", { class: "set-row hint" }, el("span", { class: "set-note" }, "Who appears and narrates. Switch any time — the new coach picks up right where you are.")),
      coachPicker(),
      el("div", { class: "set-row" },
        setLabel("Special replies", "On = the coach narrates in their own voice. Off = neutral, plain commentary (the coach still appears and reacts on the board)."),
        el("div", { class: "set-seg" },
          el("button", { class: !S.settings.coachPlain ? "on" : "", onclick: () => setCoachPlain(false) }, "On"),
          el("button", { class: S.settings.coachPlain ? "on" : "", onclick: () => setCoachPlain(true) }, "Off"),
        ),
      ),
    ),
    section("Insights",
      toggleRow("Engine explanations", "engineExplanations", setSetting,
        "Use the saved engine lines to explain tactical consequences and better moves. It runs no extra search and never changes accuracy or rating."),
      slider("Text size", "insightFont", 11, 25, 1, {
        fmt: (v) => v + " px",
        onChange: (v) => document.documentElement.style.setProperty("--ip-font", v + "px"),
      }),
      el("div", { class: "set-row hint" }, el("span", { class: "set-note" }, "Font size of the move commentary in the Insight panel.")),
    ),
    section("Coach panel badge", coachBadgeSection()),
    el("button", { class: "set-reset", onclick: resetReviewSettings }, "Reset all Review & Coach settings"),
  );
}
// Sound: one collapsible section per board event, so the list stays readable (upstream's layout).
const SOUND_SETTING_KEYS = ["sound", "soundVolume", "soundFx"];
async function resetSoundSettings() {
  await resetSettingKeys(SOUND_SETTING_KEYS);
  if (UI.settings && !UI.settings.hidden) renderSettings();
}
function soundSettings() {
  return el("div", {},
    section("General",
      toggleRow("Sound effects", "sound"),
      slider("Master volume", "soundVolume", 0, 100, 1, { fmt: (v) => v + " %" }),
      el("div", { class: "set-row hint" }, el("span", { class: "set-note" }, "Pick a sound for each board event, then shape it with the volume, pitch and speed knobs. Changes preview as you make them.")),
    ),
    ...SOUND_EVENTS.map(([key, label]) => section(label, fxEventControls(key, label))),
    el("div", { class: "set-row hint" }, el("span", { class: "set-note" }, "The brilliant cue plays when you navigate forward to a move classified brilliant; Off uses its usual move sound. A missed practice move plays the Incorrect cue.")),
    el("button", { class: "set-reset", onclick: resetSoundSettings }, "Reset all sound settings"),
  );
}
// Developer tools: things that show the workspace rather than change it (upstream keeps the
// screen-size preview here, out of the day-to-day settings).
function developerSettings() {
  return el("div", {},
    section("Keyboard shortcuts",
      el("div", { class: "set-row" },
        setLabel("Launch analysis", "The global shortcut that opens the review page from the extension icon (also shown on the icon tooltip). Change it here; it takes effect on the next browser restart or immediately on Chrome."),
        el("input", {
          type: "text", value: S.settings.shortcutLaunch || "Ctrl+Shift+Y", readOnly: true,
          class: "set-shortcut",
          title: "Press a key combo to set, or Esc to cancel",
          onkeydown: (e) => {
            e.preventDefault();
            const parts = [];
            if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
            if (e.shiftKey) parts.push("Shift");
            if (e.altKey) parts.push("Alt");
            const key = String(e.key).toLowerCase();
            if (key === "escape") { e.target.value = S.settings.shortcutLaunch || "Ctrl+Shift+Y"; return; }
            if (["control", "alt", "shift", "meta"].includes(key)) return;
            if (key) { parts.push(key); setSetting("shortcutLaunch", parts.join("+")); e.target.blur(); }
          },
          onblur: () => {},
        }),
      ),
      el("div", { class: "set-row" },
        setLabel("Undo last move", "Undo the last move played on the live board while a game is in progress."),
        el("input", {
          type: "text", value: S.settings.shortcutUndo || "Ctrl+Z", readOnly: true,
          class: "set-shortcut",
          title: "Press a key combo to set, or Esc to cancel",
          onkeydown: (e) => {
            e.preventDefault();
            const parts = [];
            if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
            if (e.shiftKey) parts.push("Shift");
            if (e.altKey) parts.push("Alt");
            const key = String(e.key).toLowerCase();
            if (key === "escape") { e.target.value = S.settings.shortcutUndo || "Ctrl+Z"; return; }
            if (["control", "alt", "shift", "meta"].includes(key)) return;
            if (key) { parts.push(key); setSetting("shortcutUndo", parts.join("+")); e.target.blur(); }
          },
        }),
      ),
      el("div", { class: "set-row hint" }, el("span", { class: "set-note" }, "The launch shortcut is a browser command: changing it updates chrome.commands on the spot. The undo shortcut works only inside the review page while the live board is in play.")),
    ),
    section("Screen-size preview",
      el("button", { class: "set-reset", onclick: openScreenSizePreview }, "Open screen-size preview"),
      el("div", { class: "set-row hint" }, el("span", { class: "set-note" }, "Opens a new tab that renders the review at desktop, laptop, tablet and phone sizes, with fit/actual views and rotation. The preview carries this game and your layout, and saves nothing.")),
    ),
  );
}
/* ---------------- Panel designs & interface setups ---------------- */
// A design choice repaints its panel and no longer matches a premade setup, so the setup label
// follows the same rule as upstream: it becomes "Custom" the moment the designs stop matching.
function markUiSetupCustom() {
  if (S.settings.uiSetup === "custom") return;
  const setup = UI_SETUPS[S.settings.uiSetup];
  if (setup?.designs && Object.entries(setup.designs).every(([key, value]) => S.settings[key] === value)) return;
  S.settings.uiSetup = "custom";
}
function setDesignSetting(setting, value) {
  const design = PANEL_DESIGNS.find((item) => item.setting === setting);
  if (!design) return;
  S.settings[setting] = design.versions.some((version) => version.id === value) ? value : design.default;
  markUiSetupCustom();
  browserAPI.storage.local.set({ settings: settingsForStorage() });
  // Repaint just the panel the choice belongs to (plus the canvas, where the panel's size changes).
  if (setting === "graphDesign") renderGraph();
  if (setting === "movesDesign") renderMoves();
  if (setting === "engineDesign") { UI.engineRenderKey = null; renderEngineCurrent(); applyLayout(); }
  if (setting === "evalbarDesign") renderEvalBar();
  if (UI.settings && !UI.settings.hidden) renderSettings();
}
// A premade setup selects every panel design at once. The arrangement is deliberately untouched:
// this fork's automatic composition already places the panels the way upstream's Modern layout does,
// and Reorganize / the layout file own the arrangement.
function applyUiSetup(id) {
  const setup = UI_SETUPS[id];
  if (!setup) return;
  S.settings.uiSetup = id;
  if (setup.designs) Object.assign(S.settings, setup.designs);
  if (id === "modern") S.settings.modernAccuracyVersion = 1;
  browserAPI.storage.local.set({ settings: settingsForStorage() });
  UI.engineRenderKey = null;
  renderGraph(); renderMoves(); renderEngineCurrent(); renderEvalBar();
  applySettings();
  applyLayout();
  if (UI.settings && !UI.settings.hidden) renderSettings();
}
// One panel-design dropdown row (Visual > Tabs). Panels with a single version are not shown: there
// is nothing to choose, exactly as upstream hides them.
function designDropdown(label, setting) {
  const design = PANEL_DESIGNS.find((item) => item.setting === setting);
  if (!design || design.versions.length < 2) return null;
  return el("div", { class: "set-row" }, setLabel(label),
    ddField(panelDesign(design.panel, S.settings),
      design.versions.map(({ id, label: name }) => [id, name]),
      (value) => setDesignSetting(setting, value)));
}
// Controls for the "Background" section: preset/custom picker, fit mode, tile size, upload button.
function bgControls() {
  const swatch = (c, css) => { c.style.background = css; c.style.backgroundSize = "cover"; c.style.backgroundPosition = "center"; };
  const h = S.settings.bgHue ?? 45, s = S.settings.bgSat ?? 14, l = S.settings.bgLight ?? 7;
  const colorCss = `radial-gradient(120% 80% at 50% -10%, hsl(${h} ${s}% ${Math.min(100, l + 12)}%), hsl(${h} ${s}% ${l}%) 60%)`;
  const isColor = S.settings.bg === "color";
  const entries = [
    { value: "color", render: (c) => { c.title = "Custom colour"; swatch(c, colorCss); } },
    { value: "olive", render: (c) => { c.title = "Dark"; swatch(c, "radial-gradient(120% 80% at 50% -10%, #141414, #0a0a0a 60%)"); } },
    { value: "slate", render: (c) => { c.title = "Slate"; swatch(c, `url("${BG_PRESETS.slate}")`); } },
  ];
  if (S.settings.bgCustom) entries.push({ value: "custom", render: (c) => { c.title = "Your image"; swatch(c, `url("${S.settings.bgCustom}")`); } });
  return [
    colorChips("Image", "bg", entries),
    // HSL pickers — only when the "Custom colour" tone is selected. onChange repaints live.
    isColor ? slider("Hue", "bgHue", 0, 360, 1, { fmt: (v) => Math.round(v) + "°", onChange: applyBackground }) : null,
    isColor ? slider("Saturation", "bgSat", 0, 100, 1, { fmt: (v) => Math.round(v) + "%", onChange: applyBackground }) : null,
    isColor ? slider("Lightness", "bgLight", 0, 100, 1, { fmt: (v) => Math.round(v) + "%", onChange: applyBackground }) : null,
    // Fit / tiling only apply to image backgrounds.
    isColor ? null : seg("Fit", "bgFit", ["cover", "tile"]),
    (!isColor && S.settings.bgFit === "tile") ? seg("Tile size", "bgTile", ["small", "medium", "large"]) : null,
    el("div", { class: "set-row" },
      el("span", { class: "set-lbl" }, "Custom"),
      el("button", { class: "set-reset", style: { margin: 0 }, onclick: uploadBackground }, "Upload image…")),
    el("div", { class: "set-row hint" }, el("span", { class: "set-note" }, "PNG, JPEG, WebP, GIF or AVIF.")),
    el("button", { class: "set-reset", onclick: resetBackgroundSettings }, "Reset to default"),
  ];
}
function visualSettings() {
  const boardEntries = Object.entries(BOARD_THEMES).map(([k, [lt, dk]]) => ({
    value: k, title: BOARD_THEME_LABEL[k] || k,
    render: (chip) => chip.append(el("span", { class: "half l", style: { background: lt } }), el("span", { class: "half r", style: { background: dk } })),
  }));
  // Custom colour chip — always first. Clicking it selects custom and opens the colour picker.
  {
    const [lt, dk] = customBoardColors();
    boardEntries.unshift({
      value: "custom",
      title: "Custom colours — click to pick",
      onClick: (e) => openBoardColorPicker(e.currentTarget),
      render: (chip) => {
        chip.classList.add("chip-custom");
        chip.append(
          el("span", { class: "half l", style: { background: lt } }),
          el("span", { class: "half r", style: { background: dk } }),
          el("span", { class: "chip-edit" }, "✎"),
        );
      },
    });
  }
  const accentEntries = Object.keys(ACCENTS).map((hex) => ({
    value: hex, render: (chip) => { chip.style.background = "transparent"; chip.append(el("span", { class: "set-accent", style: { background: hex } })); },
  }));
  accentEntries.push({ value: "custom", title: "Custom accent — click to pick", onClick: (e) => openAccentColorPicker(e.currentTarget),
    render: (chip) => { chip.classList.add("chip-custom"); chip.style.background = S.settings.accentCustom;
      chip.append(el("span", { class: "chip-edit" }, "✎")); } });
  return el("div", {},
    section("Interface presets",
      el("div", { class: "set-row" },
        setLabel("Setup", "Old and Modern select every panel design at once (graph, engine and move list). Picking an individual design later marks the setup Custom. Your panel arrangement is not touched."),
        el("div", { class: "set-seg" },
          ...["modern", "old", "custom"].map((id) => el("button", { class: S.settings.uiSetup === id ? "on" : "", onclick: () => applyUiSetup(id) }, UI_SETUPS[id].label)))),
    ),
    section("Tabs",
      designDropdown("Evaluation", "graphDesign"),
      designDropdown("Engine", "engineDesign"),
      designDropdown("Move list", "movesDesign"),
      el("div", { class: "set-row" }, setLabel("Evaluation bar", "The evaluation bar's look. Flat fills the board's height with a square rail; the colours follow the theme."),
        ddField(S.settings.barStyle || "flat2", [["flat2", "Flat"], ["gradient", "Gradient"], ["classic", "Solid"], ["mono", "Mono"], ["accent", "Accent"]],
          (value) => setSetting("barStyle", value))),
      el("div", { class: "set-row hint" }, el("span", { class: "set-note" }, "Designs for the panelled views. Remaining panels have a single design today.")),
    ),
    section("Theme",
      colorChips("Accent", "accent", accentEntries),
    ),
    section("Board / Pieces",
      colorChips("", "boardTheme", boardEntries),
      pieceGrid(),
      seg("Frame", "boardFrame", BOARD_FRAMES, "A decorative bezel around the playing area. \"Accent\" tints the frame with the theme accent."),
      toggleRow("Coordinates", "showCoords"),
      (S.settings.boardFrame && S.settings.boardFrame !== "off")
        ? toggleRow("On the frame", "coordsOutside", setSetting, "Print the a-h / 1-8 coordinates on the frame instead of inside the corner squares.")
        : null,
      slider("Size", "coordSize", 10, 25, 1, {
        fmt: (v) => v + " px",
        onChange: (v) => document.documentElement.style.setProperty("--coord-size", v + "px"),
      }),
    ),
    section("Checkmate marker",
      el("div", { class: "set-row hint" }, el("span", { class: "set-note" },
        "The \"#\" badge on the mated king's square. Its disc follows the badge appearance chosen under Review & Coach.")),
      el("div", { class: "badge-symbol-editor" }, checkmateBadgePicker()),
    ),
    section("Best-move arrow",
      toggleRow("Show arrow", "bestArrow"),
      toggleRow("Show the threat", "showThreat", setSetting, "Draws a yellow arrow with the opponent's best move as if it were their turn — i.e. the threat against the move you just played. Helps answer \"why was that bad / what am I missing?\""),
      slider("Opacity", "arrowOpacity", 0.3, 1, 0.02, { onChange: refreshArrows }),
      slider("Shaft width", "arrowShaft", 0.14, 0.42, 0.01, { onChange: refreshArrows }),
      slider("Head size", "arrowHead", 0.22, 0.55, 0.01, { onChange: refreshArrows }),
      colorChips("Color", "bestArrowColor", [{
        value: S.settings.bestArrowColor || ARROW_COLOR,
        title: "Arrow color — click to pick",
        onClick: (e) => openArrowColorPicker(e.currentTarget),
        render: (chip) => {
          chip.classList.add("chip-custom");
          chip.style.background = S.settings.bestArrowColor || ARROW_COLOR;
          chip.append(el("span", { class: "chip-edit" }, "✎"));
        },
      }]),
      el("button", { class: "set-reset", onclick: resetArrowSettings }, "Reset to default"),
    ),
    section("Loading",
      seg("Animation", "loaderStyle", ["dots", "bounce", "spinner", "wave"]),
    ),
    section("Move animation",
      toggleRow("Animation", "moveAnim"),
      slider("Speed", "animSpeed", 1, 10, 1, { fmt: (v) => (440 - v * 40) + " ms" }),
    ),
    section("Layout",
      seg("Eval", "evalView", ["both", "bar", "graph"]),
      seg("Curve", "graphStyle", ["area", "line", "color", "minimal"]),
      toggleRow("Time-per-move chart", "showTiming", setSetting, "Shows how long each side spent on every move, drawn beneath the eval graph. Helps spot blunders made under time pressure."),
      slider("Panels", "panelSizePct", 40, 120, 5, { fmt: (v) => v + "% of the board", onChange: () => applyLayout() }),
      el("button", { class: "set-reset reorg-toggle-btn", onclick: toggleReorganize }, S.reorganize ? "Done reorganizing" : "Reorganize panels"),
      el("div", { class: "set-row hint" }, el("span", { class: "set-note" }, "Reorganize lets you drag and resize the panels, and your arrangement is saved. The layout bar's ✓ selects several panels to move or scale them together, and can export the arrangement. Reset layout goes back to the automatic layout that fits any window.")),
      el("button", { class: "set-reset", onclick: resetLayout }, "Reset layout"),
      // Export/Import as one row: an arrangement can be filed, shared and read back. The Reorganize
      // toolbar keeps its quick Export; this is the round-trip door (upstream groups them the same way).
      el("div", { class: "set-row layout-file" },
        el("span", { class: "set-lbl" }, "Layout file"),
        el("div", { class: "set-button-pair" },
          el("button", { class: "set-reset", title: "Save this panel arrangement as a file", onclick: exportPanelLayout }, "Export"),
          el("button", { class: "set-reset", title: "Load a panel arrangement from an exported file", onclick: importPanelLayout }, "Import"))),
    ),
    section("Move list",
      seg("Style", "mlStyle", ["rows", "cards", "compact"]),
      seg("Badges", "badgeStyle", ["icon", "dot", "label"]),
      slider("Badge size", "badgeScale", 0.7, 1.6, 0.05, {
        fmt: (v) => Math.round(v * 100) + " %",
        onChange: (v) => document.documentElement.style.setProperty("--badge-scale", v),
      }),
    ),
    section("Background", ...bgControls()),
    el("button", { class: "set-reset", onclick: resetVisualSettings }, "Reset all visual settings"),
  );
}
// Coach personality dropdown — only personalities that have a built animated character. Uses the
// library's custom dropdown (ddField) rather than a native <select> so the option hover matches the
// app theme instead of the OS's blue highlight.
function coachPicker() {
  const cur = S.settings.coach || "";
  const opts = COACH_LIST.filter(([id]) => COACH_RIGS[id]);
  return el("div", { class: "set-row" }, el("span", { class: "set-lbl" }, "Personality"),
    ddField(cur, opts, (v) => setCoach(v)));
}
// Controls for one board event: a sound dropdown (the event's own candidates, the 9 shared effects,
// the original cue or Off) plus volume, pitch and speed knobs. Everything previews on change. The
// dropdown re-renders the panel so its label updates (and keeps the keyboard focus on the same
// control); the sliders save + preview live without a rebuild (so the drag isn't interrupted).
function fxEventControls(ev, label) {
  const cfg = fxConfig(ev);
  const dedicated = EVENT_SOUNDS[ev] || [];
  const opts = [["default", ev === "brilliant" ? dedicated[0][1] : "Lichess"],
    ...dedicated.filter(([id]) => id !== "default").map(([id, l]) => [id, l]),
    ...FX_SOUNDS.map(([id, l]) => [id, l]), ["none", "Off"]];
  const dropdown = ddField(cfg.snd, opts, (v) => {
    setFx(ev, "snd", v);
    triggerFx(ev);
    if (UI.settings && !UI.settings.hidden) {
      renderSettings();
      UI.settings.querySelector(`[data-sound-event="${ev}"] .lib-dd-btn`)?.focus({ preventScroll: true });
    }
  });
  // The candidate lists are long, so the menu gets its own scroll box; the button names the event
  // instead of reading as a bare "Sound".
  dropdown.classList.add("set-dropdown");
  dropdown.querySelector(".lib-dd-btn")?.setAttribute("aria-label", label + " sound");
  dropdown.querySelector(".lib-dd-menu")?.setAttribute("aria-label", label + " sound");
  return el("div", { class: "set-fx", "data-sound-event": ev },
    el("div", { class: "set-row" }, el("span", { class: "set-lbl" }, "Sound"), dropdown),
    fxSlider(ev, "volume", "Volume", 0, 100, 1, (v) => v + " %"),
    fxSlider(ev, "pitch", "Pitch", -12, 12, 1, (v) => (v > 0 ? "+" : "") + v + " st"),
    fxSlider(ev, "speed", "Speed", 0.5, 2, 0.05, (v) => (+v).toFixed(2) + "×"),
  );
}
// Slider bound to a nested soundFx field. oninput saves + updates the readout live (no rebuild, so the
// drag survives); previewing on change (release) keeps the cue from machine-gunning while dragging.
function fxSlider(ev, field, label, min, max, step, fmt) {
  const out = el("b", {}, fmt(fxConfig(ev)[field]));
  return el("div", { class: "set-ctrl set-fx-knob" },
    el("div", { class: "set-ctrl-top" }, el("span", { class: "set-lbl" }, label), out),
    el("input", {
      type: "range", min, max, step, value: fxConfig(ev)[field],
      oninput: (e) => { const v = +e.target.value; out.textContent = fmt(v); setFx(ev, field, v); },
      onchange: () => triggerFx(ev),
    }),
  );
}
// Availability of the optional native-engine helper, for the Build row. Probed once per page (the
// probe only waits for the helper's `hello` — it never starts Stockfish), then re-rendered in place.
// Returns the cached result, or null while the first probe is in flight.
function ensureNativeStatus() {
  if (S.nativeStatus) return S.nativeStatus;
  if (S.nativeProbe) return null;
  if (typeof probeNativeHost !== "function") { // imports are stripped in the test harness
    S.nativeStatus = { available: false, reason: "unsupported" };
    return S.nativeStatus;
  }
  S.nativeProbe = probeNativeHost()
    .then((status) => {
      S.nativeStatus = status;
      // Helpers older than 1.1 predate the scoring protocol; know that before the first review.
      if (status && status.available) S.nativeScoring = (status.capabilities || []).includes(NATIVE_SCORING_CAPABILITY);
    })
    .catch((e) => { S.nativeStatus = { available: false, reason: "probe-failed", message: e?.message }; })
    .finally(() => {
      S.nativeProbe = null;
      if (UI.settings && !UI.settings.hidden && S.settingsTab === "engine") { try { renderSettings(); } catch {} }
    });
  return null;
}
function recheckNativeStatus() {
  if (S.nativeProbe) return;
  S.nativeStatus = null;
  S.nativeFailures = 0; S.nativeTripped = false;
  if (UI.settings && !UI.settings.hidden && S.settingsTab === "engine") { try { renderSettings(); } catch {} }
}
// Turn the browser's terse Native Messaging error into something a person can act on. `status` is
// the probe result, `failure` the message from the last failed native start (either may be empty).
function nativeFailureHint(status, failure) {
  const raw = String((status && status.message) || failure || "").trim();
  const text = raw.toLowerCase();
  const reason = status && status.reason;
  if (reason === "unsupported") {
    return "This page has no Native Messaging access. Reload the extension on the browser's extensions page (the new version needs the \"nativeMessaging\" permission), then press Recheck.";
  }
  // These diagnose, and where the fix is more than "run the installer" they carry the exact command.
  // The row then skips its own installer line, so the same sentence never prints twice.
  if (text.includes("forbidden") || text.includes("does not have permission")) {
    // The browser knows this extension's id and the user cannot see it anywhere else, so hand them
    // the one command that allows this exact copy (the installer finds it by itself only when the
    // profile has already recorded where it was loaded from).
    const id = browserAPI && browserAPI.runtime && browserAPI.runtime.id;
    const allow = id ? `Install Native Engine.bat -ExtensionId ${id}` : "Install Native Engine.bat";
    return `The browser refused the connection: this copy of the extension${id ? ` (${id})` : ""} is not allowed to talk to the helper yet. Run "${allow}", then press Recheck.`;
  }
  if (text.includes("not found") || text.includes("no such native application")) {
    return "The helper is not registered for this browser.";
  }
  if (reason === "timeout" || text.includes("timed out")) {
    return "The helper did not answer in time — antivirus is probably scanning it. Allow it (or exclude %LOCALAPPDATA%\\ChessReview\\native-host), then press Recheck.";
  }
  if (text.includes("exited") || reason === "disconnected") {
    return `The helper started but closed straight away${raw ? ` (browser said: ${raw.slice(0, 160)})` : ""}. Re-run native\\install.ps1 and check that its self-test passes.`;
  }
  return raw ? `Browser said: ${raw.slice(0, 200)}` : "";
}
// One hint line that states plainly what the user gets with the native build right now, including
// when it ISN'T available, so we never imply native Stockfish is running when only WASM is.
//
// Installing is deliberately NOT offered here. A browser page cannot run an installer or register a
// native-messaging host, and there is no release asset to hand out (upstream publishes no releases,
// and this fork's native package is built on version tags), so a download button could only ever
// point at a 404 — which is exactly what the old one did. The single supported door is the one
// Install Native Engine.bat in the project folder: it fetches the official Stockfish 19, verifies
// the pinned SHA-256, installs the helper and registers it for the installed browsers. The row
// names that file and stops there; nothing here is clickable that cannot work.
function nativeStatusRow(status) {
  const hint = nativeFailureHint(status, S.nativeFailure);
  let note = !status.available
    ? (`⚠ Native helper not detected — reviews use the bundled Stockfish 18 NNUE instead. ${hint || ""}`).trim()
    : status.engineConfigured === false
      ? "⚠ Native helper found, but no Stockfish executable is configured for it yet (see native/README.md). Reviews use the bundled Stockfish 18 NNUE until then."
      : S.nativeFailure
        ? `⚠ Native helper found, but its Stockfish failed to start: ${S.nativeFailure}. Check enginePath in config.json (see native/README.md). Reviews use the bundled Stockfish 18 NNUE until then.`
        : status.engine && status.engine.verified === false
          ? `⚠ Native helper is running "${status.engine.name || "an unidentified engine"}" — that is not a verified Stockfish 19 build. Configure the official Stockfish 19 executable (see native/README.md).`
          : `Native helper detected${status.engine && status.engine.name ? ` — ${status.engine.name}` : ""}${status.version ? ` (helper v${status.version})` : ""}.`;
  if (status.available && status.engineConfigured !== false && !(status.capabilities || []).includes(NATIVE_SCORING_CAPABILITY)) {
    note += " ⚠ This helper is older than the Stockfish 19 scoring protocol, so native reviews use the earlier accuracy estimate. Run Install Native Engine.bat again to update it.";
  }
  if (status.available && S.nativeTripped) note += " ⚠ Native failed repeatedly this session — WASM is used until you press Recheck.";
  if (status.available && S.settings.enginePath === "native19" && !S.nativeTripped) note += " Native is much faster than WASM — 2-4 Workers are usually plenty.";
  const kids = [el("span", { class: "set-note" }, note)];
  // When the diagnosis above already carries the exact command, that is the whole instruction.
  if (!status.available && !hint.includes("Install Native Engine.bat")) {
    kids.push(el("div", { class: "set-note" },
      "To install it, double-click ", el("b", {}, "Install Native Engine.bat"),
      " in the Chess Review folder — it fetches the official Stockfish 19, verifies its SHA-256, installs the helper and registers it for your browsers. Then press Recheck."));
  }
  kids.push(el("button", { class: "set-reset inline", onclick: recheckNativeStatus }, "Recheck"));
  kids.push(el("button", {
    class: "set-reset inline",
    // runNativeDiagnostics is async and reports its own failures in the Diagnostics lines; the .catch
    // only covers a rejection from its cleanup, which a plain try/catch around the call would miss.
    onclick: () => { runNativeDiagnostics().catch((e) => console.error("Native diagnostics failed", e)); },
  }, S.nativeDiag && S.nativeDiag.running ? "Testing…" : "Diagnostics"));
  if (S.nativeDiag) {
    kids.push(el("div", { class: "set-note" },
      el("b", {}, "Native diagnostics"),
      ...(S.nativeDiag.lines || []).map((line) => el("div", { style: { margin: "2px 0 0 12px" } }, line)),
      S.nativeDiag.running ? el("div", { style: { margin: "2px 0 0 12px" } }, "…") : null,
    ));
  }
  return el("div", { class: "set-row hint" }, ...kids);
}
// One-shot self-test the user can paste into a bug report: helper version, engine identity, the
// pinned-hash verdict and a real search with timings. Runs on a throwaway engine, changes nothing.
async function runNativeDiagnostics() {
  if (S.nativeDiag && S.nativeDiag.running) return;
  const lines = [];
  S.nativeDiag = { running: true, lines };
  const render = () => { if (UI.settings && !UI.settings.hidden && S.settingsTab === "engine") { try { renderSettings(); } catch {} } };
  render();
  const push = (text) => { lines.push(text); render(); };
  try {
    push("Probing the helper…");
    const probe = typeof probeNativeHost === "function" ? await probeNativeHost() : { available: false, reason: "unsupported" };
    if (!probe.available) { push(`Helper: NOT reachable (${probe.reason}${probe.message ? ` — ${probe.message}` : ""}).`); return; }
    push(`Helper: reachable, v${probe.version || "?"}.`);
    const started = performance.now();
    const eng = new NativeEngine({ uciOptions: {} });
    try {
      await eng.setOptions();
      const info = eng.engineInfo || {};
      push(`Engine: ${info.name || "unnamed"}${info.verified === true ? " (verified Stockfish 19)" : info.verified === false ? " (NOT a verified Stockfish 19)" : " (not confirmed as Stockfish 19)"}`);
      if (info.sha256) push(`Engine SHA-256: ${info.sha256}${info.hashVerified === false ? " (does NOT match the pinned hash!)" : ""}`);
      const t0 = performance.now();
      const res = await eng.analyse("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", 8, 1, null);
      const score = res.score && res.score.cp != null ? `cp ${res.score.cp}` : res.score && res.score.mate != null ? `mate ${res.score.mate}` : "?";
      push(`Search: depth 8 in ${Math.round(performance.now() - t0)} ms — bestmove ${res.bestmove || "(none)"}, score ${score}.`);
      push(`Total: ${Math.round(performance.now() - started)} ms including engine startup. All good.`);
    } finally {
      try { eng.terminate(); } catch {}
    }
  } catch (e) {
    push(`FAILED: ${(e && e.message) || e}`);
  } finally {
    S.nativeDiag.running = false;
    render();
  }
}

function motorSettings() {
  return el("div", {},
    section("Search",
      engineSeg("Analysis lines", "classifyLines", [1, 2, 3, 4], null, ENGINE_INFO.classifyLines),
      engineSlider("Depth", "engineDepth", 8, 22, 1, { info: ENGINE_INFO.engineDepth }),
      engineSlider("Workers", "engineWorkers", 1, 8, 1, { fmt: (v) => v + (v === 1 ? " (single)" : " parallel"), info: ENGINE_INFO.engineWorkers }),
      engineSeg("Panel lines", "engineLines", [1, 2, 3, 4], null, ENGINE_INFO.engineLines),
      el("div", { class: "set-row hint" },
        el("span", { class: "set-note" }, "1 analysis line = fastest, and all the move grades need. More lines steady the accuracy/Elo and pre-fill the panel. Panel lines are searched live as you reach each move.")),
    ),
    section("Move classification",
      el("div", { class: "set-row hint" },
        el("span", { class: "set-note" }, "How move quality is graded, in pawns of evaluation lost vs the engine's best move. Changes re-label the game instantly — no re-analysis.")),
      clsSlider("Good above", "clsGood", 0.1, 1.5, 0.05, { fmt: pawnsFmt, info: ENGINE_INFO.clsGood }),
      clsSlider("Inaccuracy above", "clsInacc", 0.3, 2.5, 0.05, { fmt: pawnsFmt, info: ENGINE_INFO.clsInacc }),
      clsSlider("Blunder above", "clsBlunder", 1.5, 8, 0.1, { fmt: pawnsFmt, info: ENGINE_INFO.clsBlunder }),
      clsSlider("Clear advantage", "clsClearAdv", 1, 5, 0.1, { fmt: pawnsFmt, info: ENGINE_INFO.clsClearAdv }),
      clsSlider("Mistake min. loss", "clsMistakeLoss", 0.5, 3, 0.05, { fmt: pawnsFmt, info: ENGINE_INFO.clsMistakeLoss }),
      clsSlider("Miss tolerance", "clsMissTol", 0, 1.5, 0.05, { fmt: pawnsFmt, info: ENGINE_INFO.clsMissTol }),
    ),
    section("Accuracy points",
      el("div", { class: "set-row hint" },
        el("span", { class: "set-note" }, "These per-move scores are averaged when category-based accuracy is active (Brilliant / Great / Best / Forced / Book are always 100). Win%-based accuracy instead uses the engine evaluations.")),
      clsSlider("Excellent", "accExcellent", 0, 100, 1, { fmt: ptsFmt }),
      clsSlider("Good", "accGood", 0, 100, 1, { fmt: ptsFmt }),
      clsSlider("Inaccuracy", "accInacc", 0, 100, 1, { fmt: ptsFmt }),
      clsSlider("Miss", "accMiss", 0, 100, 1, { fmt: ptsFmt }),
      clsSlider("Mistake", "accMistake", 0, 100, 1, { fmt: ptsFmt }),
      clsSlider("Blunder", "accBlunder", 0, 100, 1, { fmt: ptsFmt }),
    ),
    section("Engine",
      el("div", { class: "set-row" },
        setLabel("Build", ENGINE_INFO.enginePath),
        el("div", { class: "set-seg" },
          el("button", { class: S.settings.enginePath === "nnue" ? "on" : "", onclick: () => setEngineSetting("enginePath", "nnue") }, "Stockfish 18 NNUE"),
          el("button", { class: S.settings.enginePath === "sf19full" ? "on" : "", onclick: () => setEngineSetting("enginePath", "sf19full") }, "Stockfish 19 Full"),
          el("button", { class: S.settings.enginePath === "sf19lite" ? "on" : "", onclick: () => setEngineSetting("enginePath", "sf19lite") }, "Stockfish 19 Lite"),
          el("button", { class: S.settings.enginePath === "native19" ? "on" : "", onclick: () => setEngineSetting("enginePath", "native19") }, "Stockfish 19 (Native)"),
        ),
      ),
      // Display-only comparison, opt-in: the extra engines run on demand for the position in view
      // and never touch the scored review.
      el("div", { class: "set-row" },
        setLabel("Compare builds", "Shows what other engine builds think of the position you are viewing, under the engine lines. Display-only: it never changes accuracy, move categories or the rating."),
        el("div", { class: "set-seg" },
          ...["nnue", "sf19full", "sf19lite"].map((b) =>
            el("button", { class: (S.settings.comparisonBuilds || []).includes(b) ? "on" : "",
              onclick: () => toggleComparisonBuild(b) }, ENGINE_NAME[b])),
          nativeEngineSupported()
            ? el("button", { class: (S.settings.comparisonBuilds || []).includes(NATIVE_BUILD) ? "on" : "",
                onclick: () => toggleComparisonBuild(NATIVE_BUILD) }, ENGINE_NAME[NATIVE_BUILD])
            : null,
        ),
      ),
      // The native helper is an optional per-user install; say plainly whether it was found and what
      // happens otherwise, and let the user re-check after installing it without reloading the page.
      ensureNativeStatus() ? nativeStatusRow(ensureNativeStatus()) : el("div", { class: "set-row hint" },
        el("span", { class: "set-note" }, "Checking the native helper …")),
      // Keep the warning visible when any analysis worker had to use a fallback.
      (S.engineFallbackBuild && S.engineFallbackBuild !== S.settings.enginePath)
        ? el("div", { class: "set-row hint" },
            el("span", { class: "set-note" },
              `⚠ At least one worker couldn't start "${ENGINE_NAME[S.settings.enginePath] || S.settings.enginePath}" and used ${ENGINE_NAME[S.engineFallbackBuild] || S.engineFallbackBuild} instead.`))
        : null,
      el("div", { class: "set-row" },
        setLabel("Rating estimate", ENGINE_INFO.ratingMode),
        el("div", { class: "set-seg" },
          el("button", { class: (S.settings.ratingMode || "context") === "context" ? "on" : "", onclick: () => setRatingMode("context") }, "Use recorded rating"),
          el("button", { class: S.settings.ratingMode === "moves" ? "on" : "", onclick: () => setRatingMode("moves") }, "Moves only"),
        ),
      ),
      el("div", { class: "set-row hint" }, el("span", { class: "set-note" }, scoringNote())),
      // Depth-22 scoring costs 10-20 minutes per game on a WASM build, so the user can explicitly
      // choose the fast earlier estimate instead. Native never shows this: it always runs the public
      // depth-22 model. Toggling it re-analyzes (the settings key changes with the scoring path).
      isSf19Build(S.settings.enginePath) && S.settings.enginePath !== NATIVE_BUILD && !!PUBLIC_CALIB
        ? el("div", { class: "set-row" },
            setLabel("Scoring"),
            el("div", { class: "set-seg" },
              el("button", { class: S.settings.sf19FastEstimate === true ? "" : "on", "aria-pressed": String(S.settings.sf19FastEstimate !== true),
                onclick: () => setEngineSetting("sf19FastEstimate", false) }, "Use the depth-22 public model"),
              el("button", { class: S.settings.sf19FastEstimate === true ? "on" : "", "aria-pressed": String(S.settings.sf19FastEstimate === true),
                onclick: () => setEngineSetting("sf19FastEstimate", true) }, "Use the fast earlier estimate for this build"),
            ))
        : null,
      isSf19Build(S.settings.enginePath) && S.settings.enginePath !== NATIVE_BUILD && !!PUBLIC_CALIB
        ? el("div", { class: "set-row hint" }, el("span", { class: "set-note" },
            "Reviews then run at the Analysis-depth setting (seconds per game) and use the earlier accuracy/rating estimate \u2014 not the public depth-22 model."))
        : null,
      engineSlider("Strength (Skill)", "engineSkill", 0, 20, 1, { fmt: (v) => (v >= 20 ? "Max (20)" : String(v)), info: ENGINE_INFO.engineSkill }),
      engineSlider("Hash (MB)", "engineHash", 16, 256, 16, { fmt: (v) => v + " MB", info: ENGINE_INFO.engineHash }),
      el("div", { class: "set-row hint" },
        el("span", { class: "set-note" }, "Engine build & search options. Changes here re-analyze the game.")),
    ),
    el("button", { class: "set-reset", onclick: resetEngineSettings }, "Reset all engine settings"),
  );
}
// The settings categories (upstream's navigation): one icon-led picker instead of a tab row, so the
// panel can grow without the tabs overflowing. Each category adds its own sections and its own
// "reset all" button.
const SETTINGS_CATEGORIES = [
  { id: "visual", label: "Visual", description: "Make the workspace yours", icon: "palette", render: visualSettings },
  { id: "review", label: "Review & Coach", description: "Commentary, character & reactions", icon: "chat", render: reviewSettings },
  { id: "engine", label: "Engine", description: "Analysis power & rating estimates", icon: "cpu", render: motorSettings },
  { id: "sound", label: "Sound", description: "Every move, your sound", icon: "sound", render: soundSettings },
  { id: "developer", label: "Developer tools", description: "Screen previews & layout files", icon: "code", render: developerSettings },
];
const settingsScroll = new Map();
function selectSettingsCategory(id) {
  if (!SETTINGS_CATEGORIES.some((category) => category.id === id)) return;
  const changed = S.settingsTab !== id;
  settingsScroll.set(S.settingsTab, UI.settings.scrollTop);
  // Sections start closed again when the viewer really moves to another category (upstream keeps
  // this overview behaviour; a setting change in the same category keeps the opened ones).
  if (changed) for (const title of Object.keys(S.setOpen)) S.setOpen[title] = false;
  S.settingsTab = id;
  renderSettings(changed);
  UI.settings.scrollTop = settingsScroll.get(id) || 0;
  UI.settings.querySelector(".set-category .lib-dd-btn")?.focus({ preventScroll: true });
}
// The category picker: one dropdown carrying the current category's icon, name and description.
function settingsCategoryPicker() {
  const current = SETTINGS_CATEGORIES.find((category) => category.id === S.settingsTab) || SETTINGS_CATEGORIES[0];
  const choice = (id, label) => {
    const category = SETTINGS_CATEGORIES.find((item) => item.id === id);
    return el("span", { class: "set-category-choice" },
      el("span", { class: "set-category-icon", "aria-hidden": "true" }, icon(category.icon)),
      el("span", { class: "set-category-copy" }, el("span", { class: "set-category-name" }, label),
        el("span", { class: "set-category-description" }, category.description)));
  };
  const field = ddField(S.settingsTab, SETTINGS_CATEGORIES.map(({ id, label }) => [id, label]), selectSettingsCategory, choice);
  field.classList.add("set-category");
  const button = field.querySelector(".lib-dd-btn"), menu = field.querySelector(".lib-dd-menu");
  button.setAttribute("aria-label", "Settings category: " + current.label);
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-controls", "settingsCategoryMenu");
  menu.id = "settingsCategoryMenu"; menu.setAttribute("role", "menu"); menu.setAttribute("aria-label", "Settings categories");
  // The top layer keeps this overlay outside the scrolling panel's clipping bounds.
  if (menu.showPopover) menu.setAttribute("popover", "manual");
  [...menu.children].forEach((option, index) => {
    const category = SETTINGS_CATEGORIES[index];
    option.dataset.category = category.id;
    option.setAttribute("role", "menuitemradio");
    option.setAttribute("aria-checked", String(category.id === S.settingsTab));
    // No tabindex="-1" here (upstream's menu carries its own roving focus; this fork's ddField has
    // none), so a keyboard user can Tab from the button into the options and press Enter.
    option.setAttribute("aria-controls", "settingsCategoryContent");
    option.append(el("span", { class: "set-category-check", "aria-hidden": "true" }, category.id === S.settingsTab ? "✓" : ""));
  });
  field.addEventListener("focusout", (event) => {
    // During native pointer focus changes activeElement can briefly be body; relatedTarget keeps the
    // menu open while focus moves into it.
    if (field.contains(event.relatedTarget)) return;
    field.classList.remove("open");
    button.setAttribute("aria-expanded", "false");
    field.querySelector(".lib-dd-menu[popover]")?.hidePopover?.();
  });
  return field;
}
function renderSettings(animate = false) {
  closeArrowColorPicker();
  const category = SETTINGS_CATEGORIES.find((item) => item.id === S.settingsTab) || SETTINGS_CATEGORIES[0];
  S.settingsTab = category.id;
  const scroll = UI.settings.scrollTop; // keep scroll position when a setting changes
  const content = category.render();
  content.id = "settingsCategoryContent";
  content.classList.add("set-category-content");
  content.setAttribute("role", "region");
  content.setAttribute("aria-label", category.label + " settings");
  // A short entrance cascade when switching category; reduced-motion users get it via CSS opt-out.
  content.dataset.enter = String(animate);
  [...content.children].forEach((child, index) => child.style.setProperty("--set-order", Math.min(index, 5)));
  UI.settings.replaceChildren(settingsCategoryPicker(), content);
  UI.settings.scrollTop = scroll;
  positionSettings();
}
function positionSettings() {
  if (!UI.settings || UI.settings.hidden) return;
  // Keep the popover anchored to the right edge, beneath its toolbar button. Tying this
  // offset to the analysis panels made it drift left on wide windows and briefly reuse
  // stale panel geometry when the automatic/custom layout was reset.
  UI.settings.style.right = window.innerWidth <= 520 ? "" : "24px";
  // An open category menu lives in the top layer; keep it under its button.
  const picker = UI.settings.querySelector(".set-category.open");
  if (picker) positionSettingsDropdown(picker);
}
async function toggleSettings() {
  closeArrowColorPicker();
  closeOpenDropdowns();
  UI.settings.hidden = !UI.settings.hidden;
  if (!UI.settings.hidden) renderSettings();
}

/* ---------------- Credits & attributions ----------------
   The legal disclaimer and third-party asset credits live here, behind the
   info button in the top bar — kept out of the way but one click from anywhere. */
const CREDITS = [
  {
    title: "Move classifier — Brilliant-Chess",
    by: "Delo (wdeloo); adapted for Chess Review. Copyright © 2025 Delo.",
    lic: "MIT",
    note: "Full copyright and licence notice in THIRD_PARTY_NOTICES.md.",
    href: "https://github.com/wdeloo/Brilliant-Chess",
  },
  {
    title: "Chess pieces — Cburnett",
    by: "Colin M.L. Burnett (“Cburnett”), distributed by Lichess.",
    lic: "GPLv2+",
    href: "https://github.com/lichess-org/lila/tree/master/public/piece/cburnett",
  },
  {
    title: "Chess pieces — Merida",
    by: "Armando Hernández Marroquín, distributed by Lichess.",
    lic: "GPLv2+",
    href: "https://github.com/lichess-org/lila/tree/master/public/piece/merida",
  },
  {
    title: "Board & move sounds",
    by: "Lichess sound set (lila)",
    lic: "Licensed",
    href: "https://github.com/lichess-org/lila/blob/master/LICENSE",
  },
  {
    title: "Stockfish 19 Lite",
    by: "Lite single-threaded Stockfish.js 19.0.0 by Nathan Rugg (“nmrugg”), © 2026 Chess.com, LLC; lite network by sscg13; based on the Stockfish team's engine.",
    lic: "GPLv3",
    href: "https://github.com/nmrugg/stockfish.js/tree/v19.0.0",
  },
  {
    title: "Stockfish 18 NNUE (default)",
    by: "NNUE build © Chess.com, LLC — distributed as JS/WASM via Nathan Rugg’s (“nmrugg”) Stockfish.js.",
    lic: "GPLv3",
    href: "https://github.com/nmrugg/stockfish.js/tree/v18.0.0",
  },
  {
    title: "Chess engine — upstream",
    by: "Official Stockfish by T. Romstad, M. Costalba, J. Kiiski, G. Linscott & contributors.",
    lic: "GPLv3",
    href: "https://github.com/official-stockfish/Stockfish",
  },
  {
    title: "Neural networks (NNUE)",
    by: "Stockfish team and network contributors; Stockfish 18's lite network by Linmiao Xu (“linrock”).",
    lic: "GPLv3",
    href: "https://tests.stockfishchess.org/nns",
  },
];
const CONTRIBUTORS = [
  { name: "aciokie", username: "aciokie", role: "Contributor" },
  { name: "neuroflowinfinix", username: "neuroflowinfinix", role: "Coach clarity and asm.js cleanup ideas (PR #10)" },
  { name: "Kristian Julsgaard", username: "Julsgaard", role: "Contributor" },
  { name: "Arthur Guedes", username: "arthurhguedes", role: "Contributor" },
  { name: "T-Julsgaard", username: "T-Julsgaard", role: "Maintainer" },
];
// This fork's repo (source, licence, attributions) and the original project it was forked from.
// The credits keep both visible: the fork is not presented as the original work.
const REPO_URL = "https://github.com/aciokie/Chess-Review";
const UPSTREAM_REPO_URL = "https://github.com/T-Julsgaard/Chess-Review";
function openCredits() {
  document.querySelector(".credits-overlay")?.remove();
  const close = () => { overlay.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };

  const contributors = el("section", { class: "credits-team", "aria-label": "Contributors & Maintainers" },
    el("h4", {}, "Contributors & Maintainers"),
    ...CONTRIBUTORS.map((person) =>
      el("a", { class: "credit-person", href: "https://github.com/" + person.username, target: "_blank", rel: "noopener noreferrer" },
        el("span", { class: "credit-title" }, person.name),
        el("span", { class: "credit-by" }, person.role),
      ),
    ),
  );
  const entries = [...CREDITS].reverse().map((c) =>
    el("a", { class: "credit-row", href: c.href, target: "_blank", rel: "noopener noreferrer" },
      el("div", { class: "credit-main" },
        el("div", { class: "credit-title" }, c.title),
        el("div", { class: "credit-by" }, c.by),
        c.note ? el("div", { class: "credit-note" }, c.note) : null,
      ),
      el("span", { class: "credit-lic" }, c.lic),
    ),
  );

  // Prominent source-code link at the very top — the canonical answer to "how do I get the source".
  const sourceRow = el("a", { class: "credits-source", href: REPO_URL, target: "_blank", rel: "noopener noreferrer" },
    el("div", { class: "credit-main" },
      el("div", { class: "credit-title" }, "Source code on GitHub"),
      el("div", { class: "credit-by" }, "Free & open source (GPLv3)"),
    ),
    icon("share"),
  );

  const card = el("div", { class: "credits-card", role: "dialog", "aria-label": "Credits and attributions" },
    el("div", { class: "credits-head" },
      el("h3", {}, "Credits & attributions"),
      el("button", { class: "icon-btn", title: "Close", onclick: close }, icon("close")),
    ),
    sourceRow,
    el("p", { class: "credits-disclaimer" },
      "Chess Review is an independent, unofficial tool. It is not affiliated with, endorsed by, " +
      "or sponsored by Chess.com or Lichess.",
      el("br"),
      "All trademarks belong to their respective owners."),
    el("div", { class: "credits-list" }, contributors, ...entries),
    el("div", { class: "credits-foot" },
      "Licences and unresolved permissions are shown above. Tap a row for the source.",
      el("div", { class: "credits-foot-links" },
        el("a", { href: REPO_URL + "/blob/main/LICENSE", target: "_blank", rel: "noopener noreferrer" }, "Full license (GPLv3)"),
        " · ",
        el("a", { href: REPO_URL + "/blob/main/ATTRIBUTIONS.md", target: "_blank", rel: "noopener noreferrer" }, "All attributions"),
        " · ",
        el("a", { href: UPSTREAM_REPO_URL, target: "_blank", rel: "noopener noreferrer" }, "Original project (T-Julsgaard)"),
      ),
    ),
  );

  const overlay = el("div", { class: "credits-overlay", onclick: (e) => { if (e.target === overlay) close(); } }, card);
  document.body.append(overlay);
  document.addEventListener("keydown", onKey);
}
async function setSetting(key, value) {
  S.settings[key] = value;
  await browserAPI.storage.local.set({ settings: settingsForStorage() });
  applySettings();
  if (key === "pieceStyle") buildBoard();
  if (key === "mlStyle" || key === "badgeStyle") renderMoves();
  if (key === "evalView" || key === "graphStyle" || key === "graphDesign" || key === "barStyle" || key === "showTiming") { renderEvalBar(); renderGraph(); }
  if (key === "bestArrow") renderBestArrow();
  if (key === "showThreat") renderThreatArrow();
  if (key === "engineExplanations" || key === "loaderStyle") renderReview();
  // The coach-panel disc reads these at render time — repaint the panel so the change shows.
  // reviewMode joins: the commentary column's styling is chosen at render time too.
  if (key === "badgeAppearance" || key === "badgeFont" || key === "badgeSymbols" || key === "reviewMode") renderReview();
  // The board's mate badge lives outside the render cycle — refresh its layer in place.
  if (key === "checkmateBadge") refreshMateBadgeStyle();
  if (key === "loaderStyle") renderStats();
  if (key === "uiAnim" && value === false) overviewReveal.stop();
  // Propagate a launch-shortcut change to the background service worker so it can
  // re-register the chrome.commands shortcut (manifest value is static; this overrides it).
  if (key === "shortcutLaunch") {
    try { browserAPI.runtime.sendMessage({ type: "updateCommandShortcut", command: "analyze-current", shortcut: value }); } catch {}
  }
  if (UI.settings && !UI.settings.hidden) renderSettings();
}
// Engine setting: save, discard the live engine (new build/options), and re-analyze.
// Switching the rating mode only needs a re-analysis when the saved observations lack the rating
// evidence the other mode reads (or while a review is still running); otherwise it just re-scores.
async function setRatingMode(value) {
  S.settings.ratingMode = value;
  await browserAPI.storage.local.set({ settings: settingsForStorage() });
  const reanalyze = !S.meta?.explore
    && (S.analyzing || (reviewUsesPublicScoring() && !publicEvidenceUsable(S.bests)));
  if (reanalyze) scheduleReanalyze();
  else { computeDerived(); renderStats(); renderReview(); }
  if (UI.settings && !UI.settings.hidden) renderSettings();
}
// What scores the current build/settings combination, in plain words, for the Engine tab.
function scoringNote() {
  const build = S.activeEngineBuild || S.settings.enginePath;
  if (!PUBLIC_CALIB) return "Public scoring models could not be loaded, so reviews use the earlier accuracy and rating estimate.";
  if (publicScoringApplies(build, S.settings)) {
    if (!isSf19Build(build)) return "Accuracy and rating use the public Stockfish 18 NNUE model (depth 16, Hash 16 MB, full strength, 1 line).";
    // The native build reaches depth 22 in about a minute or two per game; the WASM builds take
    // 10-20 minutes, so they carry the slow label (their opt-out is the Scoring row above).
    return build === NATIVE_BUILD
      ? "Accuracy and rating use the public Stockfish 19 model (depth-22 exact search, single thread). Depth, hash and strength sliders only affect the live engine panel."
      : "Depth-22 scoring on this build is slow: roughly 10\u201320 minutes per game on one WASM thread. The native Stockfish 19 reaches the same depth in about 1\u20132 minutes and is the strongest build.";
  }
  if (isSf19Build(build) && build !== NATIVE_BUILD && S.settings.sf19FastEstimate === true) {
    return "Fast earlier estimate is on for this build: reviews run at the Analysis-depth setting (seconds per game) and use the earlier accuracy/rating estimate, not the public depth-22 model.";
  }
  if (build === "nnue") return "These engine settings differ from the public Stockfish 18 model's protocol (depth 16, Hash 16 MB, full strength, 1 line), so the earlier accuracy and rating estimate is used. Reset to default to use the public model.";
  if (build === NATIVE_BUILD) {
    if (S.nativeScoring === false) return "The installed native helper is older than the Stockfish 19 scoring protocol, so accuracy and rating use the earlier estimate. Run Install Native Engine.bat again to update it.";
    if (!nativeScoringPossible()) return "The native helper is not available, so a review falls back to the bundled engine and is scored by that build's own model. Depth, hash and strength therefore still matter until it is installed.";
  }
  return "This build has no public scoring model, so accuracy and rating use the earlier estimate.";
}
// Side-by-side comparison is display-only, so toggling a build never re-analyses the game: it drops
// the stale per-position results (a different set of engines) and re-requests the position in view.
async function toggleComparisonBuild(build) {
  if (!isComparableBuild(build)) return;
  const current = Array.isArray(S.settings.comparisonBuilds) ? S.settings.comparisonBuilds : [];
  S.settings.comparisonBuilds = (current.includes(build)
    ? current.filter((b) => b !== build)
    : [...current, build]).filter(isComparableBuild);
  S.engineComparison = null;
  S.engineComparisonIdx = null;
  comparisonCache.clear();
  await browserAPI.storage.local.set({ settings: settingsForStorage() });
  renderEngineCurrent();
  requestEngineComparison();
  if (UI.settings && !UI.settings.hidden) renderSettings();
}
async function setEngineSetting(key, value) {
  const keyBefore = analysisSettingsKey();
  S.settings[key] = value;
  // Imported analysis may temporarily use a selected depth. An explicit Engine-tab depth change
  // becomes the new user preference; unrelated setting writes must preserve the saved depth.
  rememberExplicitSetting(key, value);
  // The scores of a finished review (or one still running on the same fixed protocol) are unaffected
  // when the settings key is unchanged, so keep its results and the build label instead of restarting.
  const sameScores = keyBefore === analysisSettingsKey() && key !== "enginePath"
    && (!S.analyzing || (S.evalEngines || []).every(e => isSf19Build(e?.buildKey)));
  if (!sameScores) { S.engineFallbackBuild = null; S.activeEngineBuild = null; }
  await browserAPI.storage.local.set({ settings: settingsForStorage() });
  resetLiveEngine();
  invalidateVariationEvals();
  // The helper engine (threat preview / practice judging) must also be rebuilt with the new
  // build/options, and any cached threat arrows recomputed.
  if (S.helperEngine) { try { S.helperEngine.terminate(); } catch {} S.helperEngine = null; }
  S.threatCache.clear();
  // In analysis mode: reset the variation's cached evals, so they're recomputed with new options.
  if (S.analysisMode && S.variation) {
    requestLiveEval();
  }
  // Classification always searches a single line now, and the engine panel fills extra candidate
  // lines on demand for the position you're viewing. So the line-count settings (panel "Lines",
  // fast-mode lines/toggle) are purely a display choice — they never require re-analysis; just
  // refresh the panel (which kicks off an on-demand search if more lines are wanted).
  const lineKey = key === "engineLines" || key === "fastLines" || key === "fastAnalysis";
  const displayOnly = lineKey && !S.analyzing;
  // Pool size never changes a finished review's scores; only a review in progress must restart to use it.
  const poolOnly = key === "engineWorkers" && !S.analyzing;
  if (!displayOnly && !poolOnly && !sameScores && !S.meta?.explore) scheduleReanalyze();
  renderEngineCurrent();
  // More (or fewer) candidate lines change what is worth warming; a finished review restarts the
  // warm-up here, a running one resumes after its batch (startAnalysis stopped the old job).
  stopPanelPrecalculation();
  schedulePanelPrecalculation();
  if (UI.settings && !UI.settings.hidden) renderSettings();
}
function applySettings() {
  const r = document.documentElement;
  // Only the dark theme is supported now - force it (also for old saved "light").
  S.settings.theme = "dark";
  r.setAttribute("data-theme", "dark");
  r.setAttribute("data-density", S.settings.density);
  // The Dopamine mode's CSS hangs off this attribute (lib/review-effects.css); leaving it
  // also stops any in-flight effect the moment the mode (or the animations) switches off.
  const dopamine = S.settings.reviewMode === "dopamine";
  r.dataset.reviewMode = dopamine ? "dopamine" : "normal";
  if (!dopamine || S.settings.uiAnim === false) reviewEffects.clear();
  const a = S.settings.accent === "custom"
    ? accentFromHex(S.settings.accentCustom)
    : (ACCENTS[S.settings.accent] || ACCENTS["#7fb45f"]);
  r.style.setProperty("--accent", a.accent);
  r.style.setProperty("--accent-strong", a.strong);
  r.style.setProperty("--accent-ink", a.ink);
  const bt = S.settings.boardTheme === "custom"
      ? customBoardColors()
      : (BOARD_THEMES[S.settings.boardTheme] || BOARD_THEMES.maple);
  r.style.setProperty("--sq-light", bt[0]);
  r.style.setProperty("--sq-dark", bt[1]);
  r.style.setProperty("--badge-scale", S.settings.badgeScale ?? 1);
  r.style.setProperty("--ip-font", (S.settings.insightFont ?? 13) + "px");
  r.style.setProperty("--coord-size", (S.settings.coordSize ?? 12) + "px");
  r.classList.toggle("hide-coords", S.settings.showCoords === false);
  clearBoardArt(UI.boardWrap && UI.boardWrap.querySelector(".board"));
  applyBoardFrame(UI.boardWrap && UI.boardWrap.querySelector(".board"));
  applyBackground();
}
// Bundled background presets (relative to the extension's analysis page).
const BG_PRESETS = { slate: "backgrounds/bg-slate.webp" };
const BG_TILE_PX = { small: 240, medium: 440, large: 760 };
// Paint the chosen background on the .app shell. "color" paints an HSL tone (with a faint top
// vignette, like the original gradient); a preset/custom image is shown stretched ("cover") or
// repeated ("tile"). Anything unrecognised clears the inline image so the CSS gradient shows.
function applyBackground() {
  const app = document.querySelector(".app");
  if (!app) return;
  if (S.settings.bg === "color") {
    const h = S.settings.bgHue ?? 45, s = S.settings.bgSat ?? 14, l = S.settings.bgLight ?? 7;
    // base tone at the bottom, ~5% lighter toward the top edge for a subtle sense of depth
    app.style.backgroundImage = `radial-gradient(120% 80% at 50% -10%, hsl(${h} ${s}% ${Math.min(100, l + 5)}%), hsl(${h} ${s}% ${l}%) 60%)`;
    app.style.backgroundSize = app.style.backgroundRepeat = app.style.backgroundPosition = "";
    return;
  }
  // "Dark" — a fixed near-black tone (no image file; replaces the old "Dark oak" preset).
  if (S.settings.bg === "olive") {
    app.style.backgroundImage = "radial-gradient(120% 80% at 50% -10%, #141414, #0a0a0a 60%)";
    app.style.backgroundSize = app.style.backgroundRepeat = app.style.backgroundPosition = "";
    return;
  }
  const url = S.settings.bg === "custom" ? (S.settings.bgCustom || null) : BG_PRESETS[S.settings.bg] || null;
  if (!url) {
    app.style.backgroundImage = app.style.backgroundSize = app.style.backgroundRepeat = app.style.backgroundPosition = "";
    return;
  }
  app.style.backgroundImage = `url("${url}")`;
  if (S.settings.bgFit === "tile") {
    const w = BG_TILE_PX[S.settings.bgTile] || BG_TILE_PX.medium;
    app.style.backgroundSize = w + "px auto";   // keep the image's aspect ratio while repeating
    app.style.backgroundRepeat = "repeat";
    app.style.backgroundPosition = "top left";
  } else {
    app.style.backgroundSize = "cover";
    app.style.backgroundRepeat = "no-repeat";
    app.style.backgroundPosition = "center";
  }
}
// Custom upload: read an image file as a data URL, store it, and switch to it.
function uploadBackground() {
  const inp = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp", style: { display: "none" } });
  inp.addEventListener("change", () => {
    const f = inp.files && inp.files[0];
    if (!f) { inp.remove(); return; }
    if (f.size > 25 * 1024 * 1024) { toast("That image is very large (>25 MB) — try a smaller one."); inp.remove(); return; }
    const rd = new FileReader();
    rd.onload = async () => {
      S.settings.bgCustom = String(rd.result);
      S.settings.bg = "custom";
      await browserAPI.storage.local.set({ settings: settingsForStorage() });
      applySettings();
      if (UI.settings && !UI.settings.hidden) renderSettings();
    };
    rd.onerror = () => toast("Couldn't read that image.");
    rd.readAsDataURL(f);
    inp.remove();
  });
  document.body.append(inp);
  inp.click();
}
// Current boards use flat colors only. Clear image-based styling left by older versions.
function clearBoardArt(boardEl) {
  if (!boardEl) return;
  boardEl.classList.remove("cc-board");
  boardEl.style.backgroundImage = "";
  boardEl.style.backgroundSize = "";
}

/* ---------------- Board frame + coordinates on the frame ----------------
   The frame is a transparent border on .board painted by a background gradient. Everything that is
   absolutely positioned inside the board (arrows, classification badges, the promotion picker, the
   coordinates) resolves against the padding box, so the playing area is exactly where it always was
   and the frame only occupies the border ring. With "Coordinates: on the frame" the a-h / 1-8 labels
   are printed along that ring instead of inside the corner squares (and follow a board flip). */
// What the board should carry, from the settings and the flip state. Pure, so it can be unit-tested.
function boardFramePlan(settings = S.settings, flipped = S.flipped) {
  const frame = BOARD_FRAMES.includes(settings.boardFrame) ? settings.boardFrame : "wood";
  const on = frame !== "off";
  return {
    frame,
    on,
    outside: on && settings.coordsOutside !== false && settings.showCoords !== false,
    files: flipped ? [...COORD_FILES].reverse() : COORD_FILES.slice(),
    ranks: flipped ? [...COORD_RANKS].reverse() : COORD_RANKS.slice(),
  };
}
// Apply that plan to a freshly built or already mounted board element.
function applyBoardFrame(board) {
  if (!board) return;
  const plan = boardFramePlan();
  board.classList.toggle("framed", plan.on);
  board.classList.toggle("frame-wood", plan.frame === "wood");
  board.classList.toggle("frame-accent", plan.frame === "accent");
  board.classList.toggle("coords-outside", plan.outside);
  // Rebuilt rather than reused: the labels reverse when the board is flipped.
  const old = board.querySelector(".coords-out");
  if (old) old.remove();
  if (!plan.outside) return;
  const row = (cls, values) => el("div", { class: cls }, ...values.map((v) => el("span", {}, String(v))));
  board.append(el("div", { class: "coords-out" },
    row("co-files", plan.files), row("co-ranks", plan.ranks)));
}
// The playing area of the board (its padding box) rather than the whole element: with a decorative
// frame the element is larger than the 8x8 grid, and the pointer/drag geometry must ignore the frame.
function boardInner(board) {
  const r = board.getBoundingClientRect();
  const l = board.clientLeft || 0, t = board.clientTop || 0;
  return { left: r.left + l, top: r.top + t,
    width: Math.max(0, r.width - 2 * l), height: Math.max(0, r.height - 2 * t) };
}

/* ---------------- Practice your mistakes ----------------
   Replays the game and stops at every position where YOU (S.meSide) blundered/mistook/missed,
   asking you to find a better move. A move passes only if it's Best/Excellent (or better);
   otherwise you try again. Between solves it fast-rolls through the intervening moves rather
   than teleporting, so you keep the thread of the game. */
function practiceSpots() {
  const out = [];
  for (let i = 1; i <= S.total; i++) {
    if (S.positions[i].color !== S.meSide) continue;
    const cls = S.classif[i];
    if ((cls === "blunder" || cls === "mistake" || cls === "miss")
        && S.bests[i - 1] && S.bests[i - 1].lines && S.bests[i - 1].lines.length) out.push(i);
  }
  return out;
}

// Persist the positions that made this review difficult. A stable game/ply key prevents
// repeated library saves or background annotation refreshes from creating duplicate cards.
function saveReviewMistakesForCurrentGame() {
  const gameId=currentGameId();
  if(!gameId)return Promise.resolve(0);
  const entries=collectReviewMistakes({
    gameId,pgn:S.pgn,player:S.meSide,positions:S.positions,classifications:S.classif,
    bests:S.bests,motifs:S.motifs,opening:S.opening?.name||'',date:S.headers.UTCDate||S.headers.Date||'',
    url:S.meta?.url||'',now:Date.now()
  });
  const signature=entries.map(item=>item.id+':'+item.category+':'+item.solution.join(',')).join('|');
  if(S._mistakeTrainingSavedGame===gameId&&S._mistakeTrainingSignature===signature)return Promise.resolve(0);
  if(S._mistakeTrainingSavePromise?.gameId===gameId&&S._mistakeTrainingSavePromise?.signature===signature)return S._mistakeTrainingSavePromise.promise;
  if(!entries.length){S._mistakeTrainingSavedGame=gameId;S._mistakeTrainingSignature=signature;return Promise.resolve(0);}
  const write=async()=>{
    const saved=(await browserAPI.storage.local.get(MISTAKE_TRAINING_KEY))[MISTAKE_TRAINING_KEY];
    const merged=mergeReviewMistakes(saved,entries);
    await browserAPI.storage.local.set({[MISTAKE_TRAINING_KEY]:merged});
    S._mistakeTrainingSavedGame=gameId;S._mistakeTrainingSignature=signature;
    return entries.length;
  };
  const locks=globalThis.navigator?.locks;
  const promise=(locks?.request?locks.request('chess-review-mistake-training',write):write());
  S._mistakeTrainingSavePromise={gameId,signature,promise};
  return promise.finally(()=>{if(S._mistakeTrainingSavePromise?.promise===promise)S._mistakeTrainingSavePromise=null;});
}
function startPractice() {
  if (S.analyzing || S.practice) return;
  if (S.analysisMode) exitAnalysis();
  if (S.autoTimer) { clearInterval(S.autoTimer); S.autoTimer = null; }
  const spots = practiceSpots();
  if (!spots.length) { toast("No mistakes to practice — clean game!"); return; }
  S.practice = { spots, i: 0, solving: false, busy: false, rolling: false, rollT: null, advancing: false };
  S.selectedSq = null;
  renderStats();
  // Replay from wherever the user currently is to the first mistake — forward if it's ahead,
  // backward if they've already moved past it (no more fixed jump near the opening).
  practiceRoll(spots[0] - 1, practiceEnterSolve);
}
function clearDemoTimers() {
  const p = S.practice; if (!p || !p.demoT) return;
  for (const t of p.demoT) clearTimeout(t);
  p.demoT = [];
}
function removeMoveCallout() {
  const co = UI.boardWrap && UI.boardWrap.querySelector(".move-callout");
  if (co) co.remove();
}
function exitPractice() {
  if (!S.practice) return;
  if (S.practice.rollT) clearTimeout(S.practice.rollT);
  clearDemoTimers();
  S.practice = null;
  S.practiceHint = null;
  S.selectedSq = null;
  removeMoveCallout();
  renderStats(); paintBoard(); renderEvalBar(); renderPlayers();
  renderControls(); renderReview(); renderMoves(); renderGraph(); renderEngineCurrent();
}
function finishPractice() {
  markCurrentSolved();   // every mistake re-solved → this game is now "solved"
  exitPractice();
  toast("Practice complete — well done!");
}
// Mark the current game as solved in the library (after completing its practice).
function markCurrentSolved() {
  return updateLibraryRecord(currentGameId(), {solved: true});
}
// Replay roll: step from the CURRENT position to `target`, forward or backward, playing the
// move tick each step (lightweight renders only, so it stays snappy). Calls done() on arrival.
function practiceRoll(target, done) {
  const p = S.practice; if (!p) return;
  p.solving = false; p.rolling = true;
  target = Math.max(0, Math.min(S.total, target));
  paintBoard(); renderEvalBar(); renderMoves(); renderGraph(); renderControls(); renderReview();
  const step = () => {
    if (!S.practice) return;
    if (S.idx === target) { S.practice.rolling = false; done(); return; }
    S.idx += S.idx < target ? 1 : -1;
    paintBoard(); renderEvalBar(); renderMoves(); renderGraph();
    playMoveSound(S.idx);
    S.practice.rollT = setTimeout(step, 95);
  };
  if (S.idx === target) { p.rolling = false; done(); }
  else p.rollT = setTimeout(step, 240);
}
// We've rolled to the position right before the mistake. Reset per-spot state and replay the
// actual wrong move (so the player remembers what they did) before handing control over.
function practiceEnterSolve() {
  const p = S.practice; if (!p) return;
  const solvePos = p.spots[p.i] - 1;
  clearDemoTimers(); removeMoveCallout();
  S.idx = solvePos;
  p.solving = false; p.busy = false; p.fails = 0; p.hinted = false; p.coachTyped = false; p.advancing = false; p.demoing = true;
  p.demoT = [];
  S.selectedSq = null;
  S.practiceHint = null;
  paintBoard(); renderEvalBar(); renderPlayers(); renderMoves(); renderGraph();
  renderControls(); renderReview(); renderEngineCurrent();
  practiceDemo(solvePos);
}
// Replay the mistake: pause, slowly play the wrong move (with its category shown on the board),
// flag it as wrong (buzz + red flash), then put the piece back and let the player guess.
function practiceDemo(solvePos) {
  const p = S.practice; if (!p) return;
  const spot = solvePos + 1;
  const mv = S.positions[spot];
  if (!mv || !mv.from || !mv.to) { practiceBeginSolve(solvePos); return; } // nothing to show
  p.demoT.push(setTimeout(() => {
    if (!S.practice) return;
    S.idx = spot;                          // show the position after the wrong move (badge + tint)
    paintBoard(); renderEvalBar(); renderMoves(); renderGraph(); renderControls(); renderReview();
    animateMove(mv.from, mv.to, 620);      // slow slide (category shows as the board badge + the coach text)
    p.demoT.push(setTimeout(() => {
      if (!S.practice) return;
      flashSquares([mv.from, mv.to], "bad");   // signal it was a mistake
      buzzBoard();
      playWrongSound();                        // the same "wrong" cue as a failed attempt, once
      p.demoT.push(setTimeout(() => {
        if (!S.practice) return;
        removeMoveCallout();
        S.idx = solvePos;
        practiceBeginSolve(solvePos);          // piece back → the player's turn to find better
      }, 780));
    }, 760));
  }, 650));
}
function practiceBeginSolve(solvePos) {
  const p = S.practice; if (!p) return;
  S.idx = solvePos;
  p.solving = true; p.demoing = false; p.busy = false;
  S.selectedSq = null; S.practiceHint = null;
  paintBoard(); renderEvalBar(); renderPlayers(); renderMoves(); renderGraph();
  renderControls(); renderReview(); renderEngineCurrent();
}
function practiceAdvance() {
  const p = S.practice; if (!p) return;
  p.i++;
  p.solving = false;
  p.advancing = true;   // keep the "✓ Correct! Moving on…" message during the roll to the next spot
  S.practiceHint = null;
  if (p.i >= p.spots.length) { finishPractice(); return; }
  practiceRoll(p.spots[p.i] - 1, practiceEnterSolve);   // roll from where we are to the next mistake
}
// Flash the from/to squares green (good) or red (bad) as quick feedback.
function flashSquares(names, kind) {
  const cls = kind === "good" ? "flash-good" : "flash-bad";
  for (const n of names) {
    const sq = sqByName[n]; if (!sq) continue;
    sq.classList.add(cls);
    setTimeout(() => sq.classList.remove(cls), 680);
  }
}
// Short "buzz" on the board to make a rejected move feel like a wrong answer (instead of the
// piece just silently snapping back). The class is removed once the keyframes finish.
function buzzBoard() {
  const board = UI.boardWrap && UI.boardWrap.querySelector(".board");
  if (!board) return;
  board.classList.remove("buzz");
  void board.offsetWidth;             // restart the animation if it's still mid-buzz
  board.classList.add("buzz");
  setTimeout(() => board.classList.remove("buzz"), 420);
}
// Reveal the answer for the current practice spot: light up the engine's best move (the piece
// it starts from + its target square) with the analytical highlight.
function showPracticeHint() {
  const p = S.practice; if (!p || !p.solving) return;
  const solvePos = p.spots[p.i] - 1;
  const best = S.bests[solvePos];
  const uci = best && best.bestmove;
  if (!uci) { toast("No hint available for this position."); return; }
  p.hinted = true;
  S.practiceHint = { from: uci.slice(0, 2), to: uci.slice(2, 4) };
  paintBoard(); renderReview();
}
// Paint the practice hint (called from paintBoard so it survives re-renders). The hint just
// lights up the square of the PIECE to move — same red highlight as a right-clicked square — and
// nothing else (no destination, no arrow), so it points you at the piece without giving it all away.
function renderPracticeHint() {
  for (const sq of Object.values(sqByName)) sq.classList.remove("hint-from");
  const h = S.practiceHint; if (!h) return;
  if (sqByName[h.from]) sqByName[h.from].classList.add("hint-from");
}
// Judge a practice attempt instantly from the analysis we already ran — no live engine call.
// Pass if it's the engine's top move, delivers mate, or loses ≤2% winning chance (Excellent or
// better). A move that isn't among the searched top lines is, by definition, worse than every
// line we kept → it can't be Excellent, so it fails immediately.
function judgePass(solvePos, userUci, fenAfter) {
  const best = S.bests[solvePos];
  if (!best || !best.lines || !best.lines.length) return true;        // no data → be lenient
  if (best.bestmove === userUci) return true; // the complete top move, including promotion
  const mover = sideToMove(S.positions[solvePos].fen);
  const term = terminalScore(fenAfter);                               // checkmate/stalemate?
  if (term && moverWin(term, mover) >= 99) return true;               // forcing mate is always best
  const winBefore = winPct(scoreToCp(best.lines[0].score));           // mover's POV
  for (const ln of best.lines) {                                      // measured in the same search
    if ((ln.pv || "").split(" ")[0] === userUci) {
      return Math.max(0, winBefore - winPct(scoreToCp(ln.score))) <= 2;
    }
  }
  return false;                                                       // not a top line → not Excellent
}
function practiceAttempt(from, to, promotion = null) {
  const p = S.practice;
  if (!p || !p.solving) return;
  const solvePos = p.spots[p.i] - 1;
  const fen = S.positions[solvePos].fen;
  // Underpromotion can be the best answer, so ask which piece instead of assuming a queen.
  if (!promotion && needsPromotion(fen, from, to)) {
    askPromotion(fen, from, to, (piece) => {
      if (S.practice === p && p.solving && !p.busy) practiceAttempt(from, to, piece);
    });
    return;
  }
  let c, mv;
  try { c = new Chess(fen); mv = c.move({ from, to, promotion: promotion || "q" }); } catch { mv = null; }
  if (!mv) { S.selectedSq = null; renderSelection(); return; }
  const userUci = mv.from + mv.to + (mv.promotion || "");
  if (judgePass(solvePos, userUci, c.fen())) {
    p.solving = false;              // lock out further attempts until the next spot
    S.practiceHint = null;
    // Visually play the correct move so the piece lands on its square and STAYS there for a beat
    // — confirming the answer instead of snapping straight back.
    const fromSq = sqByName[mv.from], toSq = sqByName[mv.to];
    if (fromSq && toSq) {
      const pieceEl = fromSq.querySelector(".piece, .piece-svg, .piece-img");
      toSq.querySelectorAll(".piece, .piece-svg, .piece-img, .sq-badge").forEach((n) => n.remove());
      if (pieceEl) toSq.append(pieceEl);   // place it instantly on the square you dropped it on (no slide)
      // Castling: the king lands on its square above, but the rook must move too — slide both so
      // the full castle plays out instead of leaving the rook stranded.
      const isCastle = /[kq]/.test(mv.flags || "") || /^[O0]-[O0]/.test(mv.san);
      if (isCastle) {
        const rank = mv.to[1], kingside = mv.to[0] === "g";
        const rookFrom = (kingside ? "h" : "a") + rank, rookTo = (kingside ? "f" : "d") + rank;
        const rfSq = sqByName[rookFrom], rtSq = sqByName[rookTo];
        if (rfSq && rtSq) {
          const rookEl = rfSq.querySelector(".piece, .piece-svg, .piece-img");
          rtSq.querySelectorAll(".piece, .piece-svg, .piece-img").forEach((n) => n.remove());
          if (rookEl) rtSq.append(rookEl);
          if (S.settings.moveAnim) { animateMove(mv.from, mv.to); animateMove(rookFrom, rookTo); }
        }
      }
      // Mark it as the "Best move" to confirm they found a strong move.
      toSq.classList.add("has-badge");
      toSq.append(makeBoardBadge("best"));
    }
    flashSquares([mv.from, mv.to], "good");
    playSanSound(mv.san);
    renderControls(); renderReview();
    setTimeout(() => { if (S.practice === p) practiceAdvance(); }, 1300);
  } else {
    p.fails = (p.fails || 0) + 1;
    flashSquares([mv.from, mv.to], "bad");
    buzzBoard();
    playWrongSound();
    S.selectedSq = null; paintBoard(); renderControls(); renderReview();
  }
}

/* ---------------- Library (left hover-sidebar) ----------------
   Every fully-analyzed game is saved to browserAPI.storage.local under "library". The sidebar
   lives off the left edge and slides in on hover; games can be sorted (recent / your accuracy /
   opponent rating) and filtered (result, time class). Clicking a game re-opens it for analysis. */
// "win" / "loss" / "draw" / "" from the result, relative to the user's side.
function myResult() {
  const res = S.players[S.meSide].result;
  if (res === "1-0") return S.meSide === "w" ? "win" : "loss";
  if (res === "0-1") return S.meSide === "b" ? "win" : "loss";
  if (res && res.includes("1/2")) return "draw";
  return "";
}
// Normalize the game's time class to Bullet / Blitz / Rapid / Classical / Daily.
function gameType() {
  const tc = (S.meta && S.meta.timeClass) || "";
  if (tc) return tc.charAt(0).toUpperCase() + tc.slice(1);
  const control = (S.headers.TimeControl || "").toString();
  if (control.includes("/")) return "Daily";   // correspondence: "1/86400" is one move per day
  const base = parseInt(control.split("+")[0], 10);
  if (!isNaN(base)) {
    if (base < 180) return "Bullet";
    if (base < 600) return "Blitz";
    if (base < 1800) return "Rapid";
    return "Classical";
  }
  return "";
}
// The identity of the game currently open. Derived through the shared canonical helper so every
// game-scoped cache agrees on the key; two different games can never share an id.
function currentGameId() {
  return canonicalGameId({ gameId: S.meta && S.meta.gameId, pgn: S.pgn });
}

// Version of the post-batch key-move annotation. A one-line review saved before it existed has no
// runner-up evidence, so Great and a won-position Brilliant would silently stay Best/Excellent when
// that old save is restored. Bumping the key makes those saves analyse once more instead of being
// shown without the categories.
// 3: SF19 reviews score at depth 22 and annotate at that depth (was 20,000 nodes + depth 16).
// 4: a Good/Inaccuracy sacrifice in a won position can now be Brilliant, so those plies now want a
//    runner-up search that older saves never stored.
// 5: looser won-position limits (runner-up under +8, up to 2.5 pawns lost against the best move), so
//    more plies want a runner-up search; Stockfish 19 Native ranks c4-c5 higher than the WASM builds do.
const ANNOTATION_VERSION = 5;
function analysisSettingsKey() {
  // Stockfish 19 builds are scored by one fixed-node protocol, so depth, hash and strength do not
  // change a finished review's scores (they only matter for the extra annotation lines, i.e. when
  // Analysis lines > 1). Leaving them out lets those settings change without re-running the game.
  const fixed = isSf19Build(S.settings.enginePath) && publicScoringApplies(S.settings.enginePath, S.settings)
    && (S.settings.classifyLines || 1) <= 1;
  // The public model version is part of the key, so refreshed models never reuse older scores. A
  // one-line review also records the annotation generation: it is what decides Great/Brilliant.
  const annotated = (S.settings.classifyLines || 1) <= 1 ? ANNOTATION_VERSION : null;
  return JSON.stringify([S.settings.enginePath, fixed ? null : S.settings.engineDepth, S.settings.classifyLines,
    fixed ? null : S.settings.engineHash, fixed ? null : S.settings.engineSkill, PUBLIC_CALIB?.version || null, annotated]);
}
// A saved review that was scored by a public model must still carry that model's observations (and,
// when a rating needs them, the rating evidence) — otherwise it is re-analyzed rather than shown
// with a mix of scoring methods.
function publicEvidenceUsable(bests) {
  if (!scoringEvidenceComplete(bests, S.total, PUBLIC_CALIB)) return false;
  // The scored search is pinned to MultiPV 1 (the published method records it, and line 1's depth-22
  // score shifts when the search is widened). A review saved while the scoring search was briefly
  // widened is not the evidence the models were fitted on — re-analyse it instead of reusing it.
  const roots = bests.slice(0, S.total);
  if (roots.some(root => isSf19Build(root?.calibration?.build) && Array.isArray(root?.lines) && root.lines.length > 1)) return false;
  if (!needsMovesOnlyEvidence()) return true;
  const engine = isSf19Build(bests[0]?.calibration?.build) ? "sf19" : "sf18";
  const wanted = PUBLIC_CALIB.movesOnly?.[engine]?.candidateVersion;
  return !!wanted && bests.slice(0, S.total).every(root => root?.ratingEvidence?.candidateVersion === wanted);
}

function completeAnalysis(saved, count) {
  return !!saved && Array.isArray(saved.bests) && saved.bests.length === count
    && saved.bests.every(Boolean) && Array.isArray(saved.evals) && saved.evals.length === count
    && saved.evals.every(e => e && (Number.isFinite(e.cp) || Number.isFinite(e.mate)));
}

// A saved review may only be reused when it was scored by the build the user has selected *now*. The
// settings key pins the chosen build, so the case this catches is the fallback: Native was selected
// while no helper was installed, so the review really came from a bundled engine. Without this test
// the key still matches after the helper is installed (the chosen build never changed), and reopening
// the game would keep showing the WASM-scored review — with its accuracy and rating — instead of
// finally using the native engine the user just installed.
function savedReviewMatchesChosenBuild(saved) {
  if (!saved.engineBuild) return true;                    // saved before builds were recorded
  if (!isKnownEngineBuild(saved.engineBuild)) return false;
  return saved.engineBuild === S.settings.enginePath;
}
function canRestoreAnalysis(saved) {
  if (!(completeAnalysis(saved, S.total + 1) && saved.pgn === S.pgn
    && savedReviewMatchesChosenBuild(saved)
    && saved.settingsKey === analysisSettingsKey())) return false;
  // A review made by a build that has a public model must carry that model's observations; a save
  // from before public scoring existed is re-analyzed instead of being shown with the earlier scores.
  const build = saved.engineBuild || S.settings.enginePath;
  return !publicScoringApplies(build, S.settings) || publicEvidenceUsable(saved.bests);
}

/* ---------------- Library write protection ----------------
   Every review context shares the IndexedDB library repository. Per-record read/modify/write
   transactions serialize durable game updates; the Web Lock here also sequences the corresponding
   storage.local analysis-cache index and keeps stale sidebar snapshots from overwriting other tabs. */
const LIBRARY_LOCK = "chess-review-library";
const LIBRARY_MAX = LIBRARY_LIMIT;
const ANALYSIS_CACHE_INDEX = "analysisCacheIndex:v1";
let _libraryWriteQueue = Promise.resolve(); // fallback for environments without navigator.locks
let _libraryRepository = null;
function libraryRepository() {
  if (!_libraryRepository) _libraryRepository = createLibraryStore({storage: browserAPI.storage.local, localOnly: VIEWPORT_PREVIEW});
  return _libraryRepository;
}
let _libraryPageGeneration = 0;
async function refreshLibraryPage({render = true} = {}) {
  const generation = ++_libraryPageGeneration, pageSize = 100;
  const sort = ["accuracy", "rating"].includes(S.libSort) ? S.libSort : "history";
  const status = ["unsolved", "favorite", "brilliant"].includes(S.libSort) ? S.libSort : "";
  const [page, capacity] = await Promise.all([
    libraryRepository().queryPage({offset: S.libPage * pageSize, limit: pageSize, sort,
      result: S.libResult, type: S.libType, status}),
    libraryRepository().capacity(LIBRARY_MAX),
  ]);
  if (generation !== _libraryPageGeneration) return;
  const pageCount = Math.max(1, Math.ceil(page.total / pageSize));
  if (S.libPage >= pageCount) { S.libPage = pageCount - 1; return refreshLibraryPage({render}); }
  S.library = cleanLibrary(page.records);
  S.libraryCount = capacity.total;
  S.libraryFilteredCount = page.total;
  S.libraryRoom = capacity.room;
  S.libraryNonOwnerCount = capacity.nonOwnerCount;
  if (render) { renderLibrary(); computePlaystyle(); }
}
// Storage is user-editable, and a half-written backup can leave a null or a bare value in the list.
// One bad entry used to throw inside the library render and take the whole review with it - including
// the sidebar you would repair it from - so every read is filtered here first.
const cleanLibrary = (value) => (Array.isArray(value) ? value : [])
  .filter((rec) => rec && typeof rec === "object" && typeof rec.id === "string" && rec.id);
let libraryImport = null;
// The library rail's open state, shared by the hover events, the keyboard-accessible tab button,
// the outside-mousedown guard and the import flow (hooks.setOpen). A running import keeps the
// library open so its games can be watched arriving — upstream's rule. `.open` drives the CSS;
// the closed panel is inert, so its controls leave the tab order as well.
function setLibraryOpen(open, { force = false } = {}) {
  if (!open && !force && libraryImport?.pinned()) open = true;
  S.libraryOpen = open;
  const rail = document.getElementById("libraryRail");
  if (!rail) return;
  rail.classList.toggle("open", open);
  const panel = rail.querySelector(".lib-panel");
  if (panel) panel.inert = !open;
  const tab = rail.querySelector(".lib-tab");
  if (tab) tab.setAttribute("aria-expanded", String(open));
}
const libraryImportHooks = {
  // The saved Engine settings, not an imported game's job-scoped profile.
  settings: () => settingsForStorage(),
  workers: () => engineWorkerCount(settingsForStorage().engineWorkers),
  nativeAvailable: async () => {
    if (!nativeEngineSupported()) return false;
    ensureNativeStatus();
    if (S.nativeProbe) await S.nativeProbe;
    return S.nativeStatus ? S.nativeStatus.available === true : null;
  },
  library: () => [],
  libraryRoom: () => S.libraryRoom,
  hasGame: id => libraryRepository().has(id),
  displaced: count => Math.min(S.libraryNonOwnerCount, Math.max(0, S.libraryCount + count - LIBRARY_MAX)),
  openGame: payload => applyGame(payload),
  progress: () => ({pgn: S.pgn, completed: S.completed, total: S.total, analyzing: S.analyzing,
    error: S.analysisError, complete: !S.blank && !S.analysisError && completeAnalysis(S, S.total + 1)}),
  savedId: () => currentGameId(),
  current: () => S.blank || !S.pgn ? null : {pgn: S.pgn, meta: {...S.meta}, ownerStatus: S.ownerStatus, ownerSource: S.ownerSource},
  openSaved: id => libraryRepository().get(id).then(record => record ? openLibraryGame(record) : null),
  restore: game => applyGame(game).catch(() => closeReviewGame()),
  closeGame: () => closeReviewGame(),
  setOpen: open => setLibraryOpen(open),
  now: () => Date.now(),
};
async function writeAnalysisCache(writes, droppedIds = []) {
  const entries = Object.entries(writes || {}).filter(([key]) => key.startsWith("analysis:"));
  const stored = await browserAPI.storage.local.get(ANALYSIS_CACHE_INDEX);
  let index = Array.isArray(stored[ANALYSIS_CACHE_INDEX]) ? stored[ANALYSIS_CACHE_INDEX] : null;
  if (!index) {
    const legacy = await browserAPI.storage.local.get("library");
    const seed = [...S.library, ...(Array.isArray(legacy.library) ? legacy.library : [])];
    const unique = new Map(seed.filter(record => record?.id).map(record => [record.id, record]));
    index = [...unique.values()].sort((a, b) => (Number(b.savedAt) || 0) - (Number(a.savedAt) || 0))
      .slice(0, ANALYSIS_CACHE_LIMIT).map((record, order) => ({id: record.id, usedAt: Number(record.savedAt) || Date.now() - order}));
  }
  const byId = new Map(index.filter(row => row && typeof row.id === "string").map(row => [row.id, row]));
  for (const id of droppedIds) byId.delete(id);
  const newest = Math.max(0, ...[...byId.values()].map(row => Number(row.usedAt) || 0));
  const now = Math.max(Date.now(), newest + 1);
  for (const [key] of entries) byId.set(key.slice("analysis:".length), {id: key.slice("analysis:".length), usedAt: now});
  const ordered = [...byId.values()].sort((a, b) => b.usedAt - a.usedAt);
  const keep = ordered.slice(0, ANALYSIS_CACHE_LIMIT), evicted = ordered.slice(ANALYSIS_CACHE_LIMIT).map(row => row.id);
  await browserAPI.storage.local.set({...writes, [ANALYSIS_CACHE_INDEX]: keep});
  const remove = [...new Set([...droppedIds, ...evicted])].filter(id => id && !keep.some(row => row.id === id));
  if (remove.length) await browserAPI.storage.local.remove(remove.map(analysisCacheKey));
}
function withLibraryWriteLock(task) {
  return navigator.locks?.request
    ? navigator.locks.request(LIBRARY_LOCK, task)
    : (_libraryWriteQueue = _libraryWriteQueue.catch(() => {}).then(task));
}
function updateLibraryRecord(id, patch) {
  return withLibraryWriteLock(async () => {
    const next = await libraryRepository().update(id, patch);
    if (!next) return false;
    await refreshLibraryPage();
    return true;
  }).then(() => true).catch(error => { console.warn("library save failed", error); return false; });
}
function saveLibraryReview(snapshot) {
  return withLibraryWriteLock(async () => {
    const result = await libraryRepository().save(snapshot.rec, snapshot.rec.pgn, {limit: LIBRARY_MAX});
    if (result.dropped.length) await browserAPI.storage.local.remove(result.dropped.map(analysisCacheKey));
    if (!result.record) {
      await writeAnalysisCache({}, result.dropped);
      S.libraryNotice = "This game wasn't saved: the library is full of owner or unidentified games, so none were deleted.";
      await refreshLibraryPage();
      return true;
    }
    S.libraryNotice = "";
    try { await writeAnalysisCache(snapshot.writes, result.dropped); }
    catch (error) {
      // The compact record and PGN are durable even if the bounded, regenerable analysis cache
      // cannot be retained; reopening can re-analyse it instead of blocking the library save.
      S.libraryNotice = "The game was saved, but its analysis cache could not be kept; reopening may re-analyze it.";
      console.warn("[Chess Review] analysis cache was not retained", error);
    }
    await refreshLibraryPage();
    return true;
  }).then(saved => saved).catch(error => { console.warn("library save failed", error); return false; });
}

/* ---------------- Review-save protection (ported from upstream) ----------------
   A failed library write must never lose an analysed review silently. The snapshot is kept until it
   is written: the top bar shows a retry button, and the tab warns before closing while a review is
   still unsaved. */
const _pendingReviewSaves = new Map();
const _savingReviewSnapshots = new WeakMap();
let _reviewSaveRetry = null;
let _reviewSaveWarning = false;
function warnUnsavedReview(event) { if (_pendingReviewSaves.size) { event.preventDefault(); event.returnValue = ""; } }
function renderReviewSaveStatus() {
  if (_pendingReviewSaves.size && !_reviewSaveWarning) { window.addEventListener("beforeunload", warnUnsavedReview); _reviewSaveWarning = true; }
  if (!_pendingReviewSaves.size && _reviewSaveWarning) { window.removeEventListener("beforeunload", warnUnsavedReview); _reviewSaveWarning = false; }
  if (!UI.saveStatus) return;
  const failures = [..._pendingReviewSaves.values()].filter((snapshot) => snapshot.failed);
  const hadFocus = UI.saveStatus.contains(document.activeElement);
  UI.saveStatus.hidden = failures.length === 0;
  if (!failures.length) {
    UI.saveStatus.replaceChildren();
    if (hadFocus) UI.controls?.querySelector("button")?.focus({ preventScroll: true });
    return;
  }
  const busy = !!_reviewSaveRetry || failures.some((snapshot) => _savingReviewSnapshots.has(snapshot));
  if (!UI.saveStatus.firstChild) UI.saveStatus.append(el("span"), el("button", { type: "button", onclick: retryReviewSaves }));
  UI.saveStatus.firstChild.textContent = failures.length === 1 ? "1 review has not been saved." : failures.length + " reviews have not been saved.";
  const retry = UI.saveStatus.querySelector("button");
  retry.textContent = busy ? "Saving…" : "Retry saving";
  retry.setAttribute("aria-disabled", String(busy));
}
async function retryReviewSaves() {
  if (_reviewSaveRetry) return _reviewSaveRetry;
  _reviewSaveRetry = (async () => { for (const snapshot of [..._pendingReviewSaves.values()]) await persistReviewSnapshot(snapshot); })();
  renderReviewSaveStatus();
  try { await _reviewSaveRetry; } finally { _reviewSaveRetry = null; renderReviewSaveStatus(); }
}
function persistReviewSnapshot(snapshot) {
  if (_savingReviewSnapshots.has(snapshot)) return _savingReviewSnapshots.get(snapshot);
  const pending = (async () => {
    const saved = await saveLibraryReview({ ...snapshot, rec: { ...snapshot.rec, solved: !!snapshot.noMistakes || !!S.library.find(game => game.id === snapshot.id)?.solved } });
    snapshot.failed = !saved;
    if (saved) _pendingReviewSaves.delete(snapshot.pendingKey);
    return saved;
  })();
  _savingReviewSnapshots.set(snapshot, pending);
  pending.finally(() => { _savingReviewSnapshots.delete(snapshot); renderReviewSaveStatus(); });
  return pending;
}

// Blunder pattern summary for one side of one game: when blunders happen (phase, material
// situation), what motifs were missed, and which plies. Computed once at save time so the
// Progress page can aggregate across the library without re-reading per-game analysis blobs.
function blunderProfile(side, positions, classif, motifs, evals) {
  const phases = gamePhases(positions);
  const ERRORS = new Set(["inacc", "mistake", "miss", "blunder"]);
  const blunders = [];
  for (let i = 1; i <= positions.length - 1; i++) {
    if (positions[i]?.color !== side) continue;
    const cls = classif?.[i];
    if (!cls || !ERRORS.has(cls)) continue;
    // Material balance before the move: sum piece values for each side.
    // A forced mate has no centipawns: read it as the decisive score it is, not as "equal".
    const before = evals?.[i - 1];
    const beforeCp = before ? scoreToCp(before) : null;
    const meAhead = (side === "w" && beforeCp != null && beforeCp > 50)
      || (side === "b" && beforeCp != null && beforeCp < -50);
    const meBehind = (side === "w" && beforeCp != null && beforeCp < -50)
      || (side === "b" && beforeCp != null && beforeCp > 50);
    const phase = phases[i - 1] || "opening";
    const moveMotifs = (motifs?.[i] || []).map((m) => m.type);
    blunders.push({ ply: i, cls, phase,
      ahead: meAhead, behind: meBehind, equal: !meAhead && !meBehind,
      motifs: moveMotifs, san: positions[i]?.san || "" });
  }
  const byPhase = { opening: 0, middlegame: 0, endgame: 0 };
  const bySituation = { ahead: 0, behind: 0, equal: 0 };
  const byMotif = {};
  for (const b of blunders) {
    byPhase[b.phase] = (byPhase[b.phase] || 0) + 1;
    if (b.ahead) bySituation.ahead++;
    else if (b.behind) bySituation.behind++;
    else bySituation.equal++;
    for (const m of b.motifs) byMotif[m] = (byMotif[m] || 0) + 1;
  }
  return {
    count: blunders.length,
    byPhase, bySituation, byMotif,
    plies: blunders.map((b) => b.ply),
  };
}

function saveToLibrary() {
  try {
    if (!S.pgn || S.meta?.explore || S.total === 0 || S.analyzing || S.analysisError
      || !completeAnalysis(S, S.total + 1)) return;
    const id = currentGameId();
    const opSide = S.meSide === "w" ? "b" : "w";
    // "solved" = no mistakes to practice (clean game) OR practice was already completed before.
    const noMistakes = practiceSpots().length === 0;
    // Tally brilliants so the card can show a count and the library can filter to your own vs the
    // opponent's. classif[i] rates the move into positions[i], played by positions[i].color.
    const brilliantCount = S.classif ? S.classif.filter((c) => c === "brilliant").length : 0;
    const hasBrilliant = brilliantCount > 0;
    const myBrilliant = !!S.classif?.some((c, i) => c === "brilliant" && S.positions[i]?.color === S.meSide);
    // The analyzed side's average 0-10 move grade (null when nothing was graded).
    const gradeFor = (side) => {
      let sum = 0, n = 0;
      for (let i = 1; i <= S.total; i++) {
        if (S.positions[i]?.color !== side) continue;
        const g = S.moveGrades?.[i];
        if (Number.isFinite(g)) { sum += g; n++; }
      }
      return n ? Math.round((sum / n) * 10) / 10 : null;
    };
    // The costliest decision of a side (most severe category first, earliest within one), so the
    // Progress page can deep-link straight to the move that decided the game.
    const worstFor = (side) => {
      for (const cat of ["blunder", "miss", "mistake", "inacc"]) {
        for (let i = 1; i <= S.total; i++) {
          if (S.positions[i]?.color === side && S.classif?.[i] === cat) return { ply: i, cat };
        }
      }
      return null;
    };
    // A PGN with no player headers reviews as "White"/"Black" (pasted movetext, a bare FEN, the Live
    // board). When this review knows which account it is seated for - the launch's myName, else the
    // stored handle - name that seat after the account, so the record still belongs to that account on
    // the Progress page instead of reading as a stranger's game. The opponent keeps the placeholder.
    const account = S.meta?.imported ? "" : String(S.meta?.myName || S.username || "").trim();
    const savedName = (side) => {
      const name = S.players[side].name;
      const placeholder = side === "w" ? "white" : "black";
      if (name && String(name).trim().toLowerCase() !== placeholder) return name;
      return side === S.meSide && account ? account : name;
    };
    const rec = {
      id, savedAt: Date.now(), pgn: S.pgn, meta: S.meta || {},
      ownerStatus: S.ownerStatus || "unknown", ownerSource: S.ownerSource || "unknown",
      meSide: S.meSide,
      myName: savedName(S.meSide), opName: savedName(opSide),
      myAcc: S.acc[S.meSide], opAcc: S.acc[opSide],
      // A compact, versioned summary that the post-game page preview reuses instead of estimating:
      // the review's exact accuracy and its own classifier tally (which also has Brilliant/Great/Book).
      buttonSummary: {
        version: BUTTON_PREVIEW_VERSION,
        accuracy: { w: S.acc.w, b: S.acc.b },
        counts: { w: S.counts?.w || null, b: S.counts?.b || null },
      },
      myRating: parseInt(S.players[S.meSide].rating, 10) || null,
      opRating: parseInt(S.players[opSide].rating, 10) || null,
      // The rating this review estimates for each side (the "≈ N elo" on the board), so Progress
      // reports the review's number instead of only the PGN's platform rating.
      myEstimate: ratingEstimate(S.meSide), opEstimate: ratingEstimate(opSide),
      result: myResult(), type: gameType(),
      eco: S.opening ? S.opening.eco : "", opening: S.opening ? S.opening.name : "",
      date: S.headers.UTCDate || S.headers.Date || "",
      url: (S.meta && S.meta.url) || "",
      hasBrilliant, brilliantCount, myBrilliant,
      // Per-phase accuracy for the analyzed side (opening/middlegame/endgame, null where a phase had
      // too few scored moves) and the game length, so the Progress page can report phases and find a
      // fastest win without re-reading the analysis.
      plies: S.total,
      myPhases: S.phaseAcc?.[S.meSide] || null,
      // Decision tallies per side (from the classifier) and the analyzed side's average move grade,
      // so the Progress page can show a mistake profile and a grade trend without re-reading the
      // (large) per-game analysis blobs. Absent on records saved before these were added.
      myCounts: S.counts?.[S.meSide] || null,
      opCounts: S.counts?.[opSide] || null,
      myGrade: gradeFor(S.meSide),
      opGrade: gradeFor(opSide),
      // The ply of each side's worst decision (null for a clean game), for "jump to the move" links.
      myWorst: worstFor(S.meSide),
      opWorst: worstFor(opSide),
      // Blunder pattern summary for the analyzed side: when and how blunders happen,
      // so the Progress page can surface recurring weaknesses without re-reading the
      // full per-game analysis blobs.
      myBlunders: blunderProfile(S.meSide, S.positions, S.classif, S.motifs, S.evals, PHASES),
    };
    const writes = { [analysisCacheKey(id)]: {
      pgn: S.pgn, settingsKey: analysisSettingsKey(), engineBuild: S.activeEngineBuild,
      evals: S.evals, bests: S.bests, multipv: S.analyzedMultipv,
    } };
    // Keep the snapshot before writing: if the write fails, the review is not lost — the top bar
    // offers a retry and closing the tab warns that a review is still unsaved.
    const pendingKey = S.meta?.gameId ? "game:" + id : "pgn:" + S.pgn;
    const snapshot = { id, pendingKey, rec, writes, noMistakes, failed: false };
    // Mistake training is independent of the game library save: a storage failure in
    // either path must not discard the other. Repeated saves are deduplicated by game/ply.
    saveReviewMistakesForCurrentGame().catch(error=>console.warn("[Chess Review] mistake training save failed",error));
    _pendingReviewSaves.set(pendingKey, snapshot);
    renderReviewSaveStatus();
    return persistReviewSnapshot(snapshot);
  } catch (e) { console.warn("library save failed", e); }
}
// Loading a saved game takes a moment, and only the last one asked for may open. _gameGeneration
// counts the games actually applied, so anything else that opens a game also supersedes a pending one.
let _openRequest = 0, _gameGeneration = 0;
async function openLibraryGame(rec) {
  const request = ++_openRequest;           // also cancels a pending open when the current game is picked
  if (rec.id === currentGameId()) return;   // already open
  const generation = _gameGeneration;
  // PGNs are kept separately in IndexedDB; list rows stay compact and reopen fetches one game by id.
  const storedRecord = await libraryRepository().get(rec.id).catch(() => null);
  rec = storedRecord || rec;
  // Pull the bounded analysis cache so a warm saved game opens instantly; a cache miss re-analyzes.
  let analysis = null;
  try { const s = await browserAPI.storage.local.get(analysisCacheKey(rec.id)); analysis = s[analysisCacheKey(rec.id)] || null; } catch {}
  // Switch in place — no page reload, no black flash. The sidebar stays open (it only closes when
  // the mouse leaves the library area), so you can pick another game right away. Seat it the same way
  // the Progress page does (lib/library-seat.js): a record saved from the opponent's seat opens facing
  // the tracked account, and everything else reproduces the exact perspective it was saved with.
  const flip = libraryFlip(rec, S.username);
  if (request !== _openRequest || generation !== _gameGeneration) return;
  applyGame({ pgn: rec.pgn, ownerStatus: rec.ownerStatus, ownerSource: rec.ownerSource,
    meta: { ...(rec.meta || {}), flip }, source: "library", analysis });
}
// Toggle a game's favorite flag and persist it.
function toggleFav(id) {
  return updateLibraryRecord(id, current => ({fav: !current.fav}));
}
// The repository page is already bounded; this final in-memory pass is limited to at most 100 rows.
// It also keeps helper callers/tests that provide an unfiltered page behaving like the UI.
function libRecords() {
  let records = S.library.slice();
  if (S.libResult !== "all") records = records.filter(record => record.result === S.libResult);
  if (S.libType !== "all") records = records.filter(record => record.type === S.libType);
  if (S.libSort === "unsolved") records = records.filter(record => !record.solved);
  else if (S.libSort === "favorite") records = records.filter(record => record.fav);
  else if (S.libSort === "brilliant") records = records.filter(record => record.hasBrilliant);
  if (S.libSort === "accuracy") records.sort((a, b) => (b.myAcc ?? -1) - (a.myAcc ?? -1));
  else if (S.libSort === "rating") records.sort((a, b) => (b.opRating ?? -1) - (a.opRating ?? -1));
  else records.sort((a, b) => (Number(b.savedAt) || 0) - (Number(a.savedAt) || 0));
  return records;
}

// Re-scan library games for brilliant moves. Rebuilds each game from its stored PGN + analysis and
// re-runs the exact classifier the review uses, so the flag matches what the board already shows.
//
// Classification is CPU-bound (~100ms/game), so this MUST NOT run as a tight synchronous loop: doing
// so froze the tab for ~30s and the button looked stuck on "Scanning…". We therefore yield to the
// event loop between games (progress stays visible and the panel stays responsive).
//
// Every game saved by the current version already carries an explicit boolean hasBrilliant, and only
// games saved before the flag existed lack it — so we process just those. The first run migrates the
// back-catalogue; later runs are instant. A scanned game is always written with a real true/false so
// it is marked done (never re-scanned) even when it has no brilliant.
async function rescanLibraryForBrilliants(onProgress) {
  if (S._rescanning) return { updated: 0, scanned: 0, skipped: 0, pending: 0, total: 0, busy: true };
  S._rescanning = true;
  try {
    const library = cleanLibrary(await libraryRepository().listAll());
    // A record missing the per-side tallies was scanned by an older build, so re-process it too.
    const pending = library.filter((rec) => typeof rec.hasBrilliant !== "boolean"
      || typeof rec.brilliantCount !== "number" || typeof rec.myBrilliant !== "boolean");
    const flags = new Map();
    let scanned = 0, skipped = 0;
    for (let n = 0; n < pending.length; n++) {
      const rec = pending[n];
      try {
        // PGNs are separate from the summary cursor; fetch only the game being rescanned.
        const full = await libraryRepository().get(rec.id);
        // Rebuild the game and require the stored analysis to cover every position.
        // completeAnalysis' count is the number of positions (evals/bests length), NOT a literal.
        const positions = buildPositions(full?.pgn || "");
        const key = analysisCacheKey(rec.id);
        const s = await browserAPI.storage.local.get(key);
        const saved = s[key] || null;
        if (positions.length < 2 || !completeAnalysis(saved, positions.length)) skipped++;
        else {
          // classifyLine only reads this state; ratings and opening are cosmetic here.
          const state = {
            total: positions.length - 1, positions,
            evals: saved.evals, bests: saved.bests,
            players: { w: { rating: rec.myRating || 1500 }, b: { rating: rec.opRating || 1500 } },
            settings: S.settings,
            openingHeader: rec.opening ? { eco: rec.eco, name: rec.opening } : null,
          };
          classifyLine(state);
          const brilliantCount = state.classif.filter((c) => c === "brilliant").length;
          flags.set(rec.id, {
            hasBrilliant: brilliantCount > 0,
            brilliantCount,
            myBrilliant: state.classif.some((c, i) => c === "brilliant" && positions[i]?.color === rec.meSide),
          });
          scanned++;
        }
      } catch { skipped++; }
      if (n + 1 < pending.length) await new Promise((resolve) => setTimeout(resolve, 0));
      if (onProgress) onProgress(n + 1, pending.length);
    }
    // Persist the tallies for every scanned game (real true/false) so it is marked as done.
    const changed = library.filter((rec) => {
      const f = flags.get(rec.id);
      return !!f && (rec.hasBrilliant !== f.hasBrilliant || rec.brilliantCount !== f.brilliantCount || rec.myBrilliant !== f.myBrilliant);
    }).length;
    if (changed) {
      for (const [id, patch] of flags) {
        const current = library.find(record => record.id === id);
        if (current && (current.hasBrilliant !== patch.hasBrilliant || current.brilliantCount !== patch.brilliantCount || current.myBrilliant !== patch.myBrilliant)) {
          await libraryRepository().update(id, patch);
        }
      }
      await refreshLibraryPage();
    }
    return { updated: changed, scanned, skipped, pending: pending.length, total: library.length, busy: false };
  } finally {
    S._rescanning = false;
  }
}
// A sleek custom dropdown (native <select> popups can't be de-blued on Windows). `options` is
// [[value, label], …]. Clicking outside closes it (handled by a global listener in buildUI).
// ddField is the standalone control (button + menu); libDropdown wraps it with an inline label for
// the library rail, and the settings panel reuses ddField on its own so its menus match (no blue).
function ddField(value, options, onChange, renderOption = null) {
  const selected = options.find(([v]) => v === value) || options[0] || ["", "—"];
  const menu = el("div", { class: "lib-dd-menu" },
    ...options.map(([v, t]) => el("button", { class: "lib-dd-opt" + (v === value ? " sel" : ""),
      onclick: (e) => { e.stopPropagation(); onChange(v); } }, renderOption ? renderOption(v, t) : t)));
  const field = el("div", { class: "lib-dd-field" },
    el("button", { class: "lib-dd-btn", "aria-haspopup": "menu", onclick: (e) => {
      e.stopPropagation();
      const willOpen = !field.classList.contains("open");
      closeOpenDropdowns();
      field.classList.toggle("open", willOpen);
      e.currentTarget.setAttribute("aria-expanded", String(willOpen));
      if (willOpen) positionSettingsDropdown(field);
    } }, el("span", { class: "lib-dd-cur" }, renderOption ? renderOption(selected[0], selected[1]) : selected[1]),
      el("span", { class: "lib-dd-chev", html: ICONS.chevron })),
    menu);
  return field;
}
// Close every open themed dropdown — and any top-layer menu a settings picker left open. The
// button's aria-expanded follows, so the state is announced wherever a dropdown closes from.
function closeOpenDropdowns() {
  document.querySelectorAll(".lib-dd-field.open").forEach((d) => {
    d.classList.remove("open");
    d.querySelector(".lib-dd-btn")?.setAttribute("aria-expanded", "false");
    d.querySelector(".lib-dd-menu[popover]")?.hidePopover?.();
  });
}
// Settings category menus open in the top layer so the scrolling panel cannot clip them; setting the
// fixed coordinates directly is the fallback where popover is unavailable (and in tests).
function positionSettingsDropdown(field) {
  if (!field.classList.contains("set-category")) return;
  const menu = field.querySelector(".lib-dd-menu");
  if (!menu) return;
  let popoverOpen = false;
  try { popoverOpen = !!menu.matches(":popover-open"); } catch {}
  if (menu.showPopover && !popoverOpen) menu.showPopover();
  const rect = field.getBoundingClientRect();
  menu.style.left = rect.left + "px";
  menu.style.top = rect.bottom + 6 + "px";
  menu.style.width = rect.width + "px";
}
function libDropdown(label, value, options, onChange) {
  return el("div", { class: "lib-dd" }, el("span", { class: "lib-dd-lbl" }, label), ddField(value, options, onChange));
}
function libCard(r) {
  const curId = currentGameId();
  const rLetter = r.result === "win" ? "W" : r.result === "loss" ? "L" : r.result === "draw" ? "D" : "·";
  const bc = r.brilliantCount ?? (r.hasBrilliant ? 1 : 0);
  return el("div", { class: "lib-card" + (r.id === curId ? " active" : ""), onclick: () => openLibraryGame(r) },
    el("button", { class: "lc-fav" + (r.fav ? " on" : ""), title: r.fav ? "Remove favorite" : "Favorite",
      onclick: (e) => { e.stopPropagation(); toggleFav(r.id); } }, r.fav ? "★" : "☆"),
    el("div", { class: "lc-top" },
      el("span", { class: "lc-result lc-" + (r.result || "none") }, rLetter),
      el("span", { class: "lc-opp" }, "vs " + (r.opName || "?")),
      bc ? el("span", { class: "lc-brilliant" + (r.myBrilliant ? " mine" : ""),
        title: `${bc} brilliant move${bc > 1 ? "s" : ""}${r.myBrilliant ? " (yours)" : ""}` },
        "!!" + (bc > 1 ? ` ×${bc}` : "")) : null,
      r.type ? el("span", { class: "lc-type" }, r.type) : null),
    el("div", { class: "lc-bot" },
      el("span", { class: "lc-acc" }, r.myAcc == null ? "—" : r.myAcc.toFixed(1), el("i", {}, "%")),
      el("span", { class: "lc-status " + (r.solved ? "solved" : "unsolved") }, r.solved ? "Solved" : "Unsolved")));
}
function renderLibrary() {
  if (!UI.libList) return;
  const visible = libRecords();
  if (UI.libCount) UI.libCount.textContent = String(S.libraryCount);
  const pageSize = 100, filteredCount = S.libraryFilteredCount || 0;
  const pages = Math.max(1, Math.ceil(filteredCount / pageSize)), pageStart = S.libPage * pageSize;
  const types = [...new Set(["Bullet", "Blitz", "Rapid", "Classical", "Correspondence", "Daily", ...visible.map(record => record.type)].filter(Boolean))].sort();
  const libSig = JSON.stringify([S.libSort, S.libResult, S.libType, types, S.libraryCount, filteredCount, S.libPage,
    visible.map((r) => [r.id, r.savedAt, r.fav, r.solved, r.hasBrilliant, r.myAcc, r.opAcc, r.result, r.myName, r.opName]), S.libraryNotice]);
  if (UI.libSig === libSig && UI.libList.firstChild) return;
  UI.libSig = libSig;

  const resetPage = () => { S.libPage = 0; refreshLibraryPage().catch(error => console.warn("[Chess Review] library page failed", error)); };
  const setSort = (v) => { S.libSort = v; resetPage(); };
  const setRes  = (v) => { S.libResult = v; resetPage(); };
  const setType = (v) => { S.libType = v; resetPage(); };
  UI.libControls.replaceChildren(
    libDropdown("Sort", S.libSort, [["history", "Most recent"], ["accuracy", "Highest accuracy"], ["rating", "Highest rating"], ["unsolved", "Unsolved"], ["favorite", "Favorites"], ["brilliant", "Brilliants"]], setSort),
    libDropdown("Result", S.libResult, [["all", "All results"], ["win", "Wins"], ["loss", "Losses"], ["draw", "Draws"]], setRes),
    libDropdown("Type", S.libType, [["all", "All types"], ...types.map((t) => [t, t])], setType),
  );

  const children = [];
  const capacityNotice = S.libraryNotice || (S.libraryCount > LIBRARY_MAX
    ? `The library has ${S.libraryCount.toLocaleString()} protected owner or unidentified games, above the ${LIBRARY_MAX.toLocaleString()} soft limit. No such games were deleted.` : "");
  if (capacityNotice) children.push(el("div", {class: "lib-cap-notice", role: "status"}, capacityNotice));
  children.push(el("div", {class: "lib-cache-note"}, `Game records are kept; full analysis is cached for the ${ANALYSIS_CACHE_LIMIT.toLocaleString()} most recently saved games. Older games re-analyze when opened.`));
  if (!filteredCount) {
    children.push(el("div", { class: "lib-empty" },
      S.libraryCount ? "No games match these filters." : "Analyzed games are saved here automatically. Analyze a game to start your library."));
  } else {
    children.push(...visible.map(libCard));
    if (pages > 1) children.push(el("div", {class: "lib-pagination", role: "navigation", "aria-label": "Library pages"},
      el("button", {type: "button", class: "lib-more", disabled: S.libPage === 0,
        onclick: () => { S.libPage--; refreshLibraryPage().catch(error => console.warn("[Chess Review] library page failed", error)); }}, "Previous"),
      el("span", {}, `Page ${S.libPage + 1} of ${pages} · ${pageStart + 1}–${pageStart + visible.length} of ${filteredCount}`),
      el("button", {type: "button", class: "lib-more", disabled: S.libPage >= pages - 1,
        onclick: () => { S.libPage++; refreshLibraryPage().catch(error => console.warn("[Chess Review] library page failed", error)); }}, "Next")));
  }
  UI.libList.replaceChildren(...children);
}

// Compute playstyle stats from the library whenever the library changes.
function computePlaystyle() {
  if (!S.library.length) { S.playstyleStats = null; return; }
  S.playstyleStats = computePlaystyleStats(S.library);
}

// Render the Playstyle panel: aggregated library stats in upstream-style cards.
function renderPlaystyle() {
  const s = S.playstyleStats;
  if (!s || s.empty) {
    UI.playstyle.replaceChildren(
      el("div", { class: "playstyle-empty" },
        el("h3", {}, "Playstyle"),
        el("p", {}, "No analyzed games in your library yet. Analyze games to build your playstyle profile.")));
    return;
  }
  const rate = (w, d, l, t) => el("div", { class: "playstyle-rate-row" },
    el("strong", { class: "playstyle-rate-value" }, playstylePercent(s.winRate)),
    el("span", { class: "playstyle-rate-label" }, `Win rate · ${s.total} games`),
    el("span", { class: "playstyle-rate-detail" }, `${playstylePercent(s.whiteWinRate)} as White · ${playstylePercent(s.blackWinRate)} as Black`));
  const topRow = (label, value, sub) => el("div", { class: "playstyle-top-row" },
    el("span", { class: "playstyle-top-label" }, label),
    el("strong", { class: "playstyle-top-value" }, value),
    sub ? el("span", { class: "playstyle-top-sub" }, sub) : null);
  UI.playstyle.replaceChildren(
    el("h3", {}, "Playstyle"),
    el("div", { class: "playstyle-grid" },
      rate(s.wins, s.draws, s.losses, s.total),
      topRow("Average accuracy", playstyleAcc(s.avgAcc), `Estimated Elo ${playstyleElo(s.avgElo)}`),
      topRow("Favorite opening", s.topOpening ? s.topOpening.name : "—", `${s.topOpening ? s.topOpening.count : 0} games`),
      topRow("Time control", s.topTimeControl ? s.topTimeControl.name : "—", `${s.topTimeControl ? s.topTimeControl.count : 0} games`),
      topRow("Most played opponent", s.topOpponent ? s.topOpponent.name : "—", `${s.topOpponent ? s.topOpponent.count : 0} games`),
      topRow("Busiest month", s.topMonth ? s.topMonth.name : "—", `${s.topMonth ? s.topMonth.count : 0} games`),
    ),
    el("div", { class: "playstyle-extremes" },
      el("div", { class: "playstyle-extreme" },
        el("strong", {}, "Best accuracy"),
        el("span", { class: "playstyle-extreme-value" }, playstyleAcc(s.bestAcc.acc)),
        el("span", { class: "playstyle-extreme-sub" }, s.bestAcc.game ? `vs ${s.bestAcc.game.opName}` : "—")),
      el("div", { class: "playstyle-extreme" },
        el("strong", {}, "Highest rating"),
        el("span", { class: "playstyle-extreme-value" }, playstyleElo(s.bestElo.elo)),
        el("span", { class: "playstyle-extreme-sub" }, s.bestElo.game ? `vs ${s.bestElo.game.opName}` : "—")),
    ),
  );
}

// Section rail: Review / Learn / Playstyle / Profile switching.
let sectionRail = null;
let sectionRailFrame = 0;
// While the Player profile is open it owns the rail's highlight (its own section), whatever the
// underlying section was — closing it returns to that section, never to a stale "profile".
function currentSection() { return profileOwnsBoard() ? "profile" : S.section; }
// Position the section rail at a reliable visible spot on the right side of the screen,
// beside the panels. Upstream's rect-based placement can land off-screen when panel
// dimensions are zero or the window is narrow, so we use a fixed right-side position.
function placeSectionRail() {
  sectionRailFrame = 0;
  if (!sectionRail || !sectionRail.element.isConnected) return;
  const nav = sectionRail.element;
  const width = window.innerWidth || 0;
  const height = window.innerHeight || 0;
  const topbar = document.querySelector(".topbar")?.getBoundingClientRect();
  const top = Math.max((topbar?.bottom || 60) + 16, 20);
  const railWidth = 150;
  const railHeight = Math.min(420, height - top - 20);
  const left = Math.max(10, width - railWidth - 16);
  // Always visible on screens wide enough; hidden on small screens via CSS media query.
  nav.style.left = `${Math.round(left)}px`;
  nav.style.top = `${Math.round(top)}px`;
  nav.style.height = `${Math.round(railHeight)}px`;
  nav.style.width = "auto";
  nav.hidden = false;
}
function scheduleSectionRail() {
  if (!sectionRailFrame) sectionRailFrame = window.requestAnimationFrame ? window.requestAnimationFrame(placeSectionRail) : setTimeout(placeSectionRail, 16);
}
function syncSectionRail({animate = true} = {}) {
  if (!sectionRail) return;
  sectionRail.set(currentSection(), {animate});
  scheduleSectionRail();
}
// The review's panels give way to another section (Playstyle). Renders that run meanwhile (a batch
// still analysing, say) must not put their module back on top of it. The profile is not one of these:
// its workspace fades the review out itself and needs the panels in place to measure them.
function sectionHidesReview() { return S.section !== "review" && !profileOwnsBoard(); }
// Hide/show the modules for a section; the playstyle mount only shows for its own section.
function applySectionVisibility(section) {
  const showReview = section === "review";
  for (const mod of UI.canvas.querySelectorAll(".mod")) {
    const key = mod.dataset.mod;
    if (key === "board") continue; // board stays visible in all sections
    mod.hidden = !showReview;
  }
  UI.sectionRail.hidden = false;   // rail always visible
  UI.playstyle.hidden = showReview;
  if (section === "playstyle") renderPlaystyle();
  // The coach (when Off) and the graph (when not shown) keep their own modules hidden.
  if (showReview) { renderCoachAvatar(); renderGraph(); }
}
function selectSection(section, { shared = null } = {}) {
  // Choosing another section cancels a profile that is still loading.
  if (section !== "profile") profileRequest++;
  if (section === currentSection() && !shared) { sectionRail?.acknowledge(section); return; }
  // "profile" is a view, not a persisted section: S.section keeps whatever was underneath so
  // closing the profile lands back on it. Nothing is hidden until the workspace really opens, so a
  // refused or failed open leaves the page as it was.
  if (section === "profile") {
    void openProfile({ shared });
  } else {
    S.section = section;
    // The open profile hands the board back first (its onClose applies the chosen section).
    if (profileOwnsBoard()) profileWorkspace.close({ handoff: true });
    applySectionVisibility(section);
  }
  syncSectionRail();
}

/* ---------------- Player profile workspace (stage 5b) ----------------
   Upstream's profile is a slide deck over the board: it fades the review chrome out, glides the
   pieces between the games it shows, and hands the board back on close. The fork reaches it from
   its own rail section (upstream folds the profile into its Playstyle button). Everything here is
   inert until the workspace is open — the guards above are the only review code that changes
   behaviour, and only while `profileOwnsBoard()` is true. */
let profileWorkspace = null;
let openingProfile = false;
let profileRequest = 0;
function profileOwnsBoard() { return !!profileWorkspace && !profileWorkspace.closed; }
// The profile board's hint arrow, in the review's own arrow geometry (puzzle-move-arrow.js appends
// the returned node into an 8x8 viewBox). The profile board turns itself for each game or puzzle it
// shows, so the arrow follows the orientation it is handed, never the review board's.
function profileBestArrow(from, to, flipped) {
  const color = /^#[0-9a-f]{6}$/i.test(S.settings.bestArrowColor || "") ? S.settings.bestArrowColor : ARROW_COLOR;
  const { shaft, head } = arrowBuild(arrowWaypoints(arrowXY(from, flipped), arrowXY(to, flipped)), S.settings.arrowHead, S.settings.arrowHead * 0.7);
  return arrowNode(shaft, head, color);
}
// Who could this profile be about? Signed-in and remembered accounts for the site first, then the
// player who recurs across reviewed games, then the legacy saved username (Chess.com only).
async function profileIdentity(site) {
  let store = {};
  try { store = await browserAPI.storage.local.get([IDENTITY_KEY, PLAYER_HISTORY_KEY, "library", "username"]) || {}; } catch {}
  const accountsFor = (s) => [...new Set([...knownAccounts(store, s), inferredPlayer(store, s), s === "chesscom" ? store.username : ""].filter(Boolean))];
  const accountsBySite = {chesscom: accountsFor("chesscom"), lichess: accountsFor("lichess")};
  const accounts = accountsBySite[site];
  const profile = inferredPlayerProfile(store, site);
  const country = profile && accounts[0] && profile.name.toLowerCase() === accounts[0].toLowerCase()
    ? flagCodeForCountryId(profile.country) : null;
  return {site, accounts, accountsBySite, country};
}
async function openProfile({shared = null} = {}) {
  if (profileWorkspace || openingProfile) return;
  movePreview.cancel();   // the fork's hover preview (upstream's explanationPreview)
  if (S.practice && (S.practice.rolling || S.practice.demoing || S.practice.busy)) {
    toast("Let the current practice move finish, then open the profile.");
    return;
  }
  learningAnnouncement?.close();
  openingProfile = true;
  const request = profileRequest;
  let StoryWorkspace;
  try { ({StoryWorkspace} = await loadProfileStory()); }
  catch (error) { console.warn(error); toast("The player profile could not load. Try again."); openingProfile = false; return; }
  if (profileWorkspace || request !== profileRequest) { openingProfile = false; return; }
  pauseBackgroundAnalysis();
  closePromotionPicker();
  if (S.autoTimer) { clearInterval(S.autoTimer); S.autoTimer = null; renderControls(); }
  stopLineWalk(); hideBoardBadgeTip(); reviewEffects.clear();
  UI.settings.hidden = true;
  const site = shared?.site || (S.meta?.url && /lichess\.org/i.test(S.meta.url) ? "lichess" : "chesscom");
  const identity = await profileIdentity(site);
  if (request !== profileRequest) { openingProfile = false; return; }
  applySectionVisibility("review");   // the workspace measures the panels before fading them out
  const flag = (code) => code
    ? el("img", { class: "avatar avatar-flag", src: _url(`flags/${code}.svg`), alt: countryNameForId(code) || "", draggable: "false" })
    : null;
  profileWorkspace = new StoryWorkspace({
    document, storage: browserAPI.storage.local, storageEvents: browserAPI.storage.onChanged,
    sendMessage: (message) => browserAPI.runtime.sendMessage(message),
    stage: UI.canvas, boardWrap: UI.boardWrap, makePiece, flipped: S.flipped,
    settings: () => S.settings,
    writeSettings: (patch) => { for (const [key, value] of Object.entries(patch || {})) void setSetting(key, value); },
    identity, shared, toast,
    icon: (name) => ICONS[name] || "", flag, url: _url,
    // The fork has no custom-canvas scale for the profile yet; 1 renders it at natural size.
    uiScale: () => 1,
    translate: (source) => i18n.workspace(source),
    playGameMove: (move) => { if (move) playEvent(sanSound(move.san)); },
    playPuzzleWrong: playWrongSound,
    drawBestArrow: profileBestArrow,
    renderGamePlayer: (side, player, fen) => playerStrip(side, { player, fen }),
    renderGameEvaluation: (bar, score, flipped) => {
      bar.className = "profile-game-eval evalbar" + (flipped ? " flipped" : "");
      const fill = bar.querySelector(".white-fill");
      const top = bar.querySelector(".score.top"), bot = bar.querySelector(".score.bot");
      if (score == null) {
        if (fill) fill.style.height = "50%";
        if (top) top.textContent = "";
        if (bot) bot.textContent = "";
        return;
      }
      const cp = scoreToCp(score), text = evalBarText(score);
      if (fill) fill.style.height = (score.mate != null ? (score.mate > 0 ? 100 : 0) : 50 + Math.max(-600, Math.min(600, cp)) / 600 * 46) + "%";
      if (top) top.textContent = cp < 0 ? text : "";
      if (bot) bot.textContent = cp >= 0 ? text : "";
    },
    gameGeometry: () => {
      const board = UI.boardWrap.querySelector(".board")?.getBoundingClientRect();
      const bar = UI.evalbar?.querySelector(".evalbar")?.getBoundingClientRect();
      return board?.width && bar?.width ? { width: bar.width, gap: Math.max(8, board.left - bar.right), board: board.width } : null;
    },
    createAnalysisEngine: () => createEngine({ Threads: 1, Hash: 16, "Skill Level": 20 }),
    requestClose: () => profileWorkspace?.close(),
    restoreBoard: () => { if (!UI.boardWrap.querySelector(".board")) return; buildBoard(); renderPlayers(); },
    onClose: () => {
      if (profileWorkspace && profileWorkspace.closed) profileWorkspace = null;
      applySectionVisibility(S.section);
      syncSectionRail();
      if (UI.settings && !UI.settings.hidden) renderSettings();
      sectionRail?.buttons.get("profile")?.focus({ preventScroll: true });
    },
  });
  openingProfile = false;
  syncSectionRail();
  try { await profileWorkspace.open(); }
  catch (error) { console.warn(error); toast("The player profile could not open."); profileWorkspace?.close(); }
}

// Initialize section rail after the UI is built.
function initSectionRail() {
  if (!UI.sectionRail) return;
  sectionRail = createSectionRail({
    document: document,
    onSelect: (id) => { if (id === "learn") { /* Learn placeholder — nothing yet */ } else selectSection(id); },
    motion: () => S.settings.uiAnim !== false,
  });
  UI.sectionRail.appendChild(sectionRail.element);
  UI.sectionRail.hidden = false;
  syncSectionRail({animate: false});
  window.addEventListener("resize", scheduleSectionRail);
  window.addEventListener("scroll", scheduleSectionRail, {capture: true, passive: true});
}

/* ---------------- Navigation ---------------- */
// How far the mainline may be navigated right now. Workers return positions out of order, so the
// furthest *published* evaluation can be well ahead of the contiguous prefix: pending gaps inside
// that range can be crossed, and the graph leaves them empty (upstream d79a1e58 + 14592873).
function mainlineNavigationLimit() {
  if (!S.analyzing) return S.total;
  let furthest = 0;
  for (let i = 0; i <= S.total; i++) if (S.evals[i]) furthest = i;
  // A deep link (Progress opens a game at its worst move) seats the board at a ply no evaluation has
  // reached yet, and a fresh batch publishes nothing: the limit must never sit behind the board, or
  // the first Next/End clamps it back to ply 0. Forward steps still wait for the batch to get there.
  return Math.max(S.idx, Math.max(0, S.progress || 0), furthest);
}
function go(to) {
  movePreview.cancel();
  reviewEffects.clear();
  const prev = S.idx;
  // While analysis runs, navigation stops at the furthest completed evaluation; when it is finished
  // the whole game is free.
  const maxPly = mainlineNavigationLimit();
  S.idx = Math.max(0, Math.min(maxPly, to));
  // Changing moves resets the user's own arrows, square marks and piece selection. The sound must
  // match the move that actually animates: stepping FORWARD = the move just made (lands on idx);
  // stepping BACK = the move being UNDONE (the one that left `prev`). Keying both on idx made
  // stepping back onto a quiet move play the capture sound of whatever move had created that
  // position (e.g. back off g5 onto fxe5 buzzed a capture though only a pawn slid back).
  if (S.idx !== prev) { S.userArrows = []; S.userMarks = []; S.selectedSq = null; playMoveSound(S.idx > prev ? S.idx : prev, S.idx > prev); }
  paintBoard();
  // Smooth animation on single-step navigation (forward OR backward) — but snap instead of sliding
  // when the user is scrubbing fast, so the board keeps up with the keys instead of lagging behind.
  if (S.settings.moveAnim && Math.abs(S.idx - prev) === 1 && !navFastScrub()) {
    if (S.idx === prev + 1) { const m = S.positions[S.idx]; if (m.from && m.to) animateMove(m.from, m.to); }
    else { const m = S.positions[prev]; if (m.from && m.to) animateMove(m.to, m.from); }
  }
  renderEvalBar();
  renderPlayers();
  renderControls();
  renderReview();
  renderMoves();
  renderGraph();
  renderEngineCurrent();
}
// Navigation buttons/keys: in analysis mode we page through the variation, otherwise the mainline.
// User-initiated navigation: stop any running engine-line walkthrough at the current spot.
function navNext() { if (S.practice) return; stopLineWalk(); if (S.analysisMode) variationStep(1); else go(S.idx + 1); }
function navPrev() { if (S.practice) return; stopLineWalk(); if (S.analysisMode) variationStep(-1); else go(S.idx - 1); }
// Jump to a mainline position (exits analysis mode if active).
function gotoMainline(ply) { if (S.practice) return; stopLineWalk(); if (S.analysisMode) exitAnalysis(); go(ply); }
// Jump to a variation position (explore mode).
function gotoVar(idx) { if (S.practice) return; stopLineWalk(); if (!S.variation) return; const v = S.variation; if (idx < 0 || idx >= v.positions.length) return; v.idx = idx; S.selectedSq = null; paintBoard(); playSanSound(v.positions[v.idx]?.san); renderEvalBar(); renderPlayers(); renderControls(); renderReview(); renderEngineCurrent(); requestLiveEval(); }
function variationStep(delta) {
  const v = S.variation; if (!v) return;
  const ni = v.idx + delta;
  if (ni <= 0) { exitAnalysis(v.branchIdx); return; }   // back before the branch → exit mode
  if (ni >= v.positions.length) return;                  // no more variation moves
  v.idx = ni;
  S.selectedSq = null;
  paintBoard();
  // Same rule as the mainline: forward = the move just played (idx); back = the move being undone
  // (idx+1) — so stepping back doesn't buzz the landed move's (possibly capture) sound.
  playSanSound((delta > 0 ? v.positions[v.idx] : v.positions[v.idx + 1])?.san);
  if (S.settings.moveAnim && !navFastScrub()) {
    const cur = v.positions[v.idx];
    if (delta > 0 && cur.from && cur.to) animateMove(cur.from, cur.to);
    else if (delta < 0) { const m = v.positions[v.idx + 1]; if (m && m.from && m.to) animateMove(m.to, m.from); }
  }
  renderEvalBar(); renderPlayers(); renderControls(); renderReview(); renderEngineCurrent();
  requestLiveEval();
}
function toggleFlip() {
  S.flipped = !S.flipped; buildBoard(); renderPlayers(); renderEvalBar();
}
function toggleAuto() {
  if (S.autoTimer) { clearInterval(S.autoTimer); S.autoTimer = null; }
  else S.autoTimer = setInterval(() => {
    if (S.analysisMode || S.idx >= S.total) { clearInterval(S.autoTimer); S.autoTimer = null; renderControls(); return; }
    go(S.idx + 1);
  }, 900);
  renderControls();
}
document.addEventListener("keydown", (e) => {
  if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  // The Player profile owns the keyboard while it is open (its own shell handles Escape and the
  // slide keys); the review's shortcuts must not navigate a board nobody can see.
  if (profileOwnsBoard()) return;
  if (languageMenuKey(e)) return;   // language list open: Escape closes it; nav keys close it and then navigate
  if (promoPicker && promotionKey(e)) return;   // promotion panel open: Q/N/R/B pick, Esc cancels
  // During practice the only shortcut is Escape to exit; nav keys are disabled.
  if (S.practice) { if (e.key === "Escape") exitPractice(); return; }
  if (e.key === "ArrowLeft") navPrev();
  else if (e.key === "ArrowRight") navNext();
  else if (e.key === "Home") { if (S.analysisMode) gotoVar(0); else gotoMainline(0); }
  else if (e.key === "End") { if (S.analysisMode) gotoVar(S.variation.positions.length - 1); else gotoMainline(S.total); }
  else if (e.key === "Escape") { if (S.analysisMode) exitAnalysis(); }
  else if (e.key === "f" && !e.ctrlKey && !e.metaKey) toggleFlip(); // Ctrl+F must not flip the board
  else if (shortcutMatches(e, S.settings.shortcutUndo)) {
    if (canUndoLiveMove()) { e.preventDefault(); undoLiveMove(); }
  }
});

/* ---------------- Keyboard shortcut matching ----------------
   A stored shortcut like "Ctrl+Z" or "Ctrl+Shift+Y" is parsed into modifiers + key,
   then compared against a keyboard event. Lets users remap launch/undo without
   editing code. */
function shortcutMatches(e, shortcut) {
  if (!shortcut || typeof shortcut !== "string") return false;
  const parts = shortcut.split("+").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  const key = parts[parts.length - 1].toLowerCase();
  const mods = parts.slice(0, -1);
  const wantCtrl = mods.includes("Ctrl") || mods.includes("Control");
  const wantShift = mods.includes("Shift");
  const wantAlt = mods.includes("Alt");
  const wantMeta = mods.includes("Meta") || mods.includes("Cmd");
  // The event's key must match (single character, case-insensitive).
  if (String(e.key).toLowerCase() !== key) return false;
  // Modifiers must match exactly (extra modifiers on the event don't matter for the
  // ones we check, but missing ones do).
  return (!wantCtrl || (e.ctrlKey || e.metaKey)) &&
    (!wantShift || e.shiftKey) &&
    (!wantAlt || e.altKey) &&
    (!wantMeta || e.metaKey);
}

/* ---------------- Analysis batch + re-analysis ----------------
   The game is analyzed by a POOL of independent Stockfish workers pulling positions from a
   shared queue. Each position is searched exactly as before (cold ucinewgame + go depth), so
   the results are bit-identical to a sequential run — only the wall-clock is parallelized
   across CPU cores. If the engine settings change, startAnalysis() runs again: a generation
   token (S.batchGen) invalidates the old pool so only the newest analysis continues.
   UI updates during analysis are throttled: computeDerived()+renders are O(N), so doing them
   on every completion is O(N²) and stalls the message loop that feeds the workers. */
let _reanalyzeT = null;
function scheduleReanalyze() {
  clearTimeout(_reanalyzeT);
  _reanalyzeT = setTimeout(() => {
    if (S.meta?.explore) requestLiveEval();
    else startAnalysis();
  }, 400);
}
function terminateEngines() {
  if (S.evalEngines) for (const e of S.evalEngines) { try { e.terminate(); } catch {} }
  S.evalEngines = [];
}
// Throttled progress render (~7 fps) so the worker pool isn't starved by O(N) recompute/render.
let _progScheduled = false, _progLast = 0;
function flushProgress(gen) {
  _progScheduled = false; _progLast = Date.now();
  if (gen !== S.batchGen) return;
  computeDerived();
  const follow = S.analysisMode || S.practice ? null : libraryImport?.follow(S.idx, S.progress) ?? null;
  if (follow != null && follow !== S.idx) {
    go(follow);
    renderBestArrow(); renderStats();
  } else {
    if (!S.analysisMode) { paintBoard(); renderEvalBar(); renderBestArrow(); renderEngineCurrent(); }
    renderControls(); renderReview(); renderStats(); renderGraph(); renderMoves();
  }
  if (follow != null) libraryImport.followed(S.idx);
}
function requestProgress(gen) {
  if (_progScheduled) return;
  _progScheduled = true;
  setTimeout(() => flushProgress(gen), Math.max(0, 140 - (Date.now() - _progLast)));
}
async function startAnalysis() {
  if (S.meta?.explore) { await requestLiveEval(); return; }
  // A live game that has not been sent to review is scored move by move, never by the batch: the
  // batch would mark it analyzed and save it, and the player has not asked for that. A settings
  // change and a tab reload both arrive here.
  if (S.meta?.live === true && S.meta.liveReviewed !== true) { await rescoreLiveGame(); return; }
  exitPractice();              // practice grades against the results this run is about to replace
  const runPgn = S.pgn, runStarted = performance.now();
  stopPanelPrecalculation();   // a new batch owns the CPU; warming resumes when the review finishes
  const gen = ++S.batchGen;
  // The identity this batch belongs to. Every result is validated against it before it can touch
  // current-game state, so a late Game 1 search can never be written into Game 2.
  const batchGameId = currentGameId();
  S.batchGameId = batchGameId;
  dbg("analysis started for", batchGameId);
  S.engineFallbackBuild = null;
  S.activeEngineBuild = null;
  S.evals = new Array(S.total + 1).fill(null);
  S.bests = new Array(S.total + 1).fill(null);
  S._sacCache = []; S._offers = []; S._forcedCache = []; S._panelCache = null;
  S.progress = 0;
  S.completed = 0;
  S.analysisError = null;
  S.analyzing = true;
  revRefs = null; statsRefs = null;
  computeDerived();
  renderControls(); renderReview(); renderStats(); renderGraph(); renderMoves();
  if (!S.analysisMode) { renderEvalBar(); renderBestArrow(); renderEngineCurrent(); }

  // The classification logic needs only the single best line, so the batch defaults to MultiPV=1
  // (markedly faster than the old ≥4); the engine panel fills extra lines on demand. The user can
  // raise "Analysis lines" (classifyLines) to search more per position for steadier accuracy/Elo.
  const multipv = Math.max(1, Math.min(ENGINE_MAX_LINES, S.settings.classifyLines || 1));
  S.analyzedMultipv = multipv; // remember how many lines this run computed (for setEngineSetting)

  // IDEA 2: reuse the engine worker pool when settings are unchanged. Each job sends ucinewgame,
  // so a pooled worker starts clean for the new game — no full worker startup, wasm compile or
  // UCI handshake between games. The build, hash, skill and worker count form the reuse key.
  const poolKey = `${S.settings.enginePath}|${S.settings.engineHash}|${S.settings.engineSkill}|${S.settings.engineWorkers}`;
  let engines;
  const poolReusable = S.evalEngines && S.evalEngines.length
    && S.evalEngines.every(e => !e.dead)
    && S._poolKey === poolKey;
  if (!poolReusable) {
    terminateEngines();
    const nWorkers = engineWorkerCount(S.settings.engineWorkers, S.total + 1);
    // createEngine() readies each worker AND falls back down the build chain if the chosen build can't
    // load — so the whole batch survives e.g. NNUE failing, and S.activeEngineBuild reflects the build
    // actually in use. If no build can start at all, surface it instead of leaving a stuck "Analyzing…".
    const starts = await Promise.allSettled(
      Array.from({ length: nWorkers }, () => createEngine({ Hash: S.settings.engineHash, "Skill Level": S.settings.engineSkill }))
    );
    engines = starts.filter(r => r.status === "fulfilled").map(r => r.value);
    if (gen !== S.batchGen) { engines.forEach(e => e.terminate()); return; }
    const failed = starts.find(r => r.status === "rejected");
    if (!engines.length) {
      console.error("[Chess Review] no Stockfish build could be started:", failed?.reason);
      S.evalEngines = []; S.analyzing = false;
      S.analysisError = failed?.reason?.code === "ENGINE_UNSUPPORTED"
        ? failed.reason.message : "the engine could not be started in this browser.";
      S.verdict = "Engine unavailable — couldn't start Stockfish in this browser.";
      flushProgress(gen);
      libraryImport?.analysisFailed({pgn: runPgn, message: S.analysisError, engine: true});
      restoreImportDepth();
      return;
    }
    // A failed allocation in one worker need not prevent the others reviewing the game: finish
    // with the surviving pool instead of aborting the whole batch.
    if (failed) console.warn("[Chess Review] continuing with a smaller engine pool:", failed.reason);
    // One build for the whole review, so every position is scored by the same model even if the
    // workers' fallbacks differed. Public scoring applies only to builds that have a public model
    // at the current protocol; every other build keeps the earlier search-and-score path.
    const createdBuild = engines[0].buildKey;
    for (const eng of engines) if (eng.buildKey !== createdBuild) eng.terminate();
    engines = engines.filter(eng => eng.buildKey === createdBuild);
    if (createdBuild) {
      S.engineFallbackBuild = createdBuild === S.settings.enginePath ? null : createdBuild;
      setActiveEngineBuild(createdBuild);
    }
    S._poolKey = poolKey;
  } else {
    engines = S.evalEngines;
  }
  const reviewBuild = engines[0].buildKey;
  for (const eng of engines) if (eng.buildKey !== reviewBuild) eng.terminate();
  engines = engines.filter(eng => eng.buildKey === reviewBuild);
  // Record the build the review will actually use, so the Engine tab names the model that
  // scored every position (createEngine already does this, but the pool is authoritative).
  if (reviewBuild) {
    S.engineFallbackBuild = reviewBuild === S.settings.enginePath ? null : reviewBuild;
    setActiveEngineBuild(reviewBuild);
  }
  const publicRun = publicScoringApplies(reviewBuild, S.settings);
  if (publicRun === false && reviewBuild === NATIVE_BUILD && S.nativeScoring === false) {
    console.warn("[Chess Review] the native helper predates the scoring protocol; using the earlier accuracy estimate. Re-run Install Native Engine.bat.");
  }
  const scoringSettings = { ...S.settings, classifyLines: 1 };
  const needMovesOnly = needsMovesOnlyEvidence();
  S.evalEngines = engines;

  // Shared work queue. `nextIdx++` is atomic (no await between read and increment in a
  // single-threaded runtime), so each position is handed to exactly one worker. Completion
  // order doesn't affect the final values — computeDerived() is a pure function of the
  // filled arrays. `contig` tracks the contiguous-analyzed prefix that navigation/eval-graph
  // are allowed to expose during analysis.
  // Position cache (IndexedDB): a search result is a pure function of the engine build, the depth,
  // the exact position AND the move history that reached it (Stockfish sees repetitions and the
  // 50-move clock through the moves). Keying on all four means a board reached through one line is
  // never served a result computed for a different line — while identical lines still share work.
  let posCache = null;
  // Public scoring pairs each root with the played move and rating evidence, so a bare per-position
  // cache entry cannot stand in for it; only the earlier path uses this cache.
  if (multipv === 1 && !publicRun) { try { posCache = await openPositionCache(); } catch { posCache = null; } }
  const cacheKey = (i) => {
    const hist = searchHistory(S.positions, i);
    // Skill Level is part of the key: below 20 Stockfish plays a deliberately weakened bestmove (and
    // searches extra lines), so a result cached at another strength must never be served.
    return `${S.activeEngineBuild || S.settings.enginePath}|d${S.settings.engineDepth}|s${S.settings.engineSkill}|${S.positions[i].fen}|${hist.moves.join("")}`;
  };
  let nextIdx = 0, contig = -1;
  // Set once one worker gives up: the others must not go on searching (or rebuilding engines) for a
  // review that has already been declared failed.
  let aborted = false;
  const stillCurrent = () => !aborted && gen === S.batchGen && currentGameId() === batchGameId;
  // One whole position on ONE engine. Separate from the queue so a position whose engine died can be
  // re-run on a replacement without touching the bookkeeping above. Returns null if this batch (or
  // game) was superseded while it ran.
  async function scorePosition(eng, i) {
    const terminal = terminalScore(S.positions[i].fen, i);
    let res = terminal ? { score: terminal, bestmove: null, pv: "", lines: [] } : null;
    if (!res && publicRun) {
      const next = i < S.total ? S.positions[i + 1] : null;
      res = await analyseCalibratedPosition(eng, {
        fen: S.positions[i].fen, history: searchHistory(S.positions, i),
        played: next ? next.from + next.to + (next.promotion || "") : null,
        settings: scoringSettings, calibration: PUBLIC_CALIB, needMovesOnly,
      });
      if (!stillCurrent()) return null;
      // "Analysis lines" > 1: search the alternatives once, separately, so Great/Brilliant can compare
      // the played move with the runner-up. It never replaces the scored best/played pair above.
      if (next && multipv > 1) {
        try {
          // The same depth the scored pair used for SF19 builds (annotationDepth), so the runner-up
          // comparison is never carried out at a shallower search than the scores beside it.
          const extra = await eng.analyse(S.positions[i].fen, annotationDepth(), multipv, searchHistory(S.positions, i));
          if (!stillCurrent()) return null;
          const search = annotationSearchFor(i, extra, multipv);
          if (search) res.annotationSearch = search;
        } catch (error) { if (!stillCurrent()) return null; console.warn("[Chess Review] annotation search failed; categories use the scored line only", error); }
      }
    }
    if (!res && posCache) { try { res = await posCache.get(cacheKey(i)); } catch { res = null; } }
    if (!res) {
      res = await eng.analyse(S.positions[i].fen, S.settings.engineDepth, multipv, searchHistory(S.positions, i));
      if (!stillCurrent()) return null;
      if (posCache) { try { await posCache.set(cacheKey(i), res); } catch {} }
    }
    return { res, terminal };
  }

  // A native helper can still die mid-review (a killed process, antivirus quarantine, a wedged
  // engine). The position in flight is then retried on a FRESH engine of the same build, so one bad
  // moment cannot end an otherwise complete review. Bounded: if the engine cannot be replaced, the
  // review stops with the honest error instead of retrying for ever.
  // The budget is per worker: an antivirus pass or a killed helper can take several workers' engines
  // at once, and a shared budget of two then ended the review (and a bulk import) on the first hiccup.
  const REVIEW_ENGINE_REBUILDS = Math.max(2, engines.length * 2);
  let engineRebuilds = 0;
  async function rebuildEngine(dead, cause) {
    // Never rebuild onto an unknown build: `reviewBuild` is what every scored position of this review
    // is tagged with, so continuing on anything else would silently mix two protocols' evidence.
    if (engineRebuilds >= REVIEW_ENGINE_REBUILDS || !isKnownEngineBuild(reviewBuild)) return null;
    engineRebuilds++;
    try { dead.terminate(); } catch {}
    // A short, growing pause lets whatever killed the helper (a scan, a transient resource limit) finish.
    await new Promise(resolve => setTimeout(resolve, Math.min(4000, 500 * engineRebuilds)));
    if (!stillCurrent()) return null;
    try {
      const fresh = await createEngine(
        { Hash: S.settings.engineHash, "Skill Level": S.settings.engineSkill },
        { build: reviewBuild },
      );
      if (!stillCurrent()) { try { fresh.terminate(); } catch {} return null; }
      // S.evalEngines IS this array, so teardown (a new game, or this batch giving up) still reaches it.
      engines.push(fresh);
      console.warn(`[Chess Review] an engine stopped mid-review (${cause?.message || cause || "unknown cause"}); retrying the position on a fresh '${reviewBuild}' engine (${engineRebuilds}/${REVIEW_ENGINE_REBUILDS})`);
      return fresh;
    } catch (error) {
      console.warn("[Chess Review] could not restart the engine to continue the review", error);
      return null;
    }
  }
  // Two different engines dying on the SAME position is that position's doing, not bad luck: another
  // retry would only kill a third. Stop the review there and name the position.
  const deathsAt = new Map();
  async function worker(startEngine) {
    let eng = startEngine;
    while (stillCurrent()) {
      const i = nextIdx++;
      if (i > S.total) return;
      let scored = null;
      for (;;) {
        try { scored = await scorePosition(eng, i); break; }
        catch (error) {
          if (!stillCurrent()) return;
          const deaths = (deathsAt.get(i) || 0) + 1;
          deathsAt.set(i, deaths);
          if (deaths >= 2) { aborted = true; try { error.poisonedPosition = i; } catch {} throw error; }
          const fresh = await rebuildEngine(eng, error);
          if (!fresh) { aborted = true; throw error; }   // no rebuild left → the batch reports the failure
          eng = fresh;
        }
      }
      if (!scored || !stillCurrent()) return;
      const { res, terminal } = scored;
      S.bests[i] = res;
      // Terminal positions (mate/stalemate) are decided from the board — not from the engine's "mate 0".
      S.evals[i] = terminal || whiteRel(res.score, S.positions[i].fen);
      if (i > 0) S.completed++;
      while (contig + 1 <= S.total && S.bests[contig + 1]) contig++;
      S.progress = Math.max(0, contig);
      requestProgress(gen);
    }
  }
  try {
    await Promise.all(engines.map((e) => worker(e)));
  } catch (e) {
    if (gen !== S.batchGen) return;
    console.error("[Chess Review] engine stopped during batch analysis:", e);
    terminateEngines();
    S.analyzing = false;
    const poisoned = Number.isInteger(e?.poisonedPosition) ? e.poisonedPosition : null;
    if (poisoned != null) console.error(`[Chess Review] the engine died twice on position ${poisoned} (${S.positions[poisoned]?.fen}); this game cannot be scored`);
    S.analysisError = poisoned != null ? `the engine crashed on position ${poisoned} of this game.` : "the engine stopped responding.";
    S.verdict = "Analysis stopped before the game was complete.";
    flushProgress(gen);
    renderReview();
    renderStats();
    if (!S.analysisMode) renderEngineCurrent();
    libraryImport?.analysisFailed({pgn: runPgn, message: S.analysisError, engine: true, poisoned: poisoned != null});
    restoreImportDepth();
    return;
  }
  if (!stillCurrent()) return;            // a newer analysis (or a different game) took over
  // Default 1-line review: Great and won-position Brilliant need a runner-up line, so search just the
  // few positions where that line decides the category (not every position - that is what stays fast).
  if (multipv === 1) {
    try { await annotateKeyMoves(engines, stillCurrent); }
    catch (error) { console.warn("[Chess Review] key-move annotation search failed; categories use the scored line only", error); }
    if (!stillCurrent()) return;
  }
  // Keep the engine pool alive for the next game (IDEA 2): startAnalysis() reuses it when
  // settings are unchanged instead of starting workers from scratch.
  S.analyzing = false;
  S.progress = S.total;
  S.completed = S.total;
  flushProgress(gen);
  renderReview();
  renderStats();
  if (!S.analysisMode) renderEngineCurrent();
  dbg("analysis completed for", batchGameId);
  const saved = saveToLibrary();   // the game is fully analyzed → keep it in the user's library
  restoreImportDepth(); // import depth is job-scoped and never changes the saved Engine setting
  libraryImport?.analysisDone({pgn: runPgn, positions: S.total, ms: performance.now() - runStarted,
    workers: engines.length, settings: {...scoringSettings, enginePath: reviewBuild}, saved});
  // The foreground pool is gone; the single warm-up worker can fill the extra panel lines (and any
  // annotation the key-move pass left undecided) in the background now.
  schedulePanelPrecalculation();
}

// Cap on extra runner-up searches per review, so a pathological game cannot stall the finish.
const KEY_MOVE_SEARCH_MAX = 40;
// Great and a won-position Brilliant compare the played move with the runner-up. A 1-line review has
// none, so classify once, collect the plies that would be decided by it, and search only those roots
// at 2 lines. Each result is validated (exact, one depth, legal, distinct) before it is used, and it
// never replaces the scored best/played pair. Shared by the review batch, the live board and a
// restored review, so all three classify key moves the same way.
async function annotateKeyMoves(engines, stillCurrent, max = KEY_MOVE_SEARCH_MAX) {
  classifyLine(S);
  const wanted = new Set(S.annotationWanted?.great || []);
  for (const i of S.annotationWanted?.brilliant || []) if (_sacAt(i, S)) wanted.add(i);
  const roots = [...wanted].filter((i) => i >= 1 && S.bests[i - 1] && !S.bests[i - 1].annotationSearch
    && !S.bests[i - 1].annotationTried && !_isCheckmate(i - 1, S))
    .sort((a, b) => a - b).slice(0, max).map((i) => i - 1);
  if (!roots.length) return 0;
  let next = 0;
  await Promise.all(engines.map(async (eng) => {
    while (stillCurrent()) {
      const i = roots[next++];
      if (i == null) return;
      // Mark only the root actually being attempted: the live board supersedes this run on the next
      // move, and a root marked up front would be skipped forever even though it was never searched
      // (that silently costs Great and a won-position Brilliant for every ply still queued).
      if (S.bests[i]) S.bests[i].annotationTried = true;
      try {
        // Scored depth for SF19 builds (annotationDepth), so Great/Brilliant never compare a
        // depth-22 reviewed pair with a shallower runner-up search.
        const extra = await eng.analyse(S.positions[i].fen, annotationDepth(), 2, searchHistory(S.positions, i));
        if (!stillCurrent()) return;
        const search = annotationSearchFor(i, extra, 2);
        if (search && S.bests[i]) S.bests[i].annotationSearch = search;
      } catch (error) {
        if (!stillCurrent()) return;
        console.warn("[Chess Review] key-move search failed at ply", i, error);
      }
    }
  }));
  // A superseded run keeps neither the result nor the "tried" mark: the next run (the next live move,
  // or the next review flush) must be able to decide these roots again.
  if (!stillCurrent()) {
    for (const i of roots) {
      const root = S.bests[i];
      if (root && !root.annotationSearch) delete root.annotationTried;
    }
  }
  return roots.length;
}

// IndexedDB position cache for cross-game evaluation reuse
async function openPositionCache() {
  return new Promise((resolve) => {
    const req = indexedDB.open("ChessReviewCache", 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("positions")) {
        db.createObjectStore("positions", { keyPath: "fen" });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      resolve({
        async get(fen) {
          return new Promise((res) => {
            const tx = db.transaction("positions", "readonly");
            const store = tx.objectStore("positions");
            const getReq = store.get(fen);
            getReq.onsuccess = () => res(getReq.result?.data || null);
            getReq.onerror = () => res(null);
          });
        },
        async set(fen, data) {
          return new Promise((res) => {
            const tx = db.transaction("positions", "readwrite");
            const store = tx.objectStore("positions");
            store.put({ fen, data, ts: Date.now() });
            tx.oncomplete = () => res();
            tx.onerror = () => res();
          });
        }
      });
    };
    req.onerror = () => resolve({ get: () => null, set: () => {} });
  });
}

/* ---------------- Render everything ---------------- */
function renderAll() {
  UI.meta.replaceChildren(...metaChips());
  buildBoard();
  renderEvalBar();
  renderPlayers();
  renderControls();
  renderReview();
  renderStats();
  renderGraph();
  renderMoves();
  renderEngineCurrent();
}

// A deep link (Progress → "open at the move") names the ply to land on. Clamp it: a stale link can
// outlive the game its review is based on. One-shot - the ply is stripped from meta in applyGame,
// because meta is saved with the game and every later reopen would otherwise jump again.
function clampPly(value, total) {
  const ply = Number(value);
  if (!Number.isFinite(ply) || ply <= 0) return 0;
  return Math.max(0, Math.min(Number(total) || 0, Math.floor(ply)));
}
/* ---------------- Load / switch a game ----------------
   Loads a game's data into the already-built UI and renders it. Used both for the first load
   and for switching to another library game in place — no page reload, so there's no black flash
   between games; only the panels' data and the board orientation change. */
// An imported game may carry its own engine profile (build, depth, workers, hash, SF19 scoring mode).
// It is applied in memory only, for that game's review: the user's saved Engine settings never change,
// and the next ordinary game runs on them again. The values the profile replaced are kept here.
let _importOriginals = null;
const isIntIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
function importEngineOverrides(meta) {
  if (!meta?.imported) return {};
  const out = {}, engine = meta.importEngine && typeof meta.importEngine === "object" ? meta.importEngine : {};
  const depth = Number(engine.engineDepth ?? meta.importDepth);
  if (isIntIn(depth, 8, 22)) out.engineDepth = depth;
  if (isKnownEngineBuild(engine.enginePath)) out.enginePath = engine.enginePath;
  if (isIntIn(engine.engineWorkers, 1, 8)) out.engineWorkers = engine.engineWorkers;
  if (isIntIn(engine.engineHash, 16, 256)) out.engineHash = engine.engineHash;
  if (typeof engine.sf19FastEstimate === "boolean") out.sf19FastEstimate = engine.sf19FastEstimate;
  return out;
}
function settingsForStorage() {
  return _importOriginals ? {...S.settings, ..._importOriginals} : {...S.settings};
}
// An explicit Engine-tab change during an imported review becomes the saved preference.
function rememberExplicitSetting(key, value) {
  if (_importOriginals && Object.hasOwn(_importOriginals, key)) _importOriginals[key] = value;
}
function restoreImportDepth() {
  if (!_importOriginals) return;
  Object.assign(S.settings, _importOriginals);
  _importOriginals = null;
}
/* ---------------- Blank workspace (upstream's launch mode, adopted 2026-12-22) ----------------
   Opening the analysis page with no game shows the review archive instead of an error: the search
   form lives in the insight panel, the game list in the Moves panel and the month controls in the
   controls bar (the archive module owns all three while it is mounted). Every game-opening flow
   seeds a job, so this is the direct-visit / new-tab path. */
function setBlankWorkspace(blank) {
  S.blank = blank;
  if (blank) {
    UI.archive ||= createReviewArchive({ ui: UI, el, icon, openGame: applyGame, renderControls, settings: S.settings, storage: browserAPI?.storage?.local });
    UI.archive.mount();
  } else UI.archive?.unmount();
}
function showBlankWorkspace() {
  S.analyzing = false; S.pgn = ""; S.total = 0; S.idx = 0;
  S.positions = [{ fen: new Chess().fen() }];
  S.evals = [null]; S.bests = [null]; S.meta = {}; S.headers = {};
  S.players = { w: { name: "White" }, b: { name: "Black" } };
  S.openingHeader = null; S.opening = null;
  document.title = "Chess Review";
  applySettings();
  setBlankWorkspace(true);
  computeDerived();
  renderAll();
}
async function applyGame(payload) {
  const generation = ++_gameGeneration;
  movePreview.cancel();
  reviewEffects.clear();
  libraryImport?.gameReset();
  // A game opening over the blank workspace retires it (the archive's form and list unmount).
  if (S.blank) { setBlankWorkspace(false); renderCoachAvatar(); }
  restoreImportDepth();
  const overrides = importEngineOverrides(payload.meta);
  if (Object.keys(overrides).length) {
    _importOriginals = Object.fromEntries(Object.keys(overrides).map((key) => [key, S.settings[key]]));
    Object.assign(S.settings, overrides);
  }
  const isExplore = payload.meta?.explore === true;

  // Tear down anything tied to the previous game.
  clearTimeout(_reanalyzeT);
  resetLiveEngine();
  S.batchGen++;                 // invalidate any in-flight analysis workers
  S.engineFallbackBuild = null;
  S.activeEngineBuild = null;
  // Do NOT terminate the engine pool here: startAnalysis() reuses it when the engine settings
  // are unchanged (IDEA 2), avoiding a full worker startup + wasm compile on every game switch.
  if (S.helperEngine) { try { S.helperEngine.terminate(); } catch {} S.helperEngine = null; }
  S.threatCache.clear();
  if (S.autoTimer) { clearInterval(S.autoTimer); S.autoTimer = null; }
  stopLineWalk();
  if (S.practice && S.practice.rollT) clearTimeout(S.practice.rollT);
  clearDemoTimers(); removeMoveCallout();
  S.practice = null; S.practiceHint = null;
  S.analysisMode = false; S.variation = null; S.savedVars = []; S.liveToken++;
  S.selectedSq = null; S.userArrows = []; S.userMarks = []; S.lineWalking = false;
  revRefs = null; statsRefs = null; _lastCommentKey = -1; _ipSig = null; S._turnPly = null;
  S._lastEngineLines = null;
  _movesSig = null; _movesClassSig = null;

  applySettings();

  S.analyzing = true;
  S.pgn = payload.pgn;
  S.meta = payload.meta || {};
  S.ownerStatus = payload.ownerStatus || (S.meta.playerKnown === true ? "owned" : "unknown");
  S.ownerSource = payload.ownerSource || (S.ownerStatus === "owned" ? (S.meta.identitySource || "verified-identity") : "unknown");
  S.headers = parseHeaders(payload.pgn);
  S.clocks = parseClocks(payload.pgn);
  S.positions = buildPositions(payload.pgn);
  S.total = S.positions.length - 1;
  S.evals = new Array(S.total + 1).fill(null);
  S.bests = new Array(S.total + 1).fill(null);
  S._sacCache = []; S._offers = []; S._forcedCache = []; S._panelCache = null;
  S.progress = 0;
  S.completed = 0;
  S.analysisError = null;
  // Chess.com still tags Chess960 games with a standard-opening name, yet an opening name
  // describes the standard start (upstream's rule): a 960 game gets no opening.
  S.openingHeader = gameVariant({ pgn: S.pgn }).key === "chess960" ? null : deriveOpening(S.headers);
  S.opening = S.openingHeader;
  const { players, meSide, playerKnown } = derivePlayers(S.headers, S.meta, S.username);
  S.players = players;
  const flip = S.meta && S.meta.flip;
  const side = flip === true ? "b" : flip === false ? "w" : meSide;
  // Identity and orientation are independent: when we know whose game this is, that side is "you"
  // whatever the page hinted; the hint still decides which way up the board is shown.
  S.meSide = playerKnown ? meSide : side; S.playerKnown = playerKnown; S.flipped = side === "b";
  S.idx = clampPly(S.meta.startPly, S.total);
  if (S.meta.startPly != null) { S.meta = { ...S.meta }; delete S.meta.startPly; }

  if (isLiveBoard()) {
    // Live board: the game is played move by move onto the mainline, so the ordinary review panels
    // are live already. There is no batch analysis here: only the tail is searched as moves arrive,
    // and finishLive() hands the completed PGN back through this same function for a full review.
    S.live = { ...(S.meta.liveCfg || {}) };
    S.liveError = null;
    S.liveGen = 0;
    S.analyzing = false;
    S.analysisMode = false;
    S.variation = null;
    document.title = "Live board - Chess Review";
    computeDerived();
    renderAll();
    requestAnimationFrame(alignPlayers);
    requestLiveAnalysis();   // warm the start position so the graph and eval bar have a value
    return;
  }
  if (isExplore) {
    // Explore mode: standalone analysis board with free movement
    S.analyzing = false;
    S.analysisMode = true;
    S.variation = {
      branchIdx: 0,
      positions: [{ fen: S.positions[0].fen, san: null, eval: null, best: null }],
      idx: 0,
    };
    document.title = "Explore — Chess Review";
    computeDerived();
    renderAll();
    requestLiveEval(); // start live engine analysis
    return;
  }

  // Normal game mode: restore saved analysis or start fresh
  let saved = payload.analysis;
  if (saved == null && !("analysis" in payload)) {
    try { const k = analysisCacheKey(currentGameId()); const s = await browserAPI.storage.local.get(k); saved = s[k] || null; } catch {}
    if (generation !== _gameGeneration) return;   // another game opened while the cache was read
  }
  const restored = canRestoreAnalysis(saved);
  // The reveal guard reads this: a restored review opens with its full results, never a
  // replayed count-up (upstream's S.restoredAnalysis rule).
  S.restoredAnalysis = !!restored;
  if (restored) {
    S.evals = saved.evals;
    S.bests = saved.bests;
    S.analyzedMultipv = saved.multipv || null;
    S.activeEngineBuild = saved.engineBuild || S.settings.enginePath;
    S.analyzing = false;
    S.progress = S.total;
    S.completed = S.total;
  }

  document.title = `${players.w.name} vs ${players.b.name} — Chess Review`;
  computeDerived();
  renderAll();
  if (!S.qbreakExpanded) reflowAccuracy(false);
  renderLibrary();
  requestAnimationFrame(alignPlayers);
  rememberReviewJob();
  if (!restored) startAnalysis();
  else terminateEngines();   // restored reviews need no engine: free the pooled workers
  // Record this game as local evidence for account inference on later launches. Fire-and-forget:
  // history is optional and must never delay or fail a review.
  rememberAnalyzedGame(payload, browserAPI.storage.local);
}

/* ---------------- Start ---------------- */
// The automatic layout composes itself for the current viewport (lib/full-hd-layout.js) at the
// browser's own zoom — it is never fitted by changing the tab zoom, so enlarging the window enlarges
// the board and panels instead of just rescaling them. Only the custom canvas the user arranged in
// Reorganize mode is fitted as a whole with real tab zoom. Not the monitor (screen.*): a
// monitor-based zoom cuts off the right column as soon as the window isn't maximized, or is dragged
// to a smaller monitor after opening.
//
// The viewport is measured in device-independent pixels (innerWidth × current zoom), since
// innerWidth alone shrinks and grows with a zoom change; the CSS-grid fallback and the custom fit
// both need the DIP size.
const TOPBAR_H = 60;                 // .topbar height in styles.css
const MIN_ZOOM = 0.5, MAX_ZOOM = 2;  // below 50% the text is unreadable; above 200% it balloons
let _zoomTabId = null;
let _defaultZoom = 1;
let _fittedDip = null;               // viewport size (device-independent px) the zoom was last fitted to
let _zoomFitQueue = Promise.resolve();
let _zoomInit = null;
function layoutPageSize(layout) {
  const { maxR, maxB } = layoutExtent(layout);
  const defaults = layoutExtent(DEFAULT_LAYOUT);
  const desktopSized = maxR >= defaults.maxR && maxB >= defaults.maxB;
  // Keep the desktop's breathing room on default-sized saved canvases too. Previously a snapshot
  // reopened against 1818 × 1006, while Reset fitted 1832 × 1020 (91% versus 89%).
  // Smaller arrangements (including snapshots of the narrow responsive grid) retain
  // their own extent, so unlocking one never creates a desktop-width canvas.
  return { pageW: Math.max(desktopSized ? 1832 : 0, maxR + CANVAS_MARGIN),
    pageH: Math.max(desktopSized ? 1020 : 0, TOPBAR_H + maxB + CANVAS_MARGIN) };
}
function fittedZoomFor(layout, dipW, dipH) {
  const { pageW, pageH } = layoutPageSize(layout);
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM,
    Math.floor(Math.min((dipW - 2) / pageW, (dipH - 2) / pageH) * 100) / 100));
}
function targetZoomFor(dipW, dipH) {
  return fittedZoomFor(S.layout, dipW, dipH);
}
function fitTabZoom(force = false) {
  // A reset can overlap a resize or startup. Never pair an old getZoom result
  // with viewport dimensions already changed by another fit.
  const next = _zoomFitQueue.catch(() => {}).then(() => performTabZoomFit(force));
  _zoomFitQueue = next;
  return next;
}
async function performTabZoomFit(force) {
  if (_zoomTabId == null) return;
  const z = (await browserAPI.tabs.getZoom(_zoomTabId)) || 1;
  // CSS viewport dimensions are rounded after browser zoom. Recover whole DIP pixels so
  // reopening a 920px-high window at 90% cannot drift to 89% (1022 × .9 = 919.8).
  const w = Math.round(innerWidth * z), h = Math.round(innerHeight * z);
  // Same device-pixel size as last time → this resize came from a zoom change (the user's Ctrl+/-,
  // our own setZoom, or another tab sharing the origin zoom), not from the window. Leave it.
  if (!force && _fittedDip && Math.abs(w - _fittedDip.w) < 3 && Math.abs(h - _fittedDip.h) < 3) return;
  applyLayout();
  requestAnimationFrame(alignPlayers);
  // The automatic composition is built for the browser's own zoom, so it is never fitted by us: a
  // leftover fitted zoom from an older version is given back on the forced (startup/reset) fit
  // only, and a zoom the user chose themselves survives later window resizes. The custom canvas
  // keeps a fitted tab zoom.
  const target = isCustomLayout() ? targetZoomFor(w, h) : force ? _defaultZoom : z;
  // Only set it when it's off, so an unchanged window never triggers Chrome's zoom bubble.
  if (Math.abs(z - target) > 0.005) {
    await browserAPI.tabs.setZoom(_zoomTabId, target);
    // The CSS viewport changed with the zoom; recompose for it.
    applyLayout();
    requestAnimationFrame(alignPlayers);
  }
  _fittedDip = { w, h };
}
// Isolate zoom before fitting, so two analysis windows on different monitors keep their own fit.
// Browsers rejecting per-tab scope retain their existing scope.
async function initTabZoom() {
  try {
    if (!browserAPI?.tabs?.getCurrent) return;
    if (!_zoomInit) _zoomInit = (async () => {
      const tab = await browserAPI.tabs.getCurrent();
      if (!tab || tab.id == null) return;
      const settings = await browserAPI.tabs.getZoomSettings(tab.id);
      _defaultZoom = settings.defaultZoomFactor || 1;
      // Reapplying the zoom scope can reset Chrome's per-tab zoom to its inherited value and
      // bounce back with a zoom notification, jolting the layout on every open and reload.
      // Keep a resized analysis window from changing other extension tabs' zoom, but only set
      // the scope when this tab doesn't already use it.
      if (settings.scope !== "per-tab") {
        await browserAPI.tabs.setZoomSettings(tab.id, { scope: "per-tab", mode: "automatic" }).catch(() => {});
      }
      _zoomTabId = tab.id;
    })();
    await _zoomInit;
    await fitTabZoom(true);
  } catch { _zoomInit = null; return; }
  // Refit after the window is resized, maximized or moved to a different monitor. Debounced so a
  // drag-resize zooms once when it settles, not on every frame. Registered once per page.
  if (_zoomResizeBound) return;
  _zoomResizeBound = true;
  let t = null;
  window.addEventListener("resize", () => {
    clearTimeout(t);
    t = setTimeout(() => fitTabZoom().catch(() => {}), 200);
  });
}
let _zoomResizeBound = false;
// Earlier versions zoomed the analysis page themselves (90–127%), and Chrome remembers that zoom for
// the extension's origin. The automatic layout is built for the browser's own zoom, so give it back
// once when an older install is migrated.
async function resetLegacyZoom() {
  try {
    if (!browserAPI?.tabs?.getCurrent) return;
    const tab = await browserAPI.tabs.getCurrent();
    if (!tab || tab.id == null) return;
    await browserAPI.tabs.setZoomSettings(tab.id, { scope: "per-origin", mode: "automatic" });
    const [z, zs] = await Promise.all([browserAPI.tabs.getZoom(tab.id), browserAPI.tabs.getZoomSettings(tab.id)]);
    if (Math.abs(z - (zs.defaultZoomFactor || 1)) > 0.005) await browserAPI.tabs.setZoom(tab.id, 0);
  } catch {}
}
(async function main() {
  try {
    // The screen-size preview must be incapable of saving anything before it reads or writes a
    // single preference, so its memory storage is installed first (seeded from the launch snapshot).
    if (VIEWPORT_PREVIEW) await installPreviewStorage();
    // Only the job + stored prefs are needed to build and show the UI. The opening book (~690 KB)
    // and the calibration file are only consumed once scoring/opening refinement runs, so we load
    // them in parallel and don't block the first paint on them — buildUI() can run as soon as the
    // job and settings are in, while the book is still downloading.
    const dataReady = Promise.all([loadBook(), loadCalibration()]);
    const [loadedPayload, store] = await Promise.all([loadJob(), browserAPI.storage.local.get(["settings", "username", "layout", "layoutMode", "layoutVersion", "library", PLAYER_HISTORY_KEY, LANGUAGE_STORAGE_KEY])]);
    // The identity resolver below may stamp the payload, so it is reassignable.
    let payload = loadedPayload;
    // No job → the blank workspace (the review archive's home); the game-specific identity work
    // below is skipped for it. A shared player profile (#p=…) opens the same blank workspace and
    // then the profile workspace over it, read-only.
    const sharedProfile = payload.source === "profile" && payload.profile && typeof payload.profile === "object" ? payload.profile : null;
    S.blank = !!sharedProfile || payload.source === "blank";
    // English unless the person chose another language (the popup's picker or the top-bar
    // flag). The browser's language is never used to guess one.
    const savedLanguage = isSupportedLanguage(store[LANGUAGE_STORAGE_KEY]) ? store[LANGUAGE_STORAGE_KEY] : null;
    if (savedLanguage && savedLanguage !== DEFAULT_LANGUAGE) await loadUiLanguage(savedLanguage);
    await refreshLibraryPage({render: false});
    S.settings = { ...DEFAULT_SETTINGS, ...(store.settings || {}) };
    delete S.settings.learningTransition;
    const visualAssetsMigrated = migrateVisualAssetSettings(S.settings);
    migrateEngineSettings(S.settings);
  migrateBadgeSettings(S.settings);
    // Panel designs: unknown or retired ids migrate to a supported choice (upstream retires the same way).
    const designsMigrated = normalizePanelDesigns(S.settings);
    // The banded overview adds overall scores to the Modern report; migrate only the uncustomized preset once.
    const modernAccuracyMigrated = migrateModernAccuracyDesign(S.settings);
    // The Concepts feature was removed; drop its stored settings so an old save cannot revive it.
    let conceptsRemoved = false;
    for (const key of ["conceptsEnabled", "conceptGroups", "disabledConcepts", "conceptsView"]) {
      if (Object.hasOwn(S.settings, key)) { delete S.settings[key]; conceptsRemoved = true; }
    }
    if (visualAssetsMigrated || designsMigrated || modernAccuracyMigrated || conceptsRemoved || S.settings.enginePath !== store.settings?.enginePath) {
      await browserAPI.storage.local.set({ settings: settingsForStorage() });
    }
    delete S.settings.wrongSound; // older selectable mistake cues were removed
    { const lm = { prikker: "dots", hop: "bounce", "bølge": "wave" }; if (lm[S.settings.loaderStyle]) S.settings.loaderStyle = lm[S.settings.loaderStyle]; } // migrate renamed loader keys
    // The graph's look moved to a design setting (upstream's Move bars are "bars3"); the old
    // `graphStyle: "bars"` value was this fork's stand-in for it.
    if (S.settings.graphStyle === "bars") { S.settings.graphStyle = "area"; S.settings.graphDesign = "bars3"; }
    if (S.settings.bg === "default" || S.settings.bg === "ember") S.settings.bg = "color";
    if (S.settings.coach === "old_soviet_rework") S.settings.coach = "old_soviet"; // the rework became the canonical "Old Soviet"
    S.settings.density = "compact"; // density picker removed — compact is the only layout now
    // New default coach is Old Soviet with plain replies — bump anyone still on the old "mentor" default
    // (one-time, so a later deliberate choice of any coach/voice sticks).
    if (!S.settings.coachDefaulted) {
      if (!store.settings || store.settings.coach == null || store.settings.coach === "mentor") {
        S.settings.coach = "old_soviet"; S.settings.coachPlain = true;
      }
      S.settings.coachDefaulted = true;
      browserAPI.storage.local.set({ settings: settingsForStorage() });
    }
    // The avatar always reflects the chosen coach; the reply bank loads only when special replies are on.
    S.coach = S.settings.coachPlain ? null : await loadCoach(S.settings.coach);
    // One-time bump of the old shallow default depth (12) to the new classification depth.
    // Keyed on a flag so a deliberate later choice of a low depth isn't overridden again.
    if (!S.settings.depthBumped) {
      if ((store.settings?.engineDepth ?? 12) <= 12) S.settings.engineDepth = Math.max(S.settings.engineDepth, 16);
      S.settings.depthBumped = true;
      browserAPI.storage.local.set({ settings: settingsForStorage() });
    }
    // The 5-line option was removed — clamp any stored value to the new max.
    if (S.settings.engineLines > ENGINE_MAX_LINES) { S.settings.engineLines = ENGINE_MAX_LINES; browserAPI.storage.local.set({ settings: settingsForStorage() }); }
    // MultiPV 1 is the analysis-batch default (fast + tracks the reference values as well as mpv2, per
    // tools/dataset/compare-mpv.mjs). Undo the brief mpv2 experiment for anyone it bumped.
    if (S.settings.mpv2Calibrated) {
      if (S.settings.classifyLines === 2) S.settings.classifyLines = 1;
      delete S.settings.mpv2Calibrated;
      browserAPI.storage.local.set({ settings: settingsForStorage() });
    }
    // Use the saved layout if it matches the current version; otherwise the new default.
    const useStored = store.layoutVersion === LAYOUT_VERSION && store.layout;
    S.layout = useStored ? { ...structuredClone(DEFAULT_LAYOUT), ...store.layout } : structuredClone(DEFAULT_LAYOUT);
    delete S.layout.learn; // saved layouts from the removed "Learn with Chess Review" module
    delete S.layout.concepts; // saved layouts from the removed Concepts panel
    S.layoutMode = useStored && store.layoutMode === "custom" ? "custom" : "auto";
    if (!useStored) saveLayout();
    if (store.layoutVersion != null && store.layoutVersion !== LAYOUT_VERSION) await resetLegacyZoom();
    S.username = store.username || (S.blank ? "" : inferUsername(store, payload));
    // Platform games resolve whose game this is from layered evidence (signed-in account → typed
    // handle → remembered sign-in → reviewed-game history → verified bottom player). This replaces
    // the single history guess above, and it must settle BEFORE buildUI() so applyGame() still runs
    // with no await between it and buildUI() (see below). A payload that already carries an
    // explicit identity (a share link, a saved review) keeps it, exactly as inferUsername() does.
    const platformGame = !S.blank && !payload.meta?.imported && payload.meta?.myName == null && payload.meta?.playerKnown == null ? historyGame(payload) : null;
    if (platformGame) {
      const identity = await identityForGame(browserAPI.storage.local, {
        site: platformGame.site,
        players: { w: platformGame.white, b: platformGame.black },
        perspective: payload.meta && payload.meta.perspective,
      }, { extraNames: store.username ? [store.username] : [] });
      const ownerStatus = identity.name ? "owned"
        : ["known-account-not-in-game", "signed-in-account-not-in-game"].includes(identity.reason) ? "other" : "unknown";
      payload = { ...payload, ownerStatus, ownerSource: identity.source || identity.reason,
        meta: { ...payload.meta, myName: identity.name, playerKnown: !!identity.name,
          identitySource: identity.source } };
      // Without a typed handle the resolver is the only identity evidence, so its "not your game"
      // verdict must not be replaced by the history guess in S.username (saveToLibrary names the
      // analysed seat from it and the Progress page would claim a stranger's game).
      if (!store.username) S.username = identity.name || "";
    }

    // Everything the first render needs must be resolved BEFORE buildUI(), so that buildUI() and
    // applyGame() run back-to-back with no await between them — i.e. the browser paints the whole
    // page in one frame. Any await in that gap lets the empty shell paint first, and since the
    // Moves panel is the only module whose header is built in buildUI() (the rest are empty mounts
    // filled by renderAll()), that intermediate frame showed the Moves panel sitting on its own.
    await dataReady;         // book + calibration (downloaded in parallel; usually already resolved)
    // Resolve any stored analysis for this game by id (same derivation as currentGameId(), but from
    // the payload since S isn't populated yet) so applyGame() needs no lookup await of its own.
    if (!("analysis" in payload)) {
      let saved = null;
      try {
        const id = canonicalGameId({ gameId: payload.meta && payload.meta.gameId, pgn: payload.pgn });
        const k = analysisCacheKey(id);
        dbg("cache lookup", { gameId: id, key: k });
        const s = await browserAPI.storage.local.get(k);
        saved = s[k] || null;
      } catch {}
      payload.analysis = saved;
    }
    buildUI();               // built once; switching games re-uses it (no full page reload)
    if (!VIEWPORT_PREVIEW) browserAPI.storage.onChanged?.addListener((changes, area) => {
      if (area !== "local" || !changes[LIBRARY_REVISION_KEY]
        || libraryRepository().isOwnRevision(changes[LIBRARY_REVISION_KEY].newValue)) return;
      refreshLibraryPage().catch(error => console.warn("[Chess Review] library refresh failed", error));
    });
    // A language chosen in the popup (or another tab) applies here without a reload.
    if (!VIEWPORT_PREVIEW) browserAPI.storage.onChanged?.addListener(languageStorageChanged);
    if (S.blank) showBlankWorkspace();
    else await applyGame(payload);
    // Two-phase load: now that initialization succeeded, remove the job data so it doesn't accumulate.
    const jobId = location.hash.replace(/^#/, "");
    if (jobId && jobId !== "explore" && rememberReviewJob()) {
      await browserAPI.storage.local.remove(`job:${jobId}`);
    }
    // A shared profile link: the blank workspace is only the carrier — open the profile over it.
    if (sharedProfile) selectSection("profile", { shared: sharedProfile });
    // Fit the desktop composition or custom canvas; narrow windows retain the responsive grid.
    initTabZoom();
    requestAnimationFrame(alignPlayers); // measure the board after the first layout
    // The one-time install tour (upstream's lib/learning-announcement.js, ported 2026-12-22):
    // it claims through an origin-wide lock, so two tabs can never both show it, and the
    // screen preview never mounts it (its storage is a memory copy of the real one).
    if (!VIEWPORT_PREVIEW) learningAnnouncement = mountLearningAnnouncement({
      document, storage: browserAPI.storage.local,
      motion: () => S.settings.uiAnim !== false,
      setEngineExplanations: async (on) => {
        if (!!S.settings.engineExplanations !== !!on) await setSetting("engineExplanations", on);
      },
    });
  } catch (err) {
    const e = document.getElementById("error");
    e.hidden = false;
    e.textContent = "Error: " + err.message;
    console.error(err);
  }
})();
