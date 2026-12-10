import test from 'node:test';
import assert from 'node:assert/strict';
import {popup} from './helpers/popup.mjs';

test('popup opens the standalone Learn page without changing review storage', async t => {
  const state = {
    settings: { practice: { active: true }, enginePath: 'native19' },
    library: [{ id: 'saved-review', pgn: '1. e4 *' }],
    'analysis:saved-review': { engineBuild: 'native19', settingsKey: 'locked' },
    'learning:v1': { schema: 1, puzzles: {} },
  };
  const ui = await popup(t, {storage: state});
  ui.$('learnMode').click();
  await ui.settle();
  assert.equal(ui.calls.createdTabs.length, 1);
  assert.equal(ui.calls.createdTabs[0].url, 'chrome-extension://test/learn.html');
  assert.equal(ui.calls.closed, 1);
  assert.deepEqual(ui.writes, []);
  assert.deepEqual(ui.store, state);
});
