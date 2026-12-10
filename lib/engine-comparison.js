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

import { Engine } from "./engine/uci.js";
import { NativeEngine } from "../engine/native.js";
import { isSf19Build, SF19_DEPTH, NATIVE_BUILD, ENGINE_BUILDS } from "../analysis.js";

// Which bundled builds are available for comparison. Native is separate.
const COMPARISON_BUILDS = ["nnue", "sf19full", "sf19lite"];

async function createComparisonEngine(build, settings) {
  if (build === NATIVE_BUILD) {
    return new NativeEngine({ uciOptions: { Hash: 32, "Skill Level": 20 } });
  }
  return new Engine(ENGINE_BUILDS[build]);
}

async function analyseComparison(engine, fen, history, depth, multipv) {
  const options = { cold: true, requireExact: true, budget: { kind: "depth", value: depth } };
  return await engine.analyse(fen, depth, multipv, history, null, options);
}

/**
 * Compare multiple engine builds on the same position.
 *
 * @param {string} fen       Position FEN
 * @param {string[]|null} history  Move history (UCI) for search context, or null
 * @param {string[]} builds     Build keys to compare (e.g. ["nnue", "sf19full", "native19"])
 * @param {object} settings   User settings (engineDepth, engineHash, engineSkill)
 * @returns {Promise<Array<{build, score, bestmove, depth, error}>>}
 *   One entry per build. Error entries have `error` set and no score.
 */
export async function compareEngines(fen, history, builds, settings) {
  const jobs = builds.map(async (build) => {
    const sf19 = isSf19Build(build);
    const d = sf19 ? SF19_DEPTH : settings.engineDepth;
    let eng;
    try {
      eng = await createComparisonEngine(build, settings);
      await eng.setOptions({
        Hash: sf19 ? 32 : settings.engineHash,
        "Skill Level": sf19 ? 20 : settings.engineSkill,
      });
      const res = await eng.analyse(fen, d, 1, history, null, { cold: true, requireExact: true, budget: { kind: "depth", value: d } });
      try { eng.terminate(); } catch {}
      return {
        build,
        score: res.score,
        bestmove: res.bestmove,
        depth: d,
        error: null,
      };
    } catch (err) {
      try { eng?.terminate(); } catch {}
      return {
        build,
        score: null,
        bestmove: null,
        depth: null,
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
