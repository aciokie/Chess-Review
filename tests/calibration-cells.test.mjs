import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

test('every per-family cells file matches its pointer entry in data/calibration.json', async () => {
  const calib = JSON.parse(await readFile('data/calibration.json', 'utf8'));
  assert.equal(calib.cells.schema, 'chess-review-calibration-cells-v1');
  assert.ok(calib.cells.files, 'calibration.json carries the per-family files pointer');
  const engines = [];
  let total = 0;
  for (const [engine, f] of Object.entries(calib.cells.files)) {
    const bytes = await readFile(f.file);
    assert.equal(sha256(bytes), f.sha256, `${f.file} sha256`);
    const doc = JSON.parse(gunzipSync(bytes));
    assert.equal(doc.schema, 'chess-review-calibration-cells-v1', f.file);
    assert.equal(doc.engine, engine, f.file);
    assert.equal(Object.keys(doc.cells).length, f.cells, f.file);
    for (const [key, cell] of Object.entries(doc.cells)) {
      const m = /^([a-z0-9]+)-d(\d+)$/.exec(key);
      assert.ok(m, `cell key ${key} is <engine>-d<depth>`);
      assert.equal(cell.engine, engine, key);
      assert.equal(cell.depth, Number(m[2]), key);
      engines.push({ engine, depth: cell.depth });
      total++;
    }
  }
  assert.equal(total, 33);
  // fittedDepths must mirror the cells actually present, per engine.
  const byEngine = {};
  for (const { engine, depth } of engines) (byEngine[engine] ??= []).push(depth);
  for (const d of Object.values(byEngine)) d.sort((a, b) => a - b);
  for (const [engine, depths] of Object.entries(byEngine)) {
    assert.deepEqual(calib.cells.fittedDepths[engine], depths, `${engine} fittedDepths`);
  }
});

test('every cell carries the published search protocol and usable models', async () => {
  const calib = JSON.parse(await readFile('data/calibration.json', 'utf8'));
  assert.equal(Object.keys(calib.cells.files).length, 3);
  let seen = 0;
  for (const f of Object.values(calib.cells.files)) {
    const doc = JSON.parse(gunzipSync(await readFile(f.file)));
    for (const [key, cell] of Object.entries(doc.cells)) {
      const cfg = cell.engineConfig;
      // The published method: exact depth, Hash 32, MultiPV 1, Skill 20, single thread.
      assert.equal(cfg.budget.kind, 'depth', key);
      assert.equal(cfg.budget.value, cell.depth, key);
      assert.equal(cfg.options.Hash, 32, key);
      assert.equal(cfg.options.MultiPV, 1, key);
      assert.equal(cfg.options['Skill Level'], 20, key);
      assert.equal(cfg.options.Threads, 1, key);
      // The Huber fit appends a bias term: one coefficient more than the named features.
      assert.equal(cell.movesOnly.model.coefficients.length, cell.movesOnly.model.featureNames.length + 1, key);
      assert.equal(cell.context.model.peers.length, cell.context.model.sides, key);
      assert.match(cell.candidateVersion, /^[0-9a-f]{64}$/, key);
      assert.ok(cell.context.qualityDefinition, `${key}: quality definition`);
      seen++;
    }
  }
  assert.equal(seen, 33);
});

test('cells provenance: sf18-d8 is the first fitted cell from the original fit run', async () => {
  const doc = JSON.parse(gunzipSync(await readFile('data/calibration-cells-sf18.json.gz')));
  assert.ok(doc.cells['sf18-d8'].candidateVersion.startsWith('70bd21a7c479'));
});

test('sf19lite-d22 is not a cell: the published sf19 models already are that cell', async () => {
  for (const engine of ['sf18', 'sf19lite', 'sf19full']) {
    const doc = JSON.parse(gunzipSync(await readFile(`data/calibration-cells-${engine}.json.gz`)));
    assert.ok(!doc.cells['sf19lite-d22'], `${engine}: no sf19lite-d22 cell`);
    assert.ok(!doc.cells['sf18-d19'], `${engine}: unfitted depths are absent`);
  }
  const calib = JSON.parse(await readFile('data/calibration.json', 'utf8'));
  // The family-level sf19 models the unlock will alias for depth 22.
  assert.ok(calib.movesOnly.sf19.model);
  assert.ok(calib.context.sf19.model);
});

test('family-level fallback models remain in data/calibration.json untouched in shape', async () => {
  const calib = JSON.parse(await readFile('data/calibration.json', 'utf8'));
  for (const key of ['quality', 'clsWp', 'classification', 'context.model', 'context.sf19',
    'movesOnly.sf18', 'movesOnly.sf19']) {
    const v = key.split('.').reduce((o, k) => o?.[k], calib);
    assert.ok(v, `${key} present`);
  }
  // The published bias-term shape must survive any future re-serialization.
  for (const engine of ['sf18', 'sf19']) {
    const mo = calib.movesOnly[engine].model;
    assert.equal(mo.coefficients.length, mo.featureNames.length + 1, engine);
  }
});