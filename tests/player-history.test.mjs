import test from 'node:test';
import assert from 'node:assert/strict';
import {historyGame,inferredPlayer,inferredPlayerProfile,rankPlayers,rememberAnalyzedGame,archivePlayers,PLAYER_HISTORY_KEY} from '../lib/player-history.js';
import {app,settle} from './helpers/app.mjs';

function game(id,white='Owner',black='Opponent',site='chesscom') {
  return {pgn:`[Site "${site==='chesscom'?'Chess.com':'https://lichess.org/'+String(id).padStart(8,'0')}"]\n[White "${white}"]\n[Black "${black}"]\n\n1. e4 e5`,meta:{gameId:String(id),url:site==='chesscom'?`https://www.chess.com/game/live/${id}`:`https://lichess.org/${String(id).padStart(8,'0')}`}};
}
function storage(store={}) {
  return {store,async get(keys){return Object.fromEntries(keys.map(key=>[key,store[key]]));},async set(values){Object.assign(store,structuredClone(values));}};
}

test('one game and fifty matches against the same friend cannot establish ownership',()=>{
  assert.equal(inferredPlayer({library:[game(1)]},'chesscom'),'');
  const library=Array.from({length:50},(_,i)=>i%2?game(i,'Friend','Owner'):game(i,'Owner','Friend'));
  assert.equal(inferredPlayer({library},'chesscom'),'');
});

test('older library evidence distinguishes the owner after fifty recent matches with a friend',()=>{
  const earlier=[game(101,'Owner','Alice'),game(102,'Bob','Owner'),game(103,'OWNER','Carol')];
  const recent=Array.from({length:50},(_,i)=>game(i,'Friend','owner'));
  const store={library:[...recent,...earlier],[PLAYER_HISTORY_KEY]:{chesscom:recent.map(historyGame)}};
  assert.equal(inferredPlayer(store,'chesscom').toLowerCase(),'owner');
  assert.equal(rankPlayers(store,'chesscom')[0].games,53,'Library/history overlap must count once');
});

test('frequency needs a clear lead, several opponents, and separate histories for each site',()=>{
  const library=[game(1,'Owner','Alice'),game(2,'Owner','Bob'),game(3,'Owner','Carol'),game(4,'Alice','Bob'),
    ...[1,2,3,4].map((id,i)=>game(id,'DifferentOwner','LiOpponent'+i,'lichess'))];
  assert.equal(inferredPlayer({library},'chesscom'),'','A one-game lead is ambiguous');
  library.push(game(5,'Owner','Dave'));
  assert.equal(inferredPlayer({library},'chesscom'),'Owner');
  assert.equal(inferredPlayer({library},'lichess'),'DifferentOwner');
});

test('library ownership labels are ignored, and arbitrary PGN origins do not identify an account',()=>{
  const library=[1,2,3].map(id=>({...game(id,'Owner','Opponent'+id),myName:'Opponent'+id,playerKnown:true,meSide:'b'}));
  assert.equal(inferredPlayer({library},'chesscom'),'Owner');
  assert.equal(historyGame({pgn:'[Site "https://example.test/chess.com"]\n[White "Owner"]\n[Black "Friend"]\n\n1. e4 e5'}),null);
  assert.equal(historyGame(game(1,'Anonymous','Friend')),null);
  assert.equal(historyGame({...game(2),meta:{...game(2).meta,imported:true}}),null,'imported archives are not identity evidence');
});

test('pasted PGN and active-tab imports of the same game share one identity',()=>{
  const active=game(12345678);
  const pasted={pgn:active.pgn.replace('[Site "Chess.com"]','[Site "Chess.com"]\n[Link "https://www.chess.com/game/live/12345678"]')};
  assert.equal(historyGame(active).id,historyGame(pasted).id);
  assert.equal(rankPlayers({library:[active,pasted]},'chesscom')[0].games,1);
});

