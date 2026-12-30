import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MISTAKE_TRAINING_KEY,collectReviewMistakes,normalizeMistakeTraining,mergeReviewMistakes,
  dueMistakes,mistakeTrainingStats,recordMistakeReview,MistakeTrainingStore
} from '../lib/learning/mistake-training.js';
import {Chess} from '../lib/chess.js';

const now=Date.UTC(2026,0,1);
const DAY=24*60*60*1000;
const game=[
  {fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'},
  {fen:'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',color:'w',san:'e4',from:'e2',to:'e4'}
];

test('collects only reviewed-side errors and stores a legal best-move line',()=>{
  const positions=[
    {fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'},
    {fen:'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',color:'w',san:'e4',from:'e2',to:'e4'},
    {fen:'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',color:'b',san:'e5',from:'e7',to:'e5'}
  ];
  const entries=collectReviewMistakes({gameId:'game-1',player:'w',positions,classifications:[null,'blunder','mistake'],
    bests:[{bestmove:'d2d4',lines:[{multipv:1,pv:'d2d4 d7d5'}]},{bestmove:'g1f3',lines:[{multipv:1,pv:'g1f3 b8c6'}]}],now});
  assert.equal(entries.length,1);
  assert.equal(entries[0].category,'blunder');
  assert.equal(entries[0].solution[0],'d2d4');
  assert.equal(new Chess(positions[0].fen).moves({verbose:true}).some(move=>move.lan===entries[0].solution[0]),true);
});

test('invalid principal variations are ignored instead of creating unsolvable cards',()=>{
  const entries=collectReviewMistakes({gameId:'bad',player:'w',
    positions:[game[0],{...game[1],color:'w',san:'e4'}],classifications:[null,'mistake'],
    bests:[{bestmove:'a1a8',lines:[{multipv:1,pv:'a1a8'}]}],now});
  assert.deepEqual(entries,[]);
});

test('merge deduplicates a repeated review save and preserves scheduling metadata',()=>{
  const entry={id:'g#3',gameId:'g',ply:3,category:'mistake',fen:game[0].fen,solution:['e2e4'],themes:['fork'],createdAt:now};
  let data=mergeReviewMistakes(null,[entry],now);
  data=recordMistakeReview(data,'g#3',{completed:true,mistakes:0,now});
  const dueAt=data.items[0].dueAt,merged=mergeReviewMistakes(data,[entry],now+1000);
  assert.equal(merged.items.length,1);
  assert.equal(merged.items[0].dueAt,dueAt);
  assert.equal(merged.items[0].streak,1);
});

test('spaced repetition increases intervals after clean recall and resets after failure',()=>{
  let data=mergeReviewMistakes(null,[{id:'g#1',category:'blunder',fen:game[0].fen,solution:['e2e4'],createdAt:now}],now);
  const intervals=[];
  for(let i=0;i<4;i++){
    data=recordMistakeReview(data,'g#1',{completed:true,mistakes:0,now:now+i*DAY});
    intervals.push(data.items[0].intervalDays);
  }
  assert.deepEqual(intervals,[1,3,7,14]);
  assert.equal(data.items[0].status,'mastered');
  data=recordMistakeReview(data,'g#1',{completed:true,mistakes:1,now:now+10*DAY});
  assert.equal(data.items[0].streak,0);
  assert.equal(data.items[0].status,'learning');
  assert.equal(data.items[0].intervalDays,0.25);
});

test('due queue sorts severe and overdue errors first and reports useful totals',()=>{
  let data=mergeReviewMistakes(null,[
    {id:'a',category:'miss',fen:game[0].fen,solution:['e2e4'],createdAt:now},
    {id:'b',category:'blunder',fen:game[0].fen,solution:['d2d4'],createdAt:now},
    {id:'c',category:'mistake',fen:game[0].fen,solution:['g1f3'],createdAt:now}
  ],now);
  data.items.find(item=>item.id==='b').dueAt=now-2*60*60*1000;
  assert.deepEqual(dueMistakes(data,{now}).map(item=>item.id),['b','c','a']);
  const stats=mistakeTrainingStats(data,now);
  assert.equal(stats.due,3);assert.equal(stats.overdue,0);assert.equal(stats.total,3);
});

test('store persists data under a separate key without touching ordinary puzzle progress',async()=>{
  const data={},storage={
    async get(key){return {[key]:structuredClone(data[key])};},
    async set(values){Object.assign(data,structuredClone(values));}
  };
  const store=new MistakeTrainingStore(storage,null);
  await store.load();
  await store.update(value=>mergeReviewMistakes(value,[{id:'x',category:'miss',fen:game[0].fen,solution:['e2e4'],createdAt:now}],now));
  assert.equal(data[MISTAKE_TRAINING_KEY].items.length,1);
  assert.equal(data['learning:v1'],undefined);
});
