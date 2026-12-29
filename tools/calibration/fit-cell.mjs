// Per-cell rating-model fitter. Turns one cell's evidence file (calibration-runs/<cell>/evidence.json.gz)
// into that cell's moves-only and context rating models, mirroring the published method in
// reproduce-public.mjs EXACTLY - same 9 rating features, same Huber recipe per engine family
// (sf18 lambda 1 / delta 100, sf19 lambda 10 / delta 250), same WDL-quality context fit
// (fitFullgameContext) and same five-fold CRPS validation as fitSf19Context. The only thing
// generalised is the protocol guard: instead of pinning SF19-Lite depth-22, it checks the evidence
// was produced by THIS cell's own (engine, depth) protocol, so a model can never be fitted from a
// different budget's evidence.
//
//   node tools/calibration/fit-cell.mjs            # fit every cell with built evidence
//   node tools/calibration/fit-cell.mjs sf18-d8    # fit one cell
//
// Output: calibration-runs/<cell>/models.json (the runtime/schema landing consumes these). Nothing
// here changes live scoring - it is offline fitting of already-generated evidence.
import { readFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash } from './io.mjs';
import { fitHuber } from './fit-huber.mjs';
import { fitFullgameContext } from './fullgame-context.mjs';
import { empiricalCrps } from './peer-quality.mjs';
import { ratingFeatures, ratingGameQuality, movesOnlyRating, contextualRating } from '../../lib/public-scoring.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const RUNS = path.join(ROOT, 'calibration-runs');
const FEATURE_NAMES = ['logRmsLoss', 'topRate', 'earlyRmsLoss', 'contestedRmsLoss', 'contestedFraction',
  'earlyTopRate', 'middleTopRate', 'decisionsLog', 'legalChoicesLog'];
// The published Huber recipes, by engine family. sf19lite and sf19full both use the SF19 recipe.
const RECIPES = { sf18: { lambda: 1, delta: 100 }, sf19: { lambda: 10, delta: 250 } };
const FAMILY_OF = { sf18: 'sf18', sf19lite: 'sf19', sf19full: 'sf19' };
const MAJOR_OF = { sf18: 18, sf19lite: 19, sf19full: 19 };

