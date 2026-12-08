/* Persistent animation cache: real sharded map, real Chromium IndexedDB.

   The animation data used to be one 7.7 MB file cached as one IndexedDB record.
   It is now an index + N balanced shards, each cached under its own key, so a
   partially used cache is still useful and the first exercise only writes its own
   shard. This test proves the same guarantees on the real files:
     first load downloads what it needs, a reload and a browser restart download
     nothing, a stale record is re-fetched, and a blocked IndexedDB still plays. */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,extname,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';

const source=await readFile('assets/js/aop-workout.js','utf8');
const shardDir='assets/data/workout-lottie';
const shardFiles=(await readdir(shardDir)).filter(f=>/^shard-\d+\.js$/.test(f)).sort((a,b)=>parseInt(a.slice(6))-parseInt(b.slice(6)));
assert.ok(shardFiles.length>=2,'expected several animation shards');
const shardCount=parseInt((source.match(/LOTTIE_SHARD_COUNT = (\d+)/)||[])[1]||'0');
assert.equal(shardFiles.length,shardCount,'LOTTIE_SHARD_COUNT must match the shipped shards');
const actualHash=createHash('sha256')
  .update(`${shardCount}:`+(await Promise.all(shardFiles.map(async f=>f+':'+createHash('sha256').update(await readFile(join(shardDir,f))).digest('hex')))).join('|'))
  .digest('hex').slice(0,16);
assert.ok(source.includes(`const LOTTIE_DATA_VERSION = '${actualHash}'`),
  `animation shards changed: bump LOTTIE_DATA_VERSION to ${actualHash}`);

let puppeteer;
try{puppeteer=(await import('puppeteer')).default;}catch{try{puppeteer=createRequire('/tmp/package.json')('puppeteer');}catch{console.log('SKIP animation cache browser: puppeteer unavailable; content-version check passed');process.exit(0);}}
const root=resolve('.'),mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.woff2':'font/woff2','.png':'image/png','.webp':'image/webp'};
let mapRequests=0;
/* Which files were actually requested, in order: counting alone can not tell a
   cache miss from a second idempotent read of the same shard. */
