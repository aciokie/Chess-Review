import test from 'node:test';
import assert from 'node:assert/strict';
import {createLearningAnalysisEngine} from '../lib/learning/engine.js';

function engine(build, calls, fail = false) {
  return {
    async setOptions(options) { calls.push({build, options}); if (fail) throw new Error(build + ' unavailable'); },
    terminate() { calls.push({terminated: build}); },
  };
}

test('free puzzle analysis uses the selected bundled build and configured search options', async () => {
  const calls = [];
  const result = await createLearningAnalysisEngine({enginePath: 'sf19full', engineHash: 64, engineSkill: 17}, {
    createWasm: build => engine(build, calls),
    createNative: () => assert.fail('a WASM selection must never switch to native'),
  });
  assert.equal(result.buildKey, 'sf19full');
  assert.deepEqual(calls, [{build: 'sf19full', options: {
    Hash: 64, 'Skill Level': 17, UCI_ShowWDL: true, UCI_LimitStrength: false, UCI_Chess960: false,
  }}]);
});

test('puzzle analysis aliases sf19 to Lite and only Native selection attempts the helper', async () => {
  const liteCalls = [];
  const lite = await createLearningAnalysisEngine({enginePath: 'sf19'}, {
    createWasm: build => engine(build, liteCalls), createNative: () => assert.fail('sf19 is a WASM selection'),
  });
  assert.equal(lite.buildKey, 'sf19lite');

  const nativeCalls = [];
  const native = await createLearningAnalysisEngine({enginePath: 'native19'}, {
    createNative: () => engine('native19', nativeCalls),
    createWasm: build => engine(build, nativeCalls),
  });
  assert.equal(native.buildKey, 'native19');
  assert.equal(nativeCalls[0].build, 'native19');
});

test('a failed selected engine is terminated before the review-ordered WASM fallback', async () => {
  const calls = [];
  const result = await createLearningAnalysisEngine({enginePath: 'native19'}, {
    createNative: () => engine('native19', calls, true),
    createWasm: build => engine(build, calls),
  });
  assert.equal(result.buildKey, 'nnue');
  assert.deepEqual(calls.map(call => call.build || call.terminated), ['native19', 'native19', 'nnue']);
});

test('an unsupported build and malformed settings use safe NNUE defaults', async () => {
  const calls = [];
  const result = await createLearningAnalysisEngine({enginePath: 'unknown', engineHash: 0, engineSkill: 'bad'}, {
    createWasm: build => engine(build, calls), createNative: () => assert.fail('unknown is not Native'),
  });
  assert.equal(result.buildKey, 'nnue');
  assert.equal(calls[0].options.Hash, 16);
  assert.equal(calls[0].options['Skill Level'], 20);
});
