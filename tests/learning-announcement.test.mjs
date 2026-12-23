// The one-time install tour (upstream's lib/learning-announcement.js, ported 2026-12-22 with
// the fork's two-step list: Playstyle -> engine explanations; upstream's Learn step is gone —
// this fork's Learn lives behind the extension icon). Adapted from upstream's suite: the
// claim/lock/persistence/fail-closed tests are upstream's verbatim (the module is unchanged
// there); the flow tests follow the fork's step count; the engine-app tests drive the fork's
// setSetting('engineExplanations') instead of upstream's coach-replies plumbing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { claimLearningAnnouncement, claimDeferredExplanations, mountLearningAnnouncement, INTRO_STEPS,
  INTRO_TOUR_SEEN as seen, INTRO_EXPLANATIONS_PENDING as pending, INTRO_NEW_INSTALL as newInstall } from '../lib/learning-announcement.js';
const legacy = ['learningAnnouncement:puzzles:seen', 'learningAnnouncement:puzzles:disabled'];
import { app, loadGame, settle } from './helpers/app.mjs';

// A new installation unless `installed` is false (the background page sets the marker on install).
function persistence({ installed = true } = {}) {
  const data = installed ? { [newInstall]: true } : {}, backup = new Map();
  let pendingChain = Promise.resolve();
  const storage = {
    async get(keys) { return Object.fromEntries(keys.map(key => [key, data[key]])); },
    async set(values) { Object.assign(data, structuredClone(values)); },
  };
  const local = { getItem: key => backup.get(key) ?? null, setItem: (key, value) => backup.set(key, value) };
  // Simulate a shared origin lock across independently mounted extension tabs.
  const locks = { request(name, callback) {
    assert.equal(name, 'chess-review-learning-announcement');
    const result = pendingChain.then(callback); pendingChain = result.catch(() => {}); return result;
  } };
  return { storage, local, locks, data, backup };
}

test('claim persists before showing and never repeats, after settings resets or later updates', async () => {
  const p = persistence();
  assert.equal(await claimLearningAnnouncement(p), true);
  assert.equal(p.data[seen], true); assert.equal(p.backup.get(seen), 'true');
  assert.equal(await claimLearningAnnouncement(p), false);
  Object.assign(p.data, { settings: {}, layout: null, 'learning:v1': {}, settingsResetFor040: true });
  assert.equal(await claimLearningAnnouncement(p), false);
  p.backup.clear(); // Extension storage alone survives a browser restart.
  assert.equal(await claimLearningAnnouncement(p), false);
});

test('simultaneous first opens in different windows claim exactly once', async () => {
  const p = persistence();
  const results = await Promise.all(Array.from({ length: 12 }, () => claimLearningAnnouncement(p)));
  assert.equal(results.filter(Boolean).length, 1);
});

test('the independent local backup suppresses a lost extension marker', async () => {
  const p = persistence(); await claimLearningAnnouncement(p); delete p.data[seen];
  assert.equal(await claimLearningAnnouncement(p), false);
});

test('updating users, without the new-install marker, never claim the intro', async () => {
  for (const marker of [undefined, ...legacy]) {
    const p = persistence({ installed: false });
    if (marker) p.data[marker] = true;
    assert.equal(await claimLearningAnnouncement(p), false, marker || 'no marker');
    assert.equal(p.data[seen], undefined); assert.equal(p.backup.get(seen), undefined);
  }
  const p = persistence({ installed: false }); p.data[newInstall] = 'true';
  assert.equal(await claimLearningAnnouncement(p), false, 'Only a saved true counts');
});

test('an engine card left waiting from an earlier tour is dropped for updating users', async () => {
  const updating = persistence({ installed: false }); updating.data[pending] = true;
  assert.equal(await claimDeferredExplanations(updating), 'done');
  assert.equal(updating.data[pending], true, 'Nothing is written');
  const fresh = persistence(); fresh.data[pending] = true;
  assert.equal(await claimDeferredExplanations(fresh), 'show');
  assert.equal(fresh.data[pending], false);
});