const requested=[];
const server=createServer(async(req,res)=>{
 try{
  const url=new URL(req.url,'http://example.test');
  if(url.pathname.endsWith('/workout-lottie.js')||url.pathname.includes('/workout-lottie/')){mapRequests++;requested.push(url.pathname.split('/').pop());}
  const path=resolve(root,'.'+decodeURIComponent(url.pathname));
  if(!path.startsWith(root+sep)){res.writeHead(403).end();return;}
  const body=await readFile(path);
  res.writeHead(200,{'Content-Type':mime[extname(path)]||'application/octet-stream','Cache-Control':'no-store'}).end(body);
 }catch{res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
const profile=await mkdtemp(join(tmpdir(),'aop-animation-profile-'));
const launchOptions={headless:'shell',userDataDir:profile,executablePath:process.env.CHROME_PATH,args:['--no-sandbox','--disable-dev-shm-usage']};
const expectedFiles=1+shardCount;   /* index + shards */
let failed=false;
try{
 browser=await puppeteer.launch(launchOptions);
 let page;
 async function newPage(){page=await browser.newPage();/* ابزارهای تست از طریق addScriptTag تزریق می‌شوند؛ متا-CSP صفحه آن را بلاک می‌کند.
  bypass فقط برای همین تزریق تستی است — خودِ سیاست CSP با test_csp_hashes/audit_security دست‌نخورده. */
  await page.setBypassCSP(true);await page.setCacheEnabled(false);await page.setRequestInterception(true);page.on('request',req=>(req.url().includes('/chat/completions')||req.url().startsWith('https://trustseal.enamad.ir/'))?req.abort():req.continue());}
 await newPage();
 const base=`http://127.0.0.1:${server.address().port}`;
 const instrumented=source.replace('views: { FocusWizard','__cacheTest: {ensureLottie, ensureAnimations, lottieCache}, views: { FocusWizard');
 assert.notEqual(instrumented,source);
 /* New document. Animation data is only requested by the calls below: the page's
    own idle warm-up covers just the workout dataset, which is not counted here. */
 async function mount(){
  await page.goto(base+'/index.html?skip-entry=1',{waitUntil:'networkidle0'});
  await page.waitForFunction(()=>window.React&&window.ReactDOM);
  await page.addScriptTag({content:instrumented});
 }
 await mount();
 /* One exercise only needs the index plus the shard that holds it. */
 const firstId=await page.evaluate(async()=>{
  /* Read the index as text: a <script> here would make the index request appear
     outside the loader under test and double-count it. */
  const raw=await (await fetch('./assets/data/workout-lottie/index.js')).text();
  const index=JSON.parse(raw.replace(/^window\.AopWorkoutLottieIndex=/,'').replace(/;\s*$/,''));
  const id=String(index[0][0]);
  const before=window.__shardRequests||0;
  const map=await AopWorkout.__cacheTest.ensureAnimations([id]);
  if(!map||!map[id])throw Error('partial animation load failed');
  return {id,shard:index[0][1],count:Object.keys(map).length,before};
 });
 assert.ok(firstId.count<133,'one exercise must not pull every animation');
 assert.equal(mapRequests,2,'one exercise = index + exactly one shard');
 const first=await page.evaluate(async()=>{
  const map=await AopWorkout.__cacheTest.ensureLottie();
  if(!map)throw Error('map load failed');
  return {count:Object.keys(map).length,sample:JSON.stringify(map[Object.keys(map)[0]])};
 });
 assert(first.count>0);assert.equal(mapRequests,expectedFiles,'the full map still costs index + every shard');
 /* Reload destroys window globals; disabling HTTP cache forces proof of IndexedDB reuse. */
 await mount();
 assert.equal(await page.evaluate(()=>!!window.AopWorkoutLottie),false);
 const second=await page.evaluate(async()=>{
  const map=await AopWorkout.__cacheTest.ensureLottie();
  return {count:Object.keys(map).length,sample:JSON.stringify(map[Object.keys(map)[0]])};
 });
 assert.deepEqual(second,first);assert.equal(mapRequests,expectedFiles,'second document must not request the animation data');
 /* Close the browser process and reopen exactly the same profile. */
 await browser.close();browser=await puppeteer.launch(launchOptions);await newPage();await mount();
 assert.equal(await page.evaluate(async()=>Object.keys(await AopWorkout.__cacheTest.ensureLottie()).length),first.count);
 assert.equal(mapRequests,expectedFiles,'restarting Chrome with the same profile must not download the data again');
 /* A stale record for the index and one shard must be re-fetched — and only those.
    window.__dbNames never existed; the real database name is derived the same way
    the loader derives it, and the test fails if it could not invalidate anything
    (otherwise "nothing was re-fetched" would pass for the wrong reason). */
 const wiped=await page.evaluate(()=>new Promise((resolve)=>{
  const scope=new URL('./assets/data/workout-lottie/',document.baseURI).pathname;
  const req=indexedDB.open('aop.animations.v2:'+scope,1);
  req.onerror=()=>resolve(0);
  req.onblocked=()=>resolve(0);
  req.onsuccess=()=>{
   const db=req.result;
   if(!db.objectStoreNames.contains('chunks')){db.close();resolve(0);return;}
   const tx=db.transaction('chunks','readwrite'),store=tx.objectStore('chunks');
   let n=0;
   const keys=store.getAllKeys();
   keys.onsuccess=()=>{
    ['index','shard-1'].filter(k=>keys.result.includes(k)).forEach(k=>{store.put({version:'obsolete',data:{stale:true}},k);n++;});
   };
   tx.oncomplete=()=>{db.close();resolve(n);};
   tx.onerror=tx.onabort=()=>{db.close();resolve(0);};
  };
 }));
 assert.ok(wiped>=1,'the test must actually invalidate cached records (invalidated '+wiped+')');
 await mount();
 await page.evaluate(async()=>{const map=await AopWorkout.__cacheTest.ensureLottie();if(map.stale)throw Error('stale version used');});
 assert.equal(mapRequests,expectedFiles+2,'a stale index/shard must be re-fetched, nothing else');
 await mount();
 await page.evaluate(()=>Object.defineProperty(window,'indexedDB',{configurable:true,get(){throw new DOMException('Denied','SecurityError');}}));
 assert.equal(await page.evaluate(async()=>Object.keys(await AopWorkout.__cacheTest.ensureLottie()).length),first.count);
 assert.equal(mapRequests,expectedFiles*2+2,'blocked storage must preserve the network fallback');
 console.log('PASS real sharded animation map: one exercise = 1 index + 1 shard; reload and Chrome restart +0; stale records +2; denied IndexedDB falls back successfully');
}catch(err){
 failed=true;
 throw err;
}finally{
 /* On failure, say exactly which animation URLs were asked for: the counts alone
    can not tell a cache miss from a duplicate-but-idempotent read. */
 if(failed)console.error('animation requests:',JSON.stringify(requested));
 await browser?.close();await new Promise(r=>server.close(r));await rm(profile,{recursive:true,force:true});}