test('recent history holds fifty unique games per site and serializes concurrent analysis tabs',async()=>{
  const s=storage();
  await Promise.all(Array.from({length:55},(_,i)=>rememberAnalyzedGame(game(i,'Owner','Opponent'+i),s)));
  assert.equal(s.store[PLAYER_HISTORY_KEY].chesscom.length,50);
  assert.equal(s.store[PLAYER_HISTORY_KEY].chesscom[0].id,'54');
  await rememberAnalyzedGame(game(54,'Owner','Opponent54'),s);
  assert.equal(s.store[PLAYER_HISTORY_KEY].chesscom.length,50);
  await rememberAnalyzedGame(game(1,'LichessOwner','Friend','lichess'),s);
  assert.equal(s.store[PLAYER_HISTORY_KEY].chesscom.length,50);
  assert.equal(s.store[PLAYER_HISTORY_KEY].lichess.length,1);
});

test('legacy usernames remain lookup candidates but never establish ownership',async()=>{
  const s=storage({username:'WrongFirstPlayer'});
  assert.deepEqual(await archivePlayers(s),['wrongfirstplayer']);
  assert.equal(await rememberAnalyzedGame(game(1),s),'');
  assert.equal(s.store.username,'WrongFirstPlayer');
});

test('unavailable history storage cannot block reviewing a game',async()=>{
  assert.equal(await rememberAnalyzedGame(game(1),{async get(){throw Error('Storage unavailable');}}),'');
  const s=storage({library:[1,2,3].map(id=>game(id,'Owner','Opponent'+id))});
  s.set=async()=>{throw Error('Storage full');};
  assert.equal(await rememberAnalyzedGame(game(4,'Owner','Opponent4'),s),'Owner');
});

// --- Fork integration: an inferred account is only a fallback -------------------------------
// The fork keeps the popup username controls, so inference must never override a stored handle, an
// explicit page identity, or an explore board. These tests pin that contract against inferUsername,
// which is the exact function main() runs before buildUI().

test('inference is used only when no handle or page identity is available',t=>{
  const a=app(t);
  a.store.library=[1,2,3].map(id=>game(id,'Owner','Opponent'+id));
  const current=game(4,'Owner','Opponent4');
  assert.equal(a.call('inferUsername',a.store,current),'Owner');
  assert.equal(a.call('inferUsername',a.store,{...current,meta:{...current.meta,myName:'Opponent4'}}),'','An explicit page player wins');
  assert.equal(a.call('inferUsername',a.store,{...current,meta:{...current.meta,playerKnown:false}}),'','A confirmed identity wins');
  assert.equal(a.call('inferUsername',a.store,{...current,meta:{...current.meta,explore:true}}),'','Explore boards have no player');
  assert.equal(a.call('inferUsername',{library:[game(1,'Owner','Friend')]},current),'','Too little evidence stays anonymous');
  assert.equal(a.call('inferUsername',a.store,{pgn:'1. e4 e5',meta:{}}),'','A game with no platform origin cannot establish an account');
});

test('reviewing a game records local history for later inference',async t=>{
  const a=app(t);a.replace('startAnalysis',()=>{});a.call('buildUI');
  await a.call('applyGame',{...game(4,'Owner','Opponent4'),analysis:null});
  await settle();
  const recorded=a.store[PLAYER_HISTORY_KEY];
  assert.ok(recorded&&Array.isArray(recorded.chesscom),'the reviewed game must be remembered');
  assert.equal(recorded.chesscom.length,1);
  assert.equal(recorded.chesscom[0].id,'4');
  assert.equal(recorded.chesscom[0].white,'Owner');
  assert.equal(recorded.chesscom[0].black,'Opponent4');
});

test('a stored popup handle still seats the game, not the inferred fallback',async t=>{
  const a=app(t);a.replace('startAnalysis',()=>{});a.call('buildUI');
  a.state.username='Friend';
  a.store.library=[1,2,3].map(id=>game(id,'Owner','Opponent'+id));
  await a.call('applyGame',{...game(4,'Friend','Owner'),analysis:null});
  assert.equal(a.state.playerKnown,true);
  assert.equal(a.state.meSide,'w','the stored handle (Friend, White here) is authoritative');
  await settle();
});