test('a page mounted for an updating user shows nothing and stores nothing', async t => {
  const p = setup(t, { shared: persistence({ installed: false }) }), controller = p.mount();
  await controller.ready; await settle();
  assert.equal(p.card(), null); assert.equal(p.data[seen], undefined);
  assert.deepEqual(p.settingsChanges, []);
});

for (const failure of ['read', 'write', 'readback', 'missing-write', 'local-read', 'lock', 'missing-lock']) {
  test(`persistence failure ${failure} fails closed without showing an unrecorded intro`, async () => {
    const p = persistence(); let reads = 0;
    if (failure === 'read') p.storage.get = async () => { throw Error('read failed'); };
    if (failure === 'write') p.storage.set = async () => { throw Error('write failed'); };
    if (failure === 'readback') { const get = p.storage.get; p.storage.get = async keys => { if (++reads > 1) throw Error('readback failed'); return get(keys); }; }
    if (failure === 'missing-write') p.storage.set = async () => {};
    if (failure === 'local-read') p.local.getItem = () => { throw Error('blocked'); };
    if (failure === 'lock') p.locks.request = async () => { throw Error('lock unavailable'); };
    if (failure === 'missing-lock') p.locks = null;
    assert.equal(await claimLearningAnnouncement(p), false);
  });
}

test('a failed backup write still relies on confirmed extension persistence', async () => {
  const p = persistence(); p.local.setItem = () => { throw Error('quota'); };
  assert.equal(await claimLearningAnnouncement(p), true);
  assert.equal(await claimLearningAnnouncement(p), false);
});

test('a hidden or closed page cannot claim while waiting for the origin lock', async () => {
  const p = persistence(); let eligible = true;
  const result = claimLearningAnnouncement({ ...p, eligible: () => eligible }); eligible = false;
  assert.equal(await result, false); assert.equal(p.data[seen], undefined);
});

function setup(t, { hidden = false, motion = false, game = true, shared, explanationsDelay = 0 } = {}) {
  // The fork's tour has two steps: the Playstyle rail button, then the explanations switch.
  // The rail's Learn button is a deliberate placeholder and is NOT a tour target.
  const toggle = '<button class="ip-explanations-toggle" data-section="explanations"></button>';
  const dom = new JSDOM(`<header class="topbar"></header><nav class="section-rail"><button class="section-btn" data-section="playstyle">Playstyle</button></nav><div id="canvas"><div class="insight-panel">${game ? toggle : ''}</div></div>`,
    { url: 'https://extension.test', pretendToBeVisual: true });
  // Tabs of one browser profile share extension storage and the origin lock.
  const p = shared || persistence();
  Object.defineProperty(dom.window.navigator, 'locks', { value: p.locks });
  let visibility = hidden ? 'hidden' : 'visible';
  Object.defineProperty(dom.window.document, 'visibilityState', { get: () => visibility });
  const settingsChanges = [];
  // The paced engine demonstration has its own test against the real app.
  const mount = () => mountLearningAnnouncement({ document: dom.window.document, storage: p.storage, motion: () => motion,
    explanationsDelay, setEngineExplanations: enabled => { settingsChanges.push(enabled); } });
  t.after(() => dom.window.close());
  const document = dom.window.document;
  return { ...p, dom, document, mount, settingsChanges,
    card: () => document.querySelector('.learning-announcement'),
    highlighted: () => [...document.querySelectorAll('.learning-announcement-target')].map(button => button.dataset.section),
    loadGame() { document.querySelector('.insight-panel').innerHTML = toggle; },
    async watched() { await new Promise(resolve => dom.window.setTimeout(resolve, 150)); await settle(); },
    visible() { visibility = 'visible'; document.dispatchEvent(new dom.window.Event('visibilitychange')); } };
}

const title = p => p.card()?.querySelector('h2').textContent;
const gotIt = p => p.card().querySelector('.learning-announcement-dismiss').click();

test('the same card introduces the player profile and finally engine explanations', async t => {
  const p = setup(t), controller = p.mount(); await controller.ready;
  const card = p.card();
  assert.ok(card);
  assert.deepEqual(p.highlighted(), ['playstyle']);
  assert.equal(card.querySelector('h2').textContent, INTRO_STEPS[0].title);
  assert.equal(card.querySelector('.learning-announcement-eyebrow').textContent, 'Welcome to Chess Review');
  assert.deepEqual([...card.querySelectorAll('button')].map(button => button.textContent), ['Got it'], 'No opt-out button');
  assert.equal(card.querySelector('.learning-announcement-steps').getAttribute('aria-label'), 'Step 1 of 2');
  assert.deepEqual(p.settingsChanges, [false], 'The intro starts with explanations off');
  assert.equal(p.document.querySelectorAll('.learning-announcement-arrow').length, 1);
  assert.equal(p.document.activeElement, p.document.body, 'Non-modal intro must not steal focus');
  card.querySelector('.learning-announcement-dismiss').click();
  assert.equal(p.card(), card, 'The card morphs instead of being replaced');
  assert.equal(controller.step, 1);
  assert.deepEqual(p.highlighted(), ['explanations']);
  assert.equal(card.querySelector('h2').textContent, 'Engine explanations');
  assert.equal(card.querySelector('.learning-announcement-steps').getAttribute('aria-label'), 'Step 2 of 2');
  assert.deepEqual([...card.querySelectorAll('.learning-announcement-steps i')].map(dot => dot.classList.contains('active')), [false, true]);
  // The delay-0 demonstration runs synchronously at renderStep; its microtask chain
  // (setEngineExplanations -> enablingExplanations clearing) must flush before the
  // final Got it — a click during it is swallowed by the guard, as designed.
  await settle();
  gotIt(p);
  assert.equal(p.card(), null);
  assert.equal(p.document.querySelector('.learning-announcement-arrows'), null);
  assert.deepEqual(p.highlighted(), []);
  assert.deepEqual(p.settingsChanges, [false, true]);
  const reopened = p.mount(); await reopened.ready;
  assert.equal(p.card(), null, 'Finishing the tour never shows it again');
  assert.deepEqual(p.settingsChanges, [false, true], 'Reopening does not reset the preference');
});

test('the animated morph ignores repeated clicks and lands on the explanations step', async t => {
  const p = setup(t, { motion: true }), win = p.dom.window;
  const pending = [];
  win.Element.prototype.animate = function () {
    assert.equal(INTRO_STEPS.some(step => this.matches(step.target)), false, 'Tour animations stay on the callout');
    let resolve; const finished = new Promise(r => { resolve = r; });
    const animation = { finished, playState: 'running', cancel() { this.playState = 'idle'; resolve(); }, finish: () => resolve() };
    pending.push(animation); return animation;
  };
  const controller = p.mount(); await controller.ready;
  const button = p.card().querySelector('.learning-announcement-dismiss');
  button.click(); button.click(); button.click();
  assert.equal(controller.step, 0, 'Text swaps only once the slide-out ends');
  pending.splice(0).forEach(animation => animation.finish()); await settle();
  assert.equal(controller.step, 1);
  assert.ok(p.card(), 'Extra clicks during the morph must not dismiss the card');
  assert.deepEqual(p.highlighted(), ['explanations']);
  pending.splice(0).forEach(animation => animation.finish()); await settle();
  await new Promise(resolve => win.setTimeout(resolve, 200));
  assert.equal(p.document.querySelector('.learning-announcement-morph'), null);
  button.click();
  assert.equal(p.card().inert, true, 'The final Got it pops the card away');
  pending.splice(0).forEach(animation => animation.finish()); await settle();
  assert.equal(p.card(), null);
});

test('the morph timeout still advances to engine explanations', async t => {
  const p = setup(t, { motion: true }), win = p.dom.window;
  const controller = p.mount(); await controller.ready;
  p.card().querySelector('button').click();
  win.Element.prototype.animate = () => ({ finished: new Promise(() => {}), cancel() {} });
  p.card().querySelector('button').click();
  await new Promise(resolve => win.setTimeout(resolve, 950));
  assert.equal(controller.step, 1);
  assert.deepEqual(p.settingsChanges, [false, true]);
});

