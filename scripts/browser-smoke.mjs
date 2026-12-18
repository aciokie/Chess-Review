import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { cmd } from 'web-ext';

// Uses fresh test-only copies of the packaged extensions and isolated headless profiles.
// The loopback reporting permission and smoke files are never added to store ZIPs.
const root=process.cwd(), artifacts=path.join(root,'web-ext-artifacts');
let recordPath;
try { ({recordPath}=JSON.parse(await fs.readFile(path.join(artifacts,'latest-release.json')))); }
catch(error) { if(error.code!=='ENOENT')throw error; }
const releases=JSON.parse(await fs.readFile(recordPath || path.join(artifacts,'release-sizes.json')));
const packages=recordPath ? releases.packages : releases;
const reportDir=recordPath ? path.dirname(recordPath) : artifacts;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const reports=new Map();
// Per-platform browser locations. A machine missing one browser (e.g. no Firefox here) skips that
// half with a loud warning instead of crashing the whole run with ENOENT — but at least one
// browser must actually run, or the smoke fails.
const BROWSER_CANDIDATES={
  chrome:{win32:['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
    darwin:['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    linux:['/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium','/usr/bin/chromium-browser']},
  firefox:{win32:['C:\\Program Files\\Mozilla Firefox\\firefox.exe','C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe'],
    darwin:['/Applications/Firefox.app/Contents/MacOS/firefox'],
    linux:['/usr/bin/firefox']},
};
const fileExists=async p=>fs.access(p).then(()=>true,()=>false);
async function resolveBrowser(browser){
  const candidates=BROWSER_CANDIDATES[browser]?.[process.platform]||[];
  if(browser==='chrome'&&process.env.CHROME_PATH)return process.env.CHROME_PATH;
  if(browser==='firefox'&&process.env.FIREFOX_PATH)return process.env.FIREFOX_PATH;
  for(const candidate of candidates)if(await fileExists(candidate))return candidate;
  return candidates[0];
}
const skippedBrowsers=[];
let browsersRan=0;
const server=http.createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;
  res.setHeader('Access-Control-Allow-Origin','*');res.end('ok');
  if(body){const data=JSON.parse(body);console.log(JSON.stringify(data));if(data.done)reports.set(data.browser,data);}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const endpoint=`http://127.0.0.1:${server.address().port}`;
let chromeProcess, ws, firefoxRunner;
// Every staging copy and profile is removed in the finally block: they used to leak ~100 MB per
// package per run (29 leaked chrome copies once reached 494 MB in web-ext-artifacts).
const stagingDirs=[];
try {
  for(const release of packages){
    const browserBin=await resolveBrowser(release.browser);
    if(!browserBin||!await fileExists(browserBin)){
      console.warn(`[browser-smoke] SKIP ${release.browser}: no browser binary at ${browserBin||'(unknown browser)'}. Set ${release.browser==='chrome'?'CHROME_PATH':'FIREFOX_PATH'} to run this half.`);
      skippedBrowsers.push({browser:release.browser,skipped:true,reason:'browser binary not found',path:browserBin||null});
      continue;
    }
    const sourceDir=await fs.mkdtemp(path.join(artifacts,`smoke-${release.browser}-`));
    stagingDirs.push(sourceDir);
    await fs.cp(release.sourceDir,sourceDir,{recursive:true});
    const manifest=JSON.parse(await fs.readFile(path.join(sourceDir,'manifest.json')));
    manifest.host_permissions.push('http://127.0.0.1/*');
    await fs.writeFile(path.join(sourceDir,'manifest.json'),JSON.stringify(manifest));
    await fs.appendFile(path.join(sourceDir,'background.js'), '\nbrowserAPI.runtime.onInstalled.addListener(() => browserAPI.tabs.create({url:browserAPI.runtime.getURL("smoke.html")}));\n');
    await fs.writeFile(path.join(sourceDir,'smoke.html'),'<!doctype html><script type="module" src="smoke-client.js"></script>');
    await fs.writeFile(path.join(sourceDir,'smoke-client.js'), `
import {browserAPI} from './browser-compat.js';
import {Engine} from './engine/uci.js';
import {createLibraryStore} from './lib/library-store.js';
const report=data=>fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify({browser:${JSON.stringify(release.browser)},...data})});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
try {
  const results=[];
  await browserAPI.storage.local.set({library:[{id:'legacy-smoke',pgn:'1. e4 *',savedAt:1,myName:'Owner',ownerStatus:'owned'}]});
  const repository=createLibraryStore({storage:browserAPI.storage.local});
  await repository.ready();
  const legacy=await repository.get('legacy-smoke');
  const summaryRows=await repository.listAll();
  if(!legacy||legacy.pgn!=='1. e4 *'||legacy.ownerStatus!=='unknown')throw Error('Legacy migration lost data or trusted ownership without evidence');
  if(summaryRows.some(row=>Object.hasOwn(row,'pgn')))throw Error('Library list materialized PGNs into summary rows');
  const record={id:'store-smoke',savedAt:2,ownerStatus:'owned',myName:'Owner',opName:'Other'};
  await repository.save(record,'1. e4 e5 *',{limit:2});
  const roundTrip=await repository.get('store-smoke');
  if(!roundTrip||roundTrip.pgn!=='1. e4 e5 *')throw Error('IndexedDB library round trip failed');
  const firstPage=await repository.queryPage({limit:1});
  if(firstPage.records.length!==1||firstPage.total!==2||Object.hasOwn(firstPage.records[0],'pgn'))throw Error('IndexedDB page query did not stay lazy');
  const rejected=await repository.save({id:'other-smoke',savedAt:3,ownerStatus:'other'},'1. d4 *',{limit:2});
  if(rejected.record||await repository.get('other-smoke'))throw Error('A known non-owner game displaced a protected record');
  const overflow=await repository.save({id:'owner-extra',savedAt:4,ownerStatus:'owned'},'1. c4 *',{limit:1});
  if(!overflow.record||await repository.count()<3)throw Error('Protected owner records did not survive the soft cap');
  await repository.remove(['legacy-smoke','store-smoke','owner-extra']);
  await report({step:'library-store',migrated:legacy.ownerStatus,roundTrip:roundTrip.id,ownerFirst:true});

  for(const [key,file] of [['nnue','engine/stockfish-nnue.js'],['sf19lite','engine/stockfish-19-lite-single.js']]) {
    const engine=new Engine(file);
    try {
      await engine.setOptions({Hash:16,MultiPV:2});
      const search=await engine.analyse('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',8,2);
      if(!/^[a-h][1-8][a-h][1-8]/.test(search.bestmove)||!Number.isFinite(search.score.cp))throw Error('Invalid engine result');
      results.push({key,bestmove:search.bestmove,score:search.score});
      await report({step:'real-engine',result:results.at(-1)});
    } finally {engine.terminate();}
    const id='smoke-'+key;
    await browserAPI.storage.local.set({settings:{...(key==='sf19lite'?{enginePath:'sf19'}:{}),engineDepth:8,engineWorkers:1,depthBumped:true,sound:false,coachPlain:true},['job:'+id]:{pgn:'1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *',meta:{gameId:id},source:'pgn'}});
    const frame=document.createElement('iframe');frame.style='width:1680px;height:1000px';frame.src='analysis.html#'+id;document.body.append(frame);
    let saved;
    // Exact SF19 scoring is depth 22, not the UI's picker depth; allow the real browser smoke to finish it.
    for(let i=0;i<3000;i++){await wait(100);saved=(await browserAPI.storage.local.get('analysis:'+id))['analysis:'+id];if(saved)break;}
    if(!saved||saved.engineBuild!==key||saved.evals.length!==7||!saved.evals.every(Boolean))throw Error('Review did not complete with '+key+': '+frame.contentDocument?.body?.innerText?.slice(-1200));
    const savedRecord=await repository.get(id);
    if(!savedRecord||savedRecord.pgn!=='1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *')throw Error('Completed review was not saved in IndexedDB');
    const board=frame.contentDocument.querySelector('.board');if(!board)throw Error('Board missing');
    await report({step:'completed-review',key,positions:saved.evals.length,engineBuild:saved.engineBuild});
    frame.remove();
  }
  const db=await new Promise((resolve,reject)=>{const request=indexedDB.open('ChessReviewLibrary',2);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
  const bulkCount=5000, seedTx=db.transaction('games','readwrite'), games=seedTx.objectStore('games');
  for(let i=0;i<bulkCount;i++)games.put({id:'bulk-smoke-'+i,savedAt:Date.now()-i,ownerStatus:'unknown',ownerSource:'smoke',fav:false,favRank:0,
    myAccSort:-1,opRatingSort:-1,previewKey:'',type:'Blitz',result:'win',solved:false,hasBrilliant:false});
  await new Promise((resolve,reject)=>{seedTx.oncomplete=resolve;seedTx.onerror=seedTx.onabort=()=>reject(seedTx.error);});
  await browserAPI.storage.local.set({['job:lazy-library-smoke']:{pgn:'1. e4 e5 *',meta:{explore:true},source:'pgn'}});
  const lazyStarted=performance.now();
  const lazyFrame=document.createElement('iframe');lazyFrame.style='width:1680px;height:1000px';lazyFrame.src='analysis.html#lazy-library-smoke';document.body.append(lazyFrame);
  for(let i=0;i<100;i++){
    await wait(100);
    const count=lazyFrame.contentDocument?.querySelector('#libCount')?.textContent;
    if(count===String(bulkCount+2))break;
  }
  const lazyCount=lazyFrame.contentDocument?.querySelector('#libCount')?.textContent;
  const lazyCards=lazyFrame.contentDocument?.querySelectorAll('.lib-card').length;
  const lazyMs=Math.round(performance.now()-lazyStarted);
  if(lazyCount!==String(bulkCount+2)||lazyCards!==100)throw Error('Large-library startup failed: count='+lazyCount+', mounted cards='+lazyCards);
  await report({step:'lazy-library-startup',records:Number(lazyCount),mountedCards:lazyCards,elapsedMs:lazyMs});
  lazyFrame.remove();
  await browserAPI.storage.local.remove('job:lazy-library-smoke');
  const cleanupTx=db.transaction(['games','pgns'],'readwrite'), cleanupGames=cleanupTx.objectStore('games'), cleanupPgns=cleanupTx.objectStore('pgns');
  const cleanupCursor=cleanupGames.openCursor();
  cleanupCursor.onsuccess=()=>{const cursor=cleanupCursor.result;if(!cursor)return;if(String(cursor.value.id).startsWith('bulk-smoke-')){cleanupPgns.delete(cursor.value.id);cursor.delete();}cursor.continue();};
  await new Promise((resolve,reject)=>{cleanupTx.oncomplete=resolve;cleanupTx.onerror=cleanupTx.onabort=()=>reject(cleanupTx.error);});
  db.close();
  const progressFrame=document.createElement('iframe');
  progressFrame.src=browserAPI.runtime.getURL('progress.html');
  document.body.append(progressFrame);
  for(let i=0;i<100;i++){
    await wait(100);
    const view=progressFrame.contentDocument?.querySelector('#view');
    if(view&&!view.querySelector('.skeleton')&&view.childElementCount)break;
  }
  const progressView=progressFrame.contentDocument?.querySelector('#view');
  if(!progressView||progressView.querySelector('.skeleton')||!progressView.childElementCount)throw Error('Progress page did not render the IndexedDB library');
  await report({step:'progress-page',rendered:true});
  await report({done:true,ok:true,results});
} catch(e){await report({done:true,ok:false,error:e.stack});}
`);
    if(release.browser==='chrome'){
      const profile=await fs.mkdtemp(path.join(artifacts,'smoke-chrome-profile-'));
      stagingDirs.push(profile);
      chromeProcess=spawn(browserBin,[
        '--headless=new','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',
        '--enable-unsafe-extension-debugging',`--user-data-dir=${profile}`,'about:blank'],{windowsHide:true,stdio:'ignore'});
      let portInfo;
      for(let i=0;i<100;i++){try{portInfo=await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8');break;}catch{await sleep(100);}}
      if(!portInfo)throw Error('Chrome did not expose debugging port');
      const [port,route]=portInfo.trim().split(/\r?\n/);
      ws=new WebSocket(`ws://127.0.0.1:${port}${route}`);
      await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;setTimeout(()=>j(Error('CDP connection timed out')),10000).unref();});
      let seq=0;const pending=new Map();
      ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const [r,j]=pending.get(m.id);pending.delete(m.id);m.error?j(Error(JSON.stringify(m.error))):r(m.result);}};
      const call=(method,params={})=>new Promise((r,j)=>{const id=++seq;pending.set(id,[r,j]);setTimeout(()=>j(Error(method+' timed out')),15000).unref();ws.send(JSON.stringify({id,method,params}));});
      const loaded=await call('Extensions.loadUnpacked',{path:sourceDir});
      console.log('Chrome extension loaded:',loaded.id);
    } else {
      firefoxRunner=await cmd.run({sourceDir,artifactsDir:artifacts,firefox:browserBin,target:['firefox-desktop'],args:['-headless'],noReload:true,noInput:true,startUrl:['about:blank']});
    }
    browsersRan++;
    for(let i=0;i<600&&!reports.has(release.browser);i++)await sleep(100);
    if(!reports.get(release.browser)?.ok)throw Error(JSON.stringify(reports.get(release.browser)||{error:'Browser smoke timed out',browser:release.browser}));
    if(release.browser==='chrome'){ws.close();chromeProcess.kill();chromeProcess=null;}else{await firefoxRunner.exit();firefoxRunner=null;}
  }
  if(!browsersRan)throw Error('Browser smoke ran nothing: no browser binary found. Set CHROME_PATH/FIREFOX_PATH or install Chrome/Firefox.');
  await fs.writeFile(path.join(reportDir,'browser-smoke-results.json'),JSON.stringify([...reports.values(),...skippedBrowsers],null,2));
} finally {
  ws?.close();chromeProcess?.kill();if(firefoxRunner)await firefoxRunner.exit();server.close();
  // Give a killed browser a moment to release its profile lock, then remove every staging copy.
  await sleep(500);
  for(const dir of stagingDirs)await fs.rm(dir,{recursive:true,force:true}).catch(()=>{});
}
