import {isSf19Build, SF19_DEPTH} from './scoring-builds.js';

// The separate moves-only SF18 rating observations keep their earlier fixed-node protocol.
const SF18_RATING_NODES = 20000;

// Multi-PV lines requested for SF19 scoring. Stockfish shares the search across MultiPV lines,
// so depth 22 with 3 lines costs roughly the same as depth 22 with 1 line — no search quality
// is traded for the extra lines (standing priority: quality first). SF18 keeps 1 line because
// its public quality model was fitted with single-line observations.
const MULTIPV_LINES = 3;

// The numerical model's observations are separate from panel/variation searches.
export async function analyseCalibratedPosition(engine, {fen, history, played, settings, calibration, needMovesOnly, onProgress}) {
  const build = engine.buildKey || settings.enginePath, sf19 = isSf19Build(build);
  const major = sf19 ? 19 : 18;
  if (engine.identity && !new RegExp(`^Stockfish ${major}\\b`).test(engine.identity)) throw Error('Scoring engine identity differs');
  const common = {'UCI_ShowWDL': true, UCI_LimitStrength: false, UCI_Chess960: false};
  const primaryOptions = {...common, Hash: sf19 ? 32 : settings.engineHash, 'Skill Level': sf19 ? 20 : settings.engineSkill};
  await engine.setOptions(primaryOptions);
  const budget = sf19 ? {kind: 'depth', value: SF19_DEPTH} : {kind: 'depth', value: settings.engineDepth};
  // Extra annotation lines run after this scoring pass, under their own budget.
  // SF19 gets Multi-PV lines for runner-up detection (brilliant/great classification).
  // SF18 stays at 1 line — its public quality model was fitted with single-line observations.
  const lines = sf19 ? Math.max(1, settings.engineLines || MULTIPV_LINES) : 1;
  const options = {cold: true, requireExact: true, budget};
  const exactSearch = async (depth, count, progress, config) => {
    try { return await engine.analyse(fen, depth, count, history, progress, config); }
    catch (error) {
      if (config.searchMove || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(error.scoringMove || '')) throw error;
      const observation = await engine.analyse(fen, depth, 1, history, null, {...config, searchMove: error.scoringMove});
      observation.exactRecovery = true;
      return observation;
    }
  };
  const root = await exactSearch(settings.engineDepth, lines, onProgress, options);
  if (!played) return root;
  const actual = root.bestmove === played ? root : await engine.analyse(fen, settings.engineDepth, 1, history, null, {...options, searchMove: played});
  const standardStart = history?.initialFen === 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const compatible = !sf19 && standardStart && settings.engineDepth === 16 && settings.engineHash === 16 && settings.engineSkill === 20 && lines === 1;
  root.playedScore = actual.score;
  root.calibration = {version: calibration.version, build, depth: sf19 ? SF19_DEPTH : null,
    contextVersion: sf19 && standardStart ? calibration.context.sf19?.candidateVersion : null,
    qualityVersion: compatible ? calibration.quality.candidateVersion : null};
  if (sf19) root.ratingEvidence = {candidateVersion: calibration.movesOnly.sf19.candidateVersion,
    best: root.score, played: actual.score, bestmove: root.bestmove};
  else if (needMovesOnly) {
    await engine.setOptions({...common, Hash: 32, 'Skill Level': 20});
    const ratingOptions = {cold: true, requireExact: true, budget: {kind: 'nodes', value: SF18_RATING_NODES}};
    const best = await exactSearch(16, 1, null, ratingOptions);
    const move = best.bestmove === played ? best : await engine.analyse(fen, 16, 1, history, null, {...ratingOptions, searchMove: played});
    root.ratingEvidence = {candidateVersion: calibration.movesOnly.sf18.candidateVersion,
      best: best.score, played: move.score, bestmove: best.bestmove};
    await engine.setOptions(primaryOptions);
  }
  return root;
}
