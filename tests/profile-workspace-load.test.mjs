// The Player-profile UI (stage 5a) is 26 upstream modules copied byte-exactly, reachable only
// through lib/profile-loader.js. Nothing imports it yet, so this test is what keeps the port from
// rotting: a broken import, a renamed export or a module that stops evaluating fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// The workspace builds DOM at module scope in places, so give the import a browser-like global.
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://www.chess.com/', pretendToBeVisual: true });
for (const key of ['window', 'document', 'navigator', 'DOMParser', 'MutationObserver', 'IntersectionObserver',
  'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'Node', 'Element', 'HTMLElement',
  'SVGElement', 'CustomEvent', 'Event', 'Image']) {
  if (dom.window[key] !== undefined && globalThis[key] === undefined) globalThis[key] = dom.window[key];
}

test('the profile UI loads through the lazy loader and exposes its workspaces', async () => {
  const { loadProfileWorkspace, loadProfileStory } = await import('../lib/profile-loader.js');
  const workspace = await loadProfileWorkspace();
  assert.equal(typeof workspace.ProfileWorkspace, 'function', 'workspace.js exports ProfileWorkspace');
  assert.ok(workspace.SITE_NAMES, 'workspace.js exports SITE_NAMES');
  const story = await loadProfileStory();
  assert.equal(typeof story.StoryWorkspace, 'function', 'designs/story.js exports StoryWorkspace');
  assert.ok(story.SMALL_SHARE || story.smallShare, 'story.js exports the small share payload');
});

test('the profile UI modules still link against the fork', async () => {
  // These are the modules the workspace pulls in that live OUTSIDE lib/profile: if the fork ever
  // renames one of their exports, the dynamic import above would reject — assert the chain directly
  // so the failure names the module instead of surfacing as a loader error.
  const board = await import('../lib/profile/board.js');
  assert.ok(board, 'board.js evaluates');
  const transition = await import('../lib/profile/transition.js');
  assert.equal(typeof transition.glidePieces, 'function');
  assert.equal(typeof transition.knightsTour, 'function');
  const preparation = await import('../lib/profile/preparation.js');
  assert.equal(typeof preparation.createPreparation, 'function');
  const share = await import('../lib/profile/share.js');
  assert.equal(typeof share.decodeProfile, 'function', 'share.js decodes a shared profile payload');
});
