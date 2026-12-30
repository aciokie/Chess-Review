import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';
import {LearningWorkspace} from '../lib/learning/workspace.js';
import {MISTAKE_TRAINING_KEY} from '../lib/learning/mistake-training.js';

const puzzles=JSON.parse(fs.readFileSync(new URL('../data/learning/puzzles.json',import.meta.url))).puzzles;
const fen='rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const storageSeed={schema:1,items:[{id:'game#1',gameId:'game',ply:1,category:'blunder',severity:3,fen,solution:['e2e4','e7e5'],themes:['fork'],createdAt:Date.now(),lastSeenAt:Date.now(),dueAt:0,reviewCount:0,attempts:0,correctReviews:0,failedReviews:0,assistedReviews:0,mistakeCount:0,streak:0,intervalDays:0,status:'learning'}]};
test('mistake training appears in Learn and starts a non-rated saved review position',async t=>{
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({schema:1,puzzles:[puzzles[0]]})}));
  const dom=new JSDOM('<div id="root"><div class="app"></div></div>',{url:'https://extension.test',pretendToBeVisual:true});
  const data={[MISTAKE_TRAINING_KEY]:storageSeed};
  const storage={async get(key){return {[key]:structuredClone(data[key])};},async set(values){Object.assign(data,structuredClone(values));}};
  const workspace=new LearningWorkspace({document:dom.window.document,storage,settings:()=>({moveAnim:false,uiAnim:false}),makePiece:()=>dom.window.document.createElement('span')});
  t.mock.method(workspace,'arrangePuzzlePieces',async()=>{});
  t.after(async()=>{await workspace.close();dom.window.close();});
  await workspace.open();
  await workspace.navigate('mistakes');
  assert.ok(workspace.root.querySelector('[data-focus="start-mistake-training"]'));
  await workspace.startMistakeTraining();
  assert.equal(workspace.activity.mistakeTraining,true);
  assert.equal(workspace.activity.rated,false);
  assert.equal(workspace.activity.mistakeId,'game#1');
  assert.ok(workspace.root.querySelector('.puzzle-session'));
});
