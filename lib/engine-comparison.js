// Side-by-side engine comparison — display-only, never scoring evidence.
//
// Runs the current position through multiple engine builds simultaneously and
// reports each engine's score + best move so the user can see score divergence
// between builds (e.g. SF19 scoring a won position ~1 pawn higher than SF18).
//
// This is purely informational: it never feeds into calibrated-review scoring,
// which remains single-build per protocol. Comparison engines are created on
// demand and terminated after use — they never hold the engine pool or block
// the scored review batch.
//
// IMPORTANT: this module must never import from ../analysis.js. analysis.js is
// the importer of this file, and it is not an ES module that exports symbols, so
// a named import here throws "does not provide an export named ..." at load time
// and takes the whole page down (black screen). The build map below is the
// single thing this module needs from analysis.js; keep it in sync with
// ENGINE_BUILDS / NATIVE_BUILD there (plain strings, document-relative worker
// URLs, so Engine resolves them against analysis.html exactly as it does in the
// app's own pool).

import { Engine } from "../engine/uci.js";
import { NativeEngine } from "../engine/native.js";
import { isSf19Build, SF19_DEPTH } from "./scoring-builds.js";

// Bundled WASM builds available to compare against. Native is separate.
const ENGINE_BUILDS = Object.freeze({
  nnue: "engine/stockfish-nnue.js",
  sf19full: "engine/stockfish-19-single.js",
  sf19lite: "engine/stockfish-19-lite-single.js",
});
const NATIVE_BUILD = "native19";

/**
 * True when a build key can be run for comparison (bundled WASM or native).
 */
export function isComparableBuild(build) {
  return Object.hasOwn(ENGINE_BUILDS, build) || build === NATIVE_BUILD;
}

/**
 * Human-readable name for a build key, used by callers that render the results.
 */
export function comparisonLabel(build) {
  return {
    nnue: "Stockfish 18 NNUE",
    sf19full: "Stockfish 19 Full",
    sf19lite: "Stockfish 19 Lite",
    [NATIVE_BUILD]: "Stockfish 19 (Native)",
  }[build] || build;
}

function createComparisonEngine(build) {
  if (build === NATIVE_BUILD) {
    return new NativeEngine({ uciOptions: { Hash: 32, "Skill Level": 20 } });
  }
  const script = ENGINE_BUILDS[build];
  if (!script) throw new Error(`unknown comparison build: ${build}`);
  return new Engine(script);
}

/**
 * Compare multiple engine builds on the same position.
 *
 * @param {string} fen       Position FEN
 * @param {string[]|null} history  Move history for search context, or null
 * @param {string[]} builds     Build keys to compare (e.g. ["nnue", "sf19full"])
 * @param {object} settings   User settings (engineDepth, engineHash, engineSkill)
 * @returns {Promise<Array<{build, score, bestmove, depth, error}>>}
 *   One entry per build. Error entries have `error` set and no score.
 */
export async function compareEngines(fen, history, builds, settings) {
  const jobs = builds.map(async (build) => {
    const sf19 = isSf19Build(build);
    const depth = sf19 ? SF19_DEPTH : settings.engineDepth;
    let eng;
    try {
      eng = createComparisonEngine(build);
      await eng.setOptions({
        Hash: sf19 ? 32 : settings.engineHash,
        "Skill Level": sf19 ? 20 : settings.engineSkill,
      });
      const res = await eng.analyse(fen, depth, 1, history, null, {
        cold: true, requireExact: true, budget: { kind: "depth", value: depth },
      });
      try { eng.terminate(); } catch {}
      return { build, score: res.score, bestmove: res.bestmove, depth, error: null };
    } catch (err) {
      try { eng?.terminate(); } catch {}
      return {
        build, score: null, bestmove: null, depth: null,
        error: String(err?.message || err || "engine failed"),
      };
    }
  });
  return Promise.all(jobs);
}

/**
 * Format a score for display: "+1.5", "-2.3", "#4", "#-2", or "—".
 */
export function scoreText(score) {
  if (!score) return "—";
  const cp = score.cp != null ? (score.cp > 0 ? "+" + (score.cp / 100).toFixed(1) : (score.cp / 100).toFixed(1)) : "";
  const mate = score.mate != null ? (score.mate > 0 ? "#" + score.mate : "#-" + Math.abs(score.mate)) : "";
  return cp || mate || "—";
}