/** Fit one cell's moves-only and context models from its evidence, guarded to its own protocol. */
export function fitCell(evidence, short, depth) {
  const family = FAMILY_OF[short];
  if (!family) throw Error(`Unknown engine '${short}'`);
  const config = evidence.engineConfig;
  // Protocol guard: this evidence must come from THIS cell's exact (engine family, depth, options).
  if (config?.majorVersion !== MAJOR_OF[short] || config.budget?.kind !== 'depth' || config.budget?.value !== depth
      || config.options?.Hash !== 32 || config.options?.MultiPV !== 1 || config.options?.['Skill Level'] !== 20) {
    throw Error(`${short}-d${depth}: evidence protocol differs from the cell (major=${config?.majorVersion}, budget=${JSON.stringify(config?.budget)})`);
  }
  // Moves-only: the published recipe - rating features over the WDL evidence, Huber-fitted.
  const recipe = RECIPES[family];
  const rows = evidence.rows.map(row => ({ ...row, ...ratingFeatures(row.contextMoves) }));
  if (rows.some(r => r.split !== 'train')) throw Error(`${short}-d${depth}: rating roles differ`);
  const movesOnly = fitHuber(rows, recipe.lambda, FEATURE_NAMES, recipe.delta);
  // Context: WDL quality per side, fitFullgameContext, then the same five-fold CRPS validation
  // fitSf19Context runs (model vs the no-rating-kernel baseline), so every cell carries the
  // development evidence the published SF19 model carries.
  const contextRows = evidence.rows.map(row => ({ gameId: row.gameId, color: row.color, split: row.split,
    rating: row.ratingTarget, decisions: row.contextMoves.filter(move => move.eligible).length,
    quality: ratingGameQuality(row.contextMoves) }));
  const contextModel = fitFullgameContext(contextRows);
  const foldOf = id => parseInt(hash('fullgame-context-fold-v1:' + id).slice(0, 8), 16) % 5;
  let loss = 0, weight = 0;
  const folds = [];
  for (let fold = 0; fold < 5; fold++) {
    const training = contextModel.peers.filter(row => foldOf(row.gameId) !== fold);
    const heldout = contextModel.peers.filter(row => foldOf(row.gameId) === fold);
    const total = training.reduce((sum, row) => sum + row.weight, 0);
    const weights = training.map(row => row.weight / total);
    let foldLoss = 0, foldWeight = 0;
    for (const row of heldout) { foldLoss += row.weight * empiricalCrps(training, weights, row.quality); foldWeight += row.weight; }
    folds.push({ fold, crps: foldLoss / foldWeight, games: new Set(heldout.map(row => row.gameId)).size });
    loss += foldLoss; weight += foldWeight;
  }
  const qualityDefinition = `Arithmetic mean of 100 * (1 - depth-${depth} WDL expected-point loss) over nonforced decisions; top moves have zero loss.`;
  // Validate both models actually predict on this cell's own evidence (finite ratings), exactly the
  // check reproduce-public runs - a model that cannot score its own cell is rejected here, not live.
  for (const row of evidence.rows) {
    if (!Number.isFinite(movesOnlyRating(row.contextMoves, movesOnly))) throw Error(`${short}-d${depth}: moves-only model does not predict its own evidence`);
    const quality = ratingGameQuality(row.contextMoves);
    const decisions = row.contextMoves.filter(m => m.eligible).length;
    if (row.ratingTarget > 0 && !Number.isFinite(contextualRating(row.ratingTarget, quality ?? 100, decisions, contextModel)?.rating)) {
      throw Error(`${short}-d${depth}: context model does not predict its own evidence`);
    }
  }
  const candidateVersion = hash(JSON.stringify({ short, depth, config, qualityDefinition, movesOnly, contextModel }));
  return {
    cell: `${short}-d${depth}`, family, depth, candidateVersion, engineConfig: config,
    movesOnly: { model: movesOnly, recipe, trainingGames: evidence.rows.length, selectionRule: 'Use phase recipe unless shape reduces five-fold training MAE by at least 5 rating points; fixed before fresh validation' },
    context: { model: contextModel, qualityDefinition,
      developmentValidation: { games: contextModel.games, sides: contextModel.sides, folds: 5,
        crps: contextModel.trainingCandidates[0].crps, baselineCrps: loss / weight,
        improvementFraction: 1 - contextModel.trainingCandidates[0].crps / (loss / weight), baselineFolds: folds,
        limitations: 'Game-disjoint training-fold assessment also selects bandwidth. Existing rating-training evidence is reused; no untouched final test or true-rating validation.' } },
  };
}

const readEvidence = async (file) => JSON.parse(gunzipSync(await readFile(file)));

async function main() {
  const wanted = process.argv[2];
  const cells = [];
  for (const dir of await readdir(RUNS)) {
    const evidenceFile = path.join(RUNS, dir, 'evidence.json.gz');
    try { await readFile(evidenceFile); } catch { continue; }
    const m = /^(\S+)-d(\d+)$/.exec(dir);
    if (m) cells.push({ dir, short: m[1], depth: Number(m[2]), evidenceFile });
  }
  const targets = wanted ? cells.filter(c => c.dir === wanted) : cells;
  if (!targets.length) { console.log(wanted ? `no evidence for ${wanted}` : 'no cells with built evidence yet'); return; }
  for (const cell of targets) {
    const evidence = await readEvidence(cell.evidenceFile);
    const fitted = fitCell(evidence, cell.short, cell.depth);
    const outFile = path.join(RUNS, cell.dir, 'models.json');
    await writeFile(outFile, JSON.stringify(fitted, null, 1));
    const cv = fitted.context.developmentValidation;
    console.log(`[fit] ${cell.dir}: ${fitted.candidateVersion.slice(0, 12)} | movesOnly delta=${fitted.movesOnly.recipe.delta} | context crps=${cv.crps.toFixed(4)} vs baseline=${cv.baselineCrps.toFixed(4)} (${(cv.improvementFraction * 100).toFixed(2)}% better) -> ${path.relative(ROOT, outFile)}`);
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();