import {Engine} from '../../engine/uci.js';
import {NativeEngine} from '../../engine/native.js';

const ENGINE_PATHS = {
  nnue: 'engine/stockfish-nnue.js',
  sf19full: 'engine/stockfish-19-single.js',
  sf19lite: 'engine/stockfish-19-lite-single.js',
};
const FALLBACKS = ['nnue', 'sf19full', 'sf19lite'];

/**
 * Create a display-only engine for post-puzzle free analysis. Follow the review's
 * selected-build/fallback order, but keep this outside calibrated review scoring.
 * A WASM choice never silently switches to native; Native falls back only to WASM.
 */
export async function createLearningAnalysisEngine(settings = {}, {
  createWasm = build => new Engine(ENGINE_PATHS[build]),
  createNative = () => new NativeEngine(),
} = {}) {
  const raw = settings.enginePath === 'sf19' ? 'sf19lite' : settings.enginePath;
  const preferred = raw === 'native19' || Object.hasOwn(ENGINE_PATHS, raw) ? raw : 'nnue';
  const order = preferred === 'native19' ? [preferred, ...FALLBACKS] : [preferred, ...FALLBACKS.filter(build => build !== preferred)];
  const hash = +settings.engineHash, skill = +settings.engineSkill;
  const options = {
    Hash: Number.isFinite(hash) && hash > 0 ? hash : 16,
    'Skill Level': Number.isFinite(skill) ? skill : 20,
    UCI_ShowWDL: true,
    UCI_LimitStrength: false,
    UCI_Chess960: false,
  };
  let lastError = null;
  for (const build of order) {
    let engine;
    try {
      engine = await (build === 'native19' ? createNative() : createWasm(build));
      await engine.setOptions(options);
      engine.buildKey = build;
      return engine;
    } catch (error) {
      lastError = error;
      try {engine?.terminate();} catch {}
    }
  }
  throw lastError || new Error('No Stockfish build could be started.');
}
