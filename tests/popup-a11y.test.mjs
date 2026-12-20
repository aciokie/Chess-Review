// The popup's accessibility contract: a themed :focus-visible ring for every keyboard-focusable
// control that has no focus indicator of its own, and a blanket prefers-reduced-motion guard —
// the same two things progress.html already ships. The popup styles live inline in popup.html,
// so these tests read the REAL shipped block: raw-source assertions lock the contract against
// accidental deletion, and the JSDOM parse proves the rules are syntactically valid (a typo'd
// rule would silently never reach a browser).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../popup.html', import.meta.url), 'utf8');

test('every popup control class gets a themed keyboard focus ring', () => {
  // Buttons, the language picker, the <details> summaries and any link: the house accent ring.
  assert.match(html, /button:focus-visible,\s*select:focus-visible,\s*summary:focus-visible,\s*a:focus-visible\s*\{\s*outline:\s*2px solid var\(--accent\);\s*outline-offset:\s*2px;/);
  // Text inputs keep their existing border-colour focus indicator instead of doubling it —
  // that rule must survive, or keyboard users lose the only feedback on the fields.
  assert.match(html, /input:focus,\s*textarea:focus\s*\{\s*outline:\s*none;\s*border-color:/);
});

test('the popup honours prefers-reduced-motion with a blanket guard', () => {
  const dom = new JSDOM(html);
  const sheets = [...dom.window.document.styleSheets];
  assert.ok(sheets.length, 'the popup ships a stylesheet');
  const media = sheets.flatMap(sheet => { try { return [...sheet.cssRules]; } catch { return []; } })
    .filter(rule => rule.media || rule.conditionText);
  const reduce = media.find(rule =>
    String(rule.conditionText || rule.media?.mediaText || '').includes('prefers-reduced-motion'));
  assert.ok(reduce, 'a prefers-reduced-motion media rule exists and parses');
  const inner = [...reduce.cssRules].map(rule => rule.cssText).join(' ');
  assert.match(inner, /transition:\s*none\s*!important/);
  assert.match(inner, /animation:\s*none\s*!important/);
});