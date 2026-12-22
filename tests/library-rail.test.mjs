// The library rail's keyboard-accessible open state (adapted from upstream tip 6f52778a):
// the tab is a real <button> Tab stop with the aria contract, `.open` is the single state class,
// Escape closes and returns focus, hover/click/outside-mousedown all route through
// setLibraryOpen, and a running import keeps the rail open. Everything is driven through the
// real DOM exactly the way a user or a screen reader would.
import test from 'node:test';
import assert from 'node:assert/strict';
import { app, loadGame } from './helpers/app.mjs';

function railApp(t) {
  const a = app(t);
  loadGame(a, '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *');
  a.call('buildUI');
  const doc = a.dom.window.document;
  const win = a.dom.window;
  return {
    a, doc, win,
    rail: doc.getElementById('libraryRail'),
    tab: doc.querySelector('.lib-tab'),
    panel: doc.querySelector('.lib-panel'),
    fire: (node, type, init) => node.dispatchEvent(new win.MouseEvent(type, { bubbles: false, ...init })),
    key: (node, k) => node.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })),
  };
}

test('the library tab is a real button with the upstream ARIA contract', t => {
  const { tab, panel, rail, a } = railApp(t);
  assert.equal(tab.tagName, 'BUTTON'); // enhancement over upstream: a real Tab stop, no tabindex="-1"
  assert.equal(tab.getAttribute('aria-label'), 'Library'); // label-in-name: matches the visible text
  assert.equal(tab.getAttribute('aria-controls'), 'libraryPanel');
  assert.equal(panel.id, 'libraryPanel');
  assert.equal(tab.getAttribute('aria-expanded'), 'false');
  assert.equal(rail.classList.contains('open'), false);
  assert.equal(a.state.libraryOpen, false);
  assert.equal(panel.inert, true, 'the closed panel is inert as well as visibility-hidden');
});

test('clicking the tab toggles the rail open and closed', t => {
  const { tab, rail, a } = railApp(t);
  tab.click();
  assert.ok(rail.classList.contains('open'));
  assert.equal(tab.getAttribute('aria-expanded'), 'true');
  assert.equal(a.state.libraryOpen, true);
  assert.equal(rail.querySelector('.lib-panel').inert, false);
  tab.click();
  assert.ok(!rail.classList.contains('open'));
  assert.equal(tab.getAttribute('aria-expanded'), 'false');
});

test('Escape closes the rail and returns focus to the tab', t => {
  const { tab, rail, doc, key } = railApp(t);
  tab.focus();
  tab.click();
  assert.ok(rail.classList.contains('open'));
  key(tab, 'Escape');
  assert.ok(!rail.classList.contains('open'), 'Escape force-closes even without a flag');
  assert.equal(tab.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.activeElement, tab, 'focus returns to the tab so keyboard users keep their place');
});

test('hover opens the rail and leaving closes it', t => {
  const { rail, fire } = railApp(t);
  fire(rail, 'mouseenter');
  assert.ok(rail.classList.contains('open'));
  fire(rail, 'mouseleave');
  assert.ok(!rail.classList.contains('open'));
});

test('an outside mousedown closes the rail', t => {
  const { doc, rail, win, fire } = railApp(t);
  fire(rail, 'mouseenter');
  assert.ok(rail.classList.contains('open'));
  doc.body.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true }));
  assert.ok(!rail.classList.contains('open'));
});

test('a running import keeps the rail open; force closes it', t => {
  const { a, rail } = railApp(t);
  a.run('libraryImport = { pinned: () => true }');
  try {
    a.run('setLibraryOpen(false)');
    assert.ok(rail.classList.contains('open'), 'a close attempt during a pinned import is ignored');
    a.run('setLibraryOpen(false, { force: true })');
    assert.ok(!rail.classList.contains('open'), 'force closes even while pinned');
  } finally {
    a.run('libraryImport = null');
  }
});