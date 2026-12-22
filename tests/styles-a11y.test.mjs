// Accessibility contract of the analysis-page stylesheet: the interaction-state rules adapted
// from upstream (tip 6f52778a) must survive, and the closed library panel must stay out of the
// tab order. Structural, in the spirit of tests/popup-a11y.test.mjs — the browser-side proof
// (real computed styles, hover-to-open, tab walk) lives in tmp-ext-test/styles-a11y-browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

test('upstream-adapted focus rings and press states are present for every shared component', () => {
  const expected = [
    // Section rail: the ring hugs the icon disc (the button itself stays outline:none).
    /\.section-btn:focus-visible \{ outline: none; \}/,
    /\.section-btn:focus-visible \.section-btn-disc \{ outline: 2px solid var\(--accent\); outline-offset: 3px; \}/,
    /\.section-btn:not\(\.is-current\):active \.section-btn-disc \{ transform: scale\(\.92\); \}/,
    // The disc's base transition is what makes the press scale visible at all.
    /\.section-btn-disc \{[^}]*transition: transform \.12s;/s,
    // Accuracy overview: buttons, quality labels and the retained page rail.
    /\.accuracy-panel button:focus-visible, \.accuracy-panel \.qlabel:focus-visible, \.acc-page:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: -2px; \}/,
    // Reorganize toolbar selects.
    /\.reorg-grid select:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: 2px; \}/,
    // Settings chips.
    /\.set-chip:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: 3px; \}/,
    // Controls bar: the quiet press outline on the aria-labelled icon buttons.
    /\.controls button\[aria-label\]:active:not\(:disabled\) \{/,
  ];
  for (const pattern of expected) assert.match(css, pattern, `missing rule matching ${pattern}`);
});

test('the closed library panel leaves the tab order (visibility, not just transform)', () => {
  // A panel moved off-screen with transform alone stays keyboard-focusable — Tab used to walk
  // into the invisible library controls. The closed state must hide AND delay-show.
  const closed = /\.lib-panel \{[^}]*visibility: hidden;[^}]*transition: transform \.26s[^}]*visibility 0s linear \.26s;[^}]*\}/s;
  assert.match(css, closed, 'the closed .lib-panel must be visibility:hidden with a delayed visibility transition');
  // The open state is the `.open` class the keyboard-accessible tab button drives (hover still
  // works as the mouse path); import pinning goes through the same state now.
  const open = /\.library-rail:hover \.lib-panel, \.library-rail\.open \.lib-panel \{[^}]*transform: translateX\(0\); visibility: visible;/;
  assert.match(css, open, 'hover and .open must reveal the panel immediately');
});

test('the keyboard-accessible library tab and the shared buttons keep their rings', () => {
  // The tab is a real <button> Tab stop (adapted from upstream): font reset, a visible ring,
  // and it reappears when focused while the rail is open.
  assert.match(css, /\.lib-tab \{[^}]*font: inherit;/s, 'the tab button must inherit the page font');
  assert.match(css, /\.lib-tab:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: 2px; \}/);
  assert.match(css, /\.library-rail\.open \.lib-tab:focus-visible \{ opacity: 1; \}/);
  // Upstream's remaining shared-component rings (lc-open is upstream-only and has no fork target).
  assert.match(css, /\.lc-fav:focus-visible, \.engine-line:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: 2px; \}/);
});