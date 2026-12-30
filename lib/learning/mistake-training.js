import {Chess} from '../chess.js';

export const MISTAKE_TRAINING_KEY = 'mistake-training:v1';
export const MISTAKE_TRAINING_LIMIT = 2000;
const DAY = 24*60*60*1000;
const HOUR = 60*60*1000;
const SEVERITY = Object.freeze({blunder:3,mistake:2,miss:1});
const INTERVALS = Object.freeze([1,3,7,14,30,60]);
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/i;
const safeTime = (value,fallback=Date.now()) => Number.isFinite(value)&&value>=0?value:fallback;

function legalPrincipalVariation(fen,raw) {
  if(typeof fen!=='string'||typeof raw!=='string'||!raw.trim())return [];
  let board;
  try {board=new Chess(fen);} catch {return [];}
  const result=[];
  for(const token of raw.trim().split(/\\s+/).slice(0,16)){
    if(!UCI.test(token))break;
    const move={from:token.slice(0,2),to:token.slice(2,4),promotion:token[4]?.toLowerCase()};
    let played;
    try {played=board.move(move);} catch {played=null;}
    if(!played)break;
    result.push(played.from+played.to+(played.promotion||''));
  }
  return result;
}

function motifNames(value) {
  const list=Array.isArray(value)?value:value&&typeof value==='object'?Object.values(value):[];
  const allowed=new Set(['fork','pin','skewer','discovered-attack','hanging-piece','double-attack','sacrifice']);
  return [...new Set(list.map(item=>typeof item==='string'?item:item?.type||item?.id||item?.name)
    .filter(name=>allowed.has(name)))];
}

// Called only after a complete, successful game review. It stores the position before
// the player's error and a legal Stockfish principal variation, never the played blunder.
export function collectReviewMistakes({gameId,pgn='',player,positions=[],classifications=[],bests=[],motifs=[],opening='',date='',url='',now=Date.now()}={}) {
  if(!['w','b'].includes(player)||!Array.isArray(positions)||!Array.isArray(classifications)||!Array.isArray(bests))return [];
  const game=String(gameId||pgn||'').trim();
  if(!game)return [];
  const entries=[];
  for(let ply=1;ply<positions.length;ply++){
    const category=classifications[ply],position=positions[ply],root=bests[ply-1];
    if(position?.color!==player||!SEVERITY[category]||typeof positions[ply-1]?.fen!=='string'||!root)continue;
    const preferred=(Array.isArray(root.lines)?root.lines:[]).find(line=>(line?.multipv??1)===1)||root.lines?.[0];
    const pv=typeof preferred?.pv==='string'&&preferred.pv.trim()?preferred.pv:String(root.bestmove||'');
    const solution=legalPrincipalVariation(positions[ply-1].fen,pv);
    if(!solution.length)continue;
    const board=new Chess(positions[ply-1].fen);
    const first=solution[0];
    let bestSan='';
    try {bestSan=board.move({from:first.slice(0,2),to:first.slice(2,4),promotion:first[4]||undefined})?.san||'';} catch {}
    if(!bestSan)continue;
    const id=game+'#'+ply;
    entries.push({
      id,gameId:game,ply,category,severity:SEVERITY[category],
      fen:positions[ply-1].fen,solution,playedSan:String(position.san||''),
      bestSan,playedMove:String(position.from||'')+String(position.to||'')+(position.promotion||''),
      themes:motifNames(motifs?.[ply]),opening:String(opening||'').slice(0,120),
      date:String(date||'').slice(0,32),url:String(url||'').slice(0,500),
      player,createdAt:safeTime(now),lastSeenAt:safeTime(now)
    });
  }
  return entries;
}

export function normalizeMistakeTraining(value) {
  const now=Date.now();
  if(!value||value.schema!==1||!Array.isArray(value.items))return {schema:1,items:[],updatedAt:now};
  const items=[];
  const seen=new Set();
  for(const raw of value.items.slice(-MISTAKE_TRAINING_LIMIT)){
    if(!raw||typeof raw.id!=='string'||seen.has(raw.id)||typeof raw.fen!=='string'||!Array.isArray(raw.solution)||!raw.solution.length)continue;
    if(!raw.solution.every(move=>typeof move==='string'&&UCI.test(move)))continue;
    if(!['blunder','mistake','miss'].includes(raw.category))continue;
    seen.add(raw.id);
    items.push({
      ...raw,solution:raw.solution.slice(0,16),themes:motifNames(raw.themes),
      severity:SEVERITY[raw.category],createdAt:safeTime(raw.createdAt,now),lastSeenAt:safeTime(raw.lastSeenAt,now),
      dueAt:safeTime(raw.dueAt,safeTime(raw.createdAt,now)),reviewCount:Math.max(0,Number.isSafeInteger(raw.reviewCount)?raw.reviewCount:0),
      attempts:Math.max(0,Number.isSafeInteger(raw.attempts)?raw.attempts:0),
      correctReviews:Math.max(0,Number.isSafeInteger(raw.correctReviews)?raw.correctReviews:0),
      failedReviews:Math.max(0,Number.isSafeInteger(raw.failedReviews)?raw.failedReviews:0),
      assistedReviews:Math.max(0,Number.isSafeInteger(raw.assistedReviews)?raw.assistedReviews:0),
      mistakeCount:Math.max(0,Number.isSafeInteger(raw.mistakeCount)?raw.mistakeCount:0),
      streak:Math.max(0,Number.isSafeInteger(raw.streak)?raw.streak:0),
      intervalDays:Math.max(0,Number.isFinite(raw.intervalDays)?raw.intervalDays:0),
      status:raw.status==='mastered'?'mastered':'learning'
    });
  }
  return {schema:1,items,updatedAt:safeTime(value.updatedAt,now)};
}

export function mergeReviewMistakes(value,entries,now=Date.now()) {
  const data=normalizeMistakeTraining(value),byId=new Map(data.items.map(item=>[item.id,item]));
  for(const entry of Array.isArray(entries)?entries:[]){
    if(!entry||typeof entry.id!=='string'||!entry.id)continue;
    if(typeof entry.fen!=='string'||!Array.isArray(entry.solution)||!entry.solution.length)continue;
    const existing=byId.get(entry.id);
    if(existing){
      // Re-analysis may refine a move's class or PV. Refresh the chess position,
      // but never reset its spaced-repetition history or next due date.
      existing.category=entry.category;existing.severity=SEVERITY[entry.category]||1;
      existing.fen=entry.fen;existing.solution=entry.solution.slice(0,16);
      existing.playedSan=entry.playedSan;existing.bestSan=entry.bestSan;existing.playedMove=entry.playedMove;
      existing.themes=motifNames(entry.themes);existing.opening=entry.opening;existing.date=entry.date;existing.url=entry.url;
      existing.lastSeenAt=Math.max(existing.lastSeenAt||0,safeTime(entry.lastSeenAt,now));
      continue;
    }
    const item={
      ...entry,solution:entry.solution.slice(0,16),themes:motifNames(entry.themes),
      severity:SEVERITY[entry.category]||1,createdAt:safeTime(entry.createdAt,now),lastSeenAt:safeTime(entry.lastSeenAt,now),
      dueAt:now,reviewCount:0,attempts:0,correctReviews:0,failedReviews:0,assistedReviews:0,
      mistakeCount:0,streak:0,intervalDays:0,status:'learning'
    };
    data.items.push(item);byId.set(item.id,item);
  }
  // Retain the most useful training positions if the local queue ever reaches its cap.
  data.items.sort((a,b)=>b.severity-a.severity||a.dueAt-b.dueAt||a.createdAt-b.createdAt);
  data.items=data.items.slice(0,MISTAKE_TRAINING_LIMIT);
  data.updatedAt=now;
  return data;
}

export function dueMistakes(value,{now=Date.now(),limit=100}={}) {
  const data=normalizeMistakeTraining(value);
  return data.items.filter(item=>item.dueAt<=now)
    .sort((a,b)=>b.severity-a.severity||a.streak-b.streak||a.dueAt-b.dueAt||a.createdAt-b.createdAt)
    .slice(0,Math.max(0,limit));
}

export function mistakeTrainingStats(value,now=Date.now()) {
  const items=normalizeMistakeTraining(value).items;
  const due=items.filter(item=>item.dueAt<=now);
  const themes={};
  for(const item of items)for(const theme of item.themes||[])themes[theme]=(themes[theme]||0)+1;
  return {
    total:items.length,due:due.length,overdue:due.filter(item=>now-item.dueAt>=DAY).length,
    mastered:items.filter(item=>item.status==='mastered').length,
    reviewed:items.reduce((sum,item)=>sum+item.reviewCount,0),
    wrongMoves:items.reduce((sum,item)=>sum+item.mistakeCount,0),themes
  };
}

// Clean recall earns longer intervals (1, 3, 7, 14, 30, 60 days).
// A failed attempt returns in six hours; a hint/solution returns tomorrow.
export function recordMistakeReview(value,id,{completed=false,skipped=false,assisted=false,mistakes=0,now=Date.now()}={}) {
  const data=normalizeMistakeTraining(value),item=data.items.find(candidate=>candidate.id===id);
  if(!item)return data;
  const errors=Math.max(0,Number.isSafeInteger(mistakes)?mistakes:0),perfect=completed&&!skipped&&!assisted&&errors===0;
  item.reviewCount++;item.attempts++;item.mistakeCount+=errors;
  item.lastReviewedAt=now;item.lastOutcome=perfect?'recalled':assisted?'assisted':skipped?'skipped':'needed-retry';
  if(perfect){
    item.correctReviews++;item.streak++;
    item.intervalDays=INTERVALS[Math.min(item.streak-1,INTERVALS.length-1)];
    item.status=item.streak>=4?'mastered':'learning';
  }else{
    item.failedReviews++;if(assisted)item.assistedReviews++;
    item.streak=0;item.intervalDays=assisted?1:0.25;item.status='learning';
  }
  item.dueAt=now+item.intervalDays*DAY;
  data.updatedAt=now;
  return data;
}

export class MistakeTrainingStore {
  constructor(storage,locks=globalThis.navigator?.locks) {
    this.storage=storage;this.locks=locks;this.value=normalizeMistakeTraining(null);this.error=null;this.queue=Promise.resolve();
  }
  async load() {
    try {const saved=(await this.storage.get(MISTAKE_TRAINING_KEY))[MISTAKE_TRAINING_KEY];this.value=normalizeMistakeTraining(saved);this.error=null;}
    catch(error){this.error=error;}
    return this.value;
  }
  async update(change) {
    const commit=async()=>{
      const latest=normalizeMistakeTraining((await this.storage.get(MISTAKE_TRAINING_KEY))[MISTAKE_TRAINING_KEY]);
      const next=change(latest)||latest;
      await this.storage.set({[MISTAKE_TRAINING_KEY]:next});this.value=normalizeMistakeTraining(next);this.error=null;
      return this.value;
    };
    const job=()=>this.locks?.request?this.locks.request('chess-review-mistake-training',commit):commit();
    const pending=this.queue.then(job,job);
    this.queue=pending.catch(error=>{this.error=error;});
    return pending;
  }
}