function engineApp(t, { motion = false, explanationsDelay = 0 } = {}) {
  const a = app(t), p = persistence(), doc = a.dom.window.document;
  loadGame(a, '1. e4 e5'); a.state.settings.coach = 'old_soviet';
  a.call('computeDerived'); a.call('buildUI'); a.call('renderAll'); a.call('applySettings');
  Object.defineProperty(a.dom.window.navigator, 'locks', { value: { request: (name, callback) =>
    name === 'chess-review-settings' ? callback() : p.locks.request(name, callback) } });
  const changes = [];
  const controller = mountLearningAnnouncement({ document: doc, storage: p.storage, motion: () => motion, explanationsDelay,
    setEngineExplanations: async enabled => { changes.push(enabled); await a.call('setSetting', 'engineExplanations', enabled); } });
  t.after(() => controller.dispose());
  return { a, doc, changes, controller, gotIt: () => doc.querySelector('.learning-announcement-dismiss'),
    wait: ms => new Promise(resolve => a.dom.window.setTimeout(resolve, ms)) };
}

test('engine explanations target follows the live switch after Insights rerenders', async t => {
  const { a, doc, changes, controller, gotIt } = engineApp(t); await controller.ready;
  assert.ok(doc.querySelector('.learning-announcement'));
  assert.equal(a.state.settings.engineExplanations, false);
  const oldSwitch = doc.querySelector('.ip-explanations-toggle');
  assert.ok(oldSwitch, 'the opening strip carries the inline switch');
  const button = gotIt(); button.focus();
  gotIt().click(); gotIt().click(); await settle();
  assert.equal(doc.activeElement, button, 'Saving the preference keeps keyboard focus on Got it');
  assert.equal(oldSwitch.isConnected, false, 'Insights rebuilt the switch on save');
  assert.equal(doc.querySelector('.ip-explanations-toggle').getAttribute('aria-checked'), 'true');
  assert.ok(doc.querySelector('.ip-explanations-toggle.learning-announcement-target'));
  assert.equal(a.store.settings.engineExplanations, true);
  gotIt().click();
  assert.deepEqual(changes, [false, true]);
  assert.equal(a.state.settings.engineExplanations, true);
});

test('the paced engine card turns explanations on by itself, slides the switch, then closes', async t => {
  const { a, doc, changes, controller, gotIt, wait } = engineApp(t, { motion: true, explanationsDelay: 100 });
  a.dom.window.matchMedia = () => ({ matches: false });
  await controller.ready;
  // jsdom never fires the rig's load event: mark any mounted portrait ready so the
  // "let the coach arrive" choreography does not stall the paced demonstration.
  doc.querySelector('.coach-frame')?.classList.add('ready');
  gotIt().click(); // playstyle -> explanations; the paced demonstration starts on its own
  const dismiss = () => doc.querySelector('.learning-announcement-dismiss');
  for (let i = 0; i < 300 && changes.length < 2; i++) await wait(10);
  assert.deepEqual(changes, [false, true], 'the demonstration saves the setting by itself');
  assert.equal(a.store.settings.engineExplanations, true);
  const live = doc.querySelector('.ip-explanations-toggle');
  assert.equal(live?.getAttribute('aria-checked'), 'true', 'the on-screen switch slid on');
  for (let i = 0; i < 200 && dismiss()?.hasAttribute('aria-disabled'); i++) await wait(10);
  const button = dismiss();
  assert.ok(button, 'the card is still there, waiting for the choreography to settle');
  assert.equal(button.hasAttribute('aria-disabled'), false, 'Got it readies once the demonstration settles');
  button.click(); await wait(300);
  assert.equal(doc.querySelector('.learning-announcement'), null);
});

