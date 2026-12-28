import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const script = readFileSync(new URL('../content.js', import.meta.url), 'utf8');

// Chess.com's figurine notation draws the piece as a CSS icon: the node's text holds only the square.
test('the page move list keeps the piece letters when Chess.com shows figurines', (t) => {
  const node = (san, piece) => `<div class="node main-line-ply"><span class="node-highlight-content">${
    piece ? `<span class="icon-font-chess" data-figurine="${piece}"></span>` : ''}${san} </span></div>`;
  const dom = new JSDOM(node('e4') + node('e5') + node('f3', 'N') + node('c6', 'N') + node('c4', 'B'),
    { url: 'https://www.chess.com/game/live/12345678', runScripts: 'outside-only' });
  const w = dom.window;
  t.after(() => w.close());
  w.console = { log() {}, info() {}, warn() {} };
  w.setTimeout = () => 0;
  let listener, reply;
  w.chrome = { runtime: { onMessage: { addListener(fn) { listener = fn; } }, getURL: (p) => p, sendMessage: async () => {} } };
  w.eval(script);
  listener({ type: 'getDomMoves' }, {}, (value) => { reply = value; });
  assert.equal(reply.moveListText, 'e4 e5 Nf3 Nc6 Bc4');
});