// Identity and orientation are independent. The page's flip hint shows the board the way the site
// displayed it; it must never overrule a confirmed identity when deciding whose game this is (or the
// accuracy column, saved review and Progress page would all describe the wrong player).
test('a confirmed identity keeps the seat when the page orientation says otherwise',async t=>{
  const a=app(t);a.replace('startAnalysis',()=>{});a.call('buildUI');
  const base=game(4,'Owner','Opponent4');
  await a.call('applyGame',{...base,meta:{...base.meta,flip:true,myName:'Owner',playerKnown:true},analysis:null});
  assert.equal(a.state.meSide,'w','the resolver, not the flip hint, knows whose game this is');
  assert.equal(a.state.flipped,true,'the hint still decides which way up the board is shown');
  await settle();
});

test('an empty resolved identity keeps the orientation seat but marks the game as not yours',async t=>{
  const a=app(t);a.replace('startAnalysis',()=>{});a.call('buildUI');
  a.state.username='Owner';   // a stale handle must not re-seat a game the resolver placed nobody in
  const base=game(4,'Owner','Opponent4');
  await a.call('applyGame',{...base,meta:{...base.meta,flip:true,myName:'',playerKnown:false},analysis:null});
  assert.equal(a.state.playerKnown,false,'the resolver found nobody');
  assert.equal(a.state.meSide,'b','the board is still shown from the page orientation');
  await settle();
});

// A share link is a game, not a browser: the recipient must resolve their OWN identity, so the
// sender's signed-in account (and the evidence layer that produced it) is never exported.
test('a share link never carries the sender\'s viewing identity',async t=>{
  const a=app(t);a.replace('toast',()=>{});
  let copied='';
  Object.defineProperty(a.dom.window.navigator,'clipboard',{configurable:true,
    value:{writeText:async text=>{copied=text;}}});
  a.state.pgn='1. e4 e5 1-0';
  a.state.players={w:{name:'Owner'},b:{name:'Opponent4'}};
  a.state.meSide='w';a.state.playerKnown=true;a.state.flipped=false;
  a.state.meta={url:'https://www.chess.com/game/live/4',gameId:'4',perspective:{account:'Owner'},identitySource:'account'};
  a.call('shareGame');
  await settle();
  const meta=JSON.parse(Buffer.from(decodeURIComponent(copied.split('#gambit=')[1]),'base64').toString()).meta;
  assert.equal(meta.myName,'Owner','the sender\'s seat for THIS game is still exported');
  assert.equal(meta.flip,false);
  assert.equal('perspective' in meta,false,'the recipient must resolve their own signed-in account');
  assert.equal('identitySource' in meta,false);
});

test('the inferred player carries the country their own games reported, and nothing else', () => {
  // Several opponents and a clear lead establish the player (the same rule inferredPlayer uses).
  const withFlags = (id, side) => ({
    ...game(id, 'Owner', 'Foe' + id),
    meta: {...game(id).meta, [side]: {user: 'Owner', countryId: 'us'}},
  });
  const library = [withFlags(1, 'white'), withFlags(2, 'black'), game(3, 'Owner', 'Other'), game(4, 'Owner', 'Another')];
  const store = {library};
  const profile = inferredPlayerProfile(store, 'chesscom');
  assert.equal(profile?.name, 'Owner');
  assert.equal(profile?.country, 'US', 'the country comes from a game where the named player matches (stored uppercased)');

  // No country anywhere: the player is still inferred, the flag is simply absent.
  const plain = [game(1, 'Owner', 'Alpha'), game(2, 'Owner', 'Bravo'), game(3, 'Owner', 'Charlie'), game(4, 'Owner', 'Delta')];
  assert.equal(inferredPlayerProfile({library: plain}, 'chesscom')?.country, null);

  // An unvalidated token is never attached: a seat whose page token has no flag art stays anonymous.
  const bogus = {...game(9, 'Owner', 'Zed'), meta: {...game(9).meta, white: {user: 'Owner', countryId: 'not-a-country'}}};
  assert.equal(historyGame(bogus).whiteCountry, undefined, 'historyGame drops a token with no flag art');

  // The token must belong to the named player on that side — a scraped country never crosses seats.
  const crossed = {...game(10, 'Owner', 'Foe'), meta: {...game(10).meta, white: {user: 'SomebodyElse', countryId: 'us'}}};
  assert.equal(historyGame(crossed).whiteCountry, undefined, 'a country is only kept for the matching seat');

  // Nothing inferred: no profile at all.
  assert.equal(inferredPlayerProfile({library: [game(1)]}, 'chesscom'), null);
});