test('skipping the engine card before the switch moves still turns explanations on at once', async t => {
  const { doc, changes, controller } = engineApp(t, { explanationsDelay: 5000 }); await controller.ready;
  // explanationsDelay is huge: the paced demonstration has not touched the switch yet.
  doc.querySelector('.learning-announcement-dismiss').click(); await settle(); // playstyle -> explanations
  doc.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
  assert.equal(doc.querySelector('.learning-announcement'), null);
  assert.deepEqual(changes, [false, true], 'closing mid-demonstration still applies the setting at once');
});

test('closing the tab mid-morph cleans up without a late swap', async t => {
  const p = setup(t, { motion: true }), win = p.dom.window;
  win.Element.prototype.animate = () => ({ finished: new Promise(() => {}), cancel() {} });
  const controller = p.mount(); await controller.ready;
  p.card().querySelector('.learning-announcement-dismiss').click();
  win.dispatchEvent(new win.Event('pagehide'));
  assert.equal(p.card(), null);
  await new Promise(resolve => win.setTimeout(resolve, 950));
  assert.equal(p.card(), null); assert.deepEqual(p.highlighted(), []);
});

for (const step of [0, 1]) {
  for (const dismissal of ['[data-section=playstyle]', 'Escape', 'pagehide']) {
    test(`closing step ${step + 1} with ${dismissal} cleans up and never repeats on reopen`, async t => {
      const p = setup(t), controller = p.mount(); await controller.ready;
      for (let i = 0; i < step; i++) { p.card().querySelector('.learning-announcement-dismiss').click(); await settle(); }
      assert.equal(controller.step, step);
      if (dismissal === 'Escape') p.document.dispatchEvent(new p.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      else if (dismissal === 'pagehide') p.dom.window.dispatchEvent(new p.dom.window.Event('pagehide'));
      else p.document.querySelector(dismissal).click();
      assert.equal(p.card(), null);
      assert.equal(p.document.querySelector('.learning-announcement-arrows'), null);
      assert.deepEqual(p.highlighted(), []);
      assert.equal(p.data[seen], true);
      await settle();
      assert.deepEqual(p.settingsChanges, [false, true], 'Completing or skipping leaves explanations on');
      const reopened = p.mount(); await reopened.ready;
      assert.equal(p.card(), null);
      reopened.dispose();
    });
  }
}

test('opening in a background tab waits for visibility without consuming the intro', async t => {
  const p = setup(t, { hidden: true }), controller = p.mount(); await controller.ready;
  assert.equal(p.data[seen], undefined); assert.equal(p.card(), null);
  p.visible(); await settle();
  assert.ok(p.card()); controller.dispose();
});

test('without a game the tour stops after the profile step and the first game shows the engine card', async t => {
  const p = setup(t, { game: false }), controller = p.mount(); await controller.ready;
  assert.equal(title(p), INTRO_STEPS[0].title);
  assert.equal(p.data[pending], true, 'The engine card is owed before anything can interrupt the tour');
  gotIt(p); await settle();
  assert.equal(p.card(), null, 'Advancing without a switch ends the visible tour');
  assert.deepEqual(p.highlighted(), []);
  assert.deepEqual(p.settingsChanges, [false], 'Explanations wait for the card that demonstrates them');
  await p.watched();
  assert.equal(p.card(), null, 'Nothing shows while the workspace stays empty');
  p.loadGame(); await p.watched();
  assert.equal(title(p), 'Engine explanations');
  assert.equal(p.card().querySelector('.learning-announcement-steps').getAttribute('aria-label'), 'Step 2 of 2');
  assert.deepEqual(p.highlighted(), ['explanations']);
  assert.deepEqual(p.settingsChanges, [false, true]);
  assert.equal(p.data[pending], false);
  gotIt(p);
  assert.equal(p.card(), null);
  p.loadGame(); await p.watched();
  assert.equal(p.card(), null, 'The engine card shows once');
  const reopened = p.mount(); await reopened.ready;
  assert.equal(p.card(), null); reopened.dispose();
});

for (const dismissal of ['Escape', 'pagehide']) {
  test(`skipping the gameless tour with ${dismissal} still shows the engine card with a game in another tab`, async t => {
    const blank = setup(t, { game: false }), controller = blank.mount(); await controller.ready;
    if (dismissal === 'Escape') blank.document.dispatchEvent(new blank.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    else blank.dom.window.dispatchEvent(new blank.dom.window.Event('pagehide'));
    assert.equal(blank.card(), null); await settle();
    assert.deepEqual(blank.settingsChanges, [false]);
    const tabs = [setup(t, { shared: blank }), setup(t, { shared: blank })];
    const mounted = tabs.map(tab => tab.mount());
    await Promise.all(mounted.map(tab => tab.ready));
    assert.equal(tabs.filter(tab => tab.card()).length, 1, 'Exactly one tab shows the engine card');
    const shown = tabs.find(tab => tab.card());
    assert.equal(title(shown), 'Engine explanations');
    assert.deepEqual(shown.settingsChanges, [true]);
    gotIt(shown); mounted.forEach(tab => tab.dispose());
    const later = setup(t, { shared: blank }), again = later.mount(); await again.ready;
    assert.equal(later.card(), null); again.dispose();
  });
}

test('a game loaded during the tour lets it continue straight to engine explanations', async t => {
  const p = setup(t, { game: false }), controller = p.mount(); await controller.ready;
  p.loadGame(); gotIt(p); await settle();
  assert.equal(title(p), 'Engine explanations');
  assert.deepEqual(p.settingsChanges, [false, true]);
  assert.equal(p.data[pending], false);
  gotIt(p); await p.watched();
  assert.equal(p.card(), null); controller.dispose();
});

test('closing the game mid-tour defers the engine card to the next game', async t => {
  const p = setup(t), controller = p.mount(); await controller.ready;
  assert.equal(p.data[pending], undefined, 'A tour with a game owes nothing');
  p.document.querySelector('.insight-panel').innerHTML = '';
  gotIt(p); await settle();
  assert.equal(p.card(), null);
  assert.equal(p.data[pending], true);
  p.loadGame(); await p.watched();
  assert.equal(title(p), 'Engine explanations'); controller.dispose();
});

test('the engine card waits while a covering workspace is open', async t => {
  const p = setup(t, { game: false }), controller = p.mount(); await controller.ready;
  gotIt(p); await settle();
  p.document.body.classList.add('has-learning');
  p.loadGame(); await p.watched();
  assert.equal(p.card(), null);
  p.document.body.classList.remove('has-learning'); await p.watched();
  assert.equal(title(p), 'Engine explanations'); controller.dispose();
});

test('a missing section button means no tour and no consumed marker', async t => {
  const p = setup(t); p.document.querySelector('[data-section=playstyle]').remove();
  const controller = p.mount(); await controller.ready;
  assert.equal(p.card(), null); assert.equal(p.data[seen], undefined);
});

test('the card moves off the highlighted button in a narrow window', async t => {
  const p = setup(t), win = p.dom.window;
  Object.defineProperties(win, { innerWidth: { value: 500 }, innerHeight: { value: 800 } });
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
  win.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains('topbar')) return rect(0, 0, 500, 52);
    if (this.dataset.section === 'playstyle') return rect(300, 80, 100, 34);
    if (this.classList.contains('learning-announcement')) return rect(204, parseFloat(this.style.top) || 0, 280, 200);
    return rect(0, 0, 0, 0);
  };
  Object.defineProperty(win.HTMLElement.prototype, 'offsetHeight', { get() { return this.classList.contains('learning-announcement') ? 200 : 0; } });
  const controller = p.mount(); await controller.ready;
  const card = p.card().getBoundingClientRect();
  assert.ok(card.top >= 130); assert.ok(card.bottom <= win.innerHeight - 16);
  const arrow = p.document.querySelector('.learning-announcement-arrow');
  assert.notEqual(arrow.style.display, 'none');
  assert.match(arrow.getAttribute('d'), /^M 350 \d+/, 'The arrow leaves the card toward the button above it');
});

test('disposing during an unfinished claim cannot mount a late intro', async t => {
  const p = setup(t), controller = p.mount(); controller.dispose(); await controller.ready;
  assert.equal(p.data[seen], undefined); assert.equal(p.card(), null);
});