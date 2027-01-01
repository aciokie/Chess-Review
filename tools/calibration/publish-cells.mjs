// Publishes the fitted per-depth calibration cells into the shipped data files.
//
//   node tools/calibration/publish-cells.mjs
//
// Reads every fitted calibration-runs/<cell>/models.json (written by fit-cell.mjs), assembles
// data/calibration-cells.json (schema chess-review-calibration-cells-v1 - the per-depth movesOnly
// and context rating models), and adds an additive pointer block to data/calibration.json. No
// existing calibration.json value changes; the runtime ignores unknown keys until the per-depth
// selection slice lands. sf19lite-d22 is deliberately not a cell: the published movesOnly.sf19 +
// context.sf19 models already ARE that cell (same engine, depth-22 protocol).
//
// The cells file is written with LF line endings and pinned by .gitattributes, so the sha256
// recorded in the pointer is stable across checkouts.
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const RUNS = path.join(ROOT, 'calibration-runs');
const CELL_RE = /^([a-z0-9]+)-d(\d+)$/;
const FAMILIES = ['sf18', 'sf19lite', 'sf19full'];

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function guardCell(dir, models) {
  const m = CELL_RE.exec(dir);
  if (!m) throw Error(`${dir}: not a cell directory`);
  const engine = m[1]; // 'sf18' | 'sf19lite' | 'sf19full' - the cell's engine
  if (models.cell !== dir) throw Error(`${dir}: models.json describes '${models.cell}'`);
  // models.family is the RECIPE family ('sf18' | 'sf19' - the Huber vocabulary the runtime's
  // movesOnly[engine] selection uses), not the engine key: sf19lite and sf19full share 'sf19'.
  const recipeFamily = engine === 'sf18' ? 'sf18' : 'sf19';
  if (models.family !== recipeFamily) throw Error(`${dir}: recipe family mismatch (${models.family})`);
  if (models.depth !== Number(m[2])) throw Error(`${dir}: depth mismatch`);
  if (!models.candidateVersion || models.candidateVersion.length !== 64) throw Error(`${dir}: missing candidateVersion`);
  const cfg = models.engineConfig;
  // The published method: exact depth, Hash 32, MultiPV 1, Skill 20, single thread.
  if (cfg?.budget?.kind !== 'depth' || cfg?.budget?.value !== models.depth
    || cfg?.options?.Hash !== 32 || cfg?.options?.MultiPV !== 1 || cfg?.options?.['Skill Level'] !== 20
    || cfg?.options?.Threads !== 1) {
    throw Error(`${dir}: engine protocol differs from the published method: ${JSON.stringify(cfg?.options)}/${JSON.stringify(cfg?.budget)}`);
  }
  const mo = models.movesOnly?.model;
  // The Huber fit appends a bias term: one coefficient more than the named features (the
  // published models in data/calibration.json share this shape - 9 names, 10 coefficients).
  if (!mo || !Array.isArray(mo.featureNames) || mo.coefficients?.length !== mo.featureNames.length + 1) {
    throw Error(`${dir}: movesOnly model shape`);
  }
  const ctx = models.context?.model;
  if (!ctx || !Array.isArray(ctx.peers) || ctx.peers.length !== ctx.sides || !ctx.bandwidth) {
    throw Error(`${dir}: context kernel shape`);
  }
  return { engine, depth: models.depth };
}

async function main() {
  const cells = {};
  const fittedDepths = Object.fromEntries(FAMILIES.map(f => [f, []]));
  const dirs = (await readdir(RUNS)).sort();
  for (const dir of dirs) {
    const modelsFile = path.join(RUNS, dir, 'models.json');
    let models;
    try { models = JSON.parse(await readFile(modelsFile, 'utf8')); } catch { continue; } // not a fitted cell
    const { engine, depth } = guardCell(dir, models);
    cells[dir] = {
      engine,
      family: models.family,
      depth,
      candidateVersion: models.candidateVersion,
      engineConfig: models.engineConfig,
      movesOnly: { model: models.movesOnly.model, recipe: models.movesOnly.recipe },
      context: {
        model: models.context.model,
        qualityDefinition: models.context.qualityDefinition,
        developmentValidation: models.context.developmentValidation,
      },
    };
    fittedDepths[engine].push(depth);
  }
  for (const f of FAMILIES) fittedDepths[f].sort((a, b) => a - b);
  if (!Object.keys(cells).length) throw Error('no fitted cells found under calibration-runs/');

  // One GZIPPED file per engine family: web-ext's lint refuses to parse JSON files over 5 MB and
  // a family plain-JSON would cross that limit once depths 19-22 are fitted (11 -> 15 cells).
  // Gzip sidesteps the parse entirely (0.37 MB/family now), and both minimum browser versions
  // (Chrome 121, Firefox 140) ship DecompressionStream for the runtime to inflate.
  const generatedAt = new Date().toISOString();
  const files = {};
  for (const engine of FAMILIES) {
    const familyCells = Object.fromEntries(Object.entries(cells).filter(([, c]) => c.engine === engine));
    if (!Object.keys(familyCells).length) continue;
    const doc = {
      schema: 'chess-review-calibration-cells-v1',
      engine,
      generatedAt,
      // sf19lite-d22 is intentionally absent: the published movesOnly.sf19 + context.sf19 models in
      // data/calibration.json already are that cell (identical engine, depth-22 protocol).
      cells: familyCells,
    };
    const gz = gzipSync(Buffer.from(JSON.stringify(doc, null, 2), 'utf8'), { level: 9 });
    const file = `data/calibration-cells-${engine}.json.gz`;
    await writeFile(path.join(ROOT, file), gz);
    files[engine] = { file, sha256: sha256(gz), cells: Object.keys(familyCells).length };
  }

  const calibFile = path.join(ROOT, 'data', 'calibration.json');
  const calib = JSON.parse(await readFile(calibFile, 'utf8'));
  calib.cells = {
    schema: 'chess-review-calibration-cells-v1',
    generatedAt,
    files,
    fittedDepths,
  };
  await writeFile(calibFile, Buffer.from(JSON.stringify(calib, null, 2) + '\n', 'utf8'));

  for (const [engine, f] of Object.entries(files)) {
    console.log(`[cells] ${engine}: ${f.cells} cells -> ${f.file} (${f.sha256.slice(0, 12)}…)`);
  }
  console.log(`[cells] published ${Object.keys(cells).length} cells across ${Object.keys(files).length} family files`);
  console.log(`[cells] fittedDepths ${JSON.stringify(fittedDepths)}`);
  console.log(`[cells] pointer added to ${path.relative(ROOT, calibFile)}`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();