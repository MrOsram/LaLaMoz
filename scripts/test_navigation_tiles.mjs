/* Navigation regression for the Quick Access overlay (ریپلیسمن منوی قدیمی — PR #50).
   Contract under test:
     - ≡ trigger opens #aopQuickAccess (.aop-qa.is-open) + html.aop-qa-open lock
     - 8 tiles (4×2) + 2 cards (یکی «تعهد روزانه») + 4 minis, every control has an accessible name & svg glyph
     - ورودی «نصب برنامه» در نوار وضعیت فقط وقتی مرورگر پیشنهاد نصب می‌دهد (نه همیشه)
     - «تعهد روزانه» کارتِ قفل‌شدهٔ جای «کارنامهٔ من» است و پیام به‌روزرسانی را نشان می‌دهد
     - sheet fits the viewport (no horizontal overflow, width ≤ 460, full height)
     - focus lands on the first tile; Tab / Shift+Tab are trapped inside the dialog
     - Escape closes and releases the scroll lock
     - tile/card/mini click navigates to its route and closes the overlay
   No puppeteer -> explicit skip (unchanged). */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {createRequire} from 'node:module';
let puppeteer;
try{puppeteer=(await import('puppeteer')).default;}catch{try{puppeteer=createRequire('/tmp/package.json')('puppeteer');}catch{console.log('SKIP navigation tiles: puppeteer unavailable');process.exit(0);}}
const before=process.argv.includes('--capture-before'),root=resolve('.');
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.png':'image/png','.webp':'image/webp','.json':'application/json'};
const server=createServer(async(req,res)=>{try{const u=new URL(req.url,'http://example.test'),path=resolve(root,'.'+decodeURIComponent(u.pathname));if(!path.startsWith(root+sep)){res.writeHead(403).end();return;}const body=await readFile(path);res.writeHead(200,{'Content-Type':mime[extname(path)]||'application/octet-stream'}).end(body);}catch{res.writeHead(404).end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
try{
 browser=await puppeteer.launch({headless:'shell',executablePath:process.env.CHROME_PATH,args:['--no-sandbox','--disable-dev-shm-usage']});
 const page=await browser.newPage();
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 await page.setRequestInterception(true);
 page.on('request',req=>req.url().startsWith('https://trustseal.enamad.ir/')?req.abort():req.continue());
 await page.evaluateOnNewDocument(()=>{localStorage.setItem('aop.site-tour.v1','seen');localStorage.setItem('aop.voice.consent.v1','dismissed');localStorage.setItem('aop.state.v1',JSON.stringify({v:1,profile:{name:'آزمایش'},settings:{onboarded:true,modules:{}},economy:{xp:0,coins:0,renown:0},inventory:[],achievements:[],quests:[],health:{}}));});
 await page.goto(`http://127.0.0.1:${server.address().port}/index.html?skip-entry=1`,{waitUntil:'networkidle0'});
 await page.waitForSelector('.aop-menu-trigger');
 for(let i=0;i<6;i++)await page.evaluate(()=>{const b=[...document.querySelectorAll('button')].find(b=>['ادامه بدون تمام‌صفحه','بعداً','فعلاً','رد این بخش'].some(s=>b.textContent.includes(s))&&b.getClientRects().length);b?.click();});
 const measurements=[];
 await mkdir('.tmp-shots/navigation',{recursive:true});
 for(const width of [320,390,1280]){
  await page.setViewport({width,height:width===1280?800:844});
  await page.$eval('.aop-menu-trigger',el=>el.click());
  await page.waitForSelector('#aopQuickAccess.aop-qa.is-open');
  const geometry=await page.evaluate(()=>{
   const qa=document.querySelector('#aopQuickAccess'),sheet=qa.querySelector('.aop-qa-sheet'),grid=qa.querySelector('.aop-qa-grid');
   const tiles=[...qa.querySelectorAll('.aop-qa-tile')],cards=[...qa.querySelectorAll('.aop-qa-card')],minis=[...qa.querySelectorAll('.aop-qa-mini')];
   const commitCard=qa.querySelector('.aop-qa-card[data-go="commitment"]');
   const sr=sheet.getBoundingClientRect();
   return {width:innerWidth,columns:getComputedStyle(grid).gridTemplateColumns.split(' ').length,
    sheetWidth:sr.width,sheetFits:sr.width<=460.5&&sr.height<=innerHeight+2,
    overflow:document.documentElement.scrollWidth>innerWidth,
    scrollLocked:getComputedStyle(document.documentElement).overflow==='hidden',
    counts:{tiles:tiles.length,cards:cards.length,minis:minis.length},
    commitCard:{exists:!!commitCard,
      label:(commitCard?.querySelector('.aop-qa-card-t')||{}).textContent||'',
      locked:!!commitCard?.classList.contains('aop-qa-card--locked'),
      hasLockIcon:!!commitCard?.querySelector('.aop-qa-card-lock svg'),
      accessibleName:commitCard?.getAttribute('aria-label')||''},
    neverCommittedTile:!!qa.querySelector('.aop-qa-tile[data-go="commitment"]'),
    installChip:!!qa.querySelector('[data-aop-install]'),
    focusOnFirst:document.activeElement===tiles[0],
    controls:[...qa.querySelectorAll('button')].map(b=>({name:b.getAttribute('aria-label')||b.textContent.trim(),enabled:!b.disabled,glyph:!!b.querySelector('svg')||!!b.matches('.aop-qa-card'),title:!!b.querySelector('.aop-qa-card-t,.aop-qa-t,.aop-qa-chip')})),
    tileGeo:tiles.map(t=>{const r=t.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height)};})};
  });
  measurements.push(geometry);
  if(!before){
   assert.equal(geometry.columns,4);
   assert.equal(geometry.overflow,false);
   assert.equal(geometry.scrollLocked,true);
   assert.equal(geometry.sheetFits,true);
   assert.deepEqual(geometry.counts,{tiles:8,cards:2,minis:4});
   /* «نصب برنامه» فقط با آمادگی واقعی مرورگر ظاهر می‌شود؛ این‌جا رویدادی صادر نشده
      است، پس هیچ دکمهٔ نصبِ بی‌اثر نباید باشد. */
   assert.equal(geometry.installChip,false,'no install chip without a real install prompt');
   // کارت تعهد جای «کارنامهٔ من» است، نه یک کاشی جدا
   assert.equal(geometry.commitCard.label,'تعهد روزانه','the commitment card must replace «کارنامهٔ من»');
   assert.equal(geometry.commitCard.exists,true,'commitment card is missing');
   assert.equal(geometry.commitCard.locked,true,'commitment card must appear locked');
   assert.equal(geometry.commitCard.hasLockIcon,true,'commitment card must show a lock icon');
   assert.match(geometry.commitCard.accessibleName,/به‌روزرسانی بعدی/,'the card name must explain when it becomes available');
   assert.equal(geometry.neverCommittedTile,false,'«تعهد روزانه» must not be a tile');
   assert.equal(geometry.focusOnFirst,true,'focus must land on the first tile');
   for(const c of geometry.controls){assert(c.name,`missing accessible name: ${JSON.stringify(c)}`);assert(c.glyph||c.title,`missing glyph/title: ${c.name}`);}
   for(const g of geometry.tileGeo){assert(g.w>=55&&g.h>=40,`tile too small: ${JSON.stringify(g)}`);}
   // focus trap: Tab from last enabled control wraps to the first, Shift+Tab back
   await page.evaluate(()=>{const b=[...document.querySelectorAll('#aopQuickAccess button:not([disabled])')];b[b.length-1].focus();});
   await page.keyboard.press('Tab');
   assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),await page.evaluate(()=>document.querySelector('#aopQuickAccess button:not([disabled])')?.getAttribute('aria-label')),'Tab must wrap to first control');
   await page.keyboard.down('Shift');await page.keyboard.press('Tab');await page.keyboard.up('Shift');
   assert.equal(await page.evaluate(()=>{const b=[...document.querySelectorAll('#aopQuickAccess button:not([disabled])')];return document.activeElement===b[b.length-1];}),true,'Shift+Tab must wrap to last control');
  }
  await page.screenshot({path:`.tmp-shots/navigation/${before?'before':'after'}-${width}.png`});
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>!document.querySelector('#aopQuickAccess.aop-qa.is-open'),{timeout:3000});
  if(!before){
  // قفل اسکرول دو منبع دارد: aop-qa-open (همگام در close) و aop-dialog-open که
  // dialog-accessibility.js در rAF بعدی برمی‌دارد → صبر تا آزاد شدن واقعی.
  await page.waitForFunction(()=>getComputedStyle(document.documentElement).overflow!=='hidden',{timeout:3000});
}
 }
 if(!before){
  /* پیشنهاد بومی نصب که برسد، میان‌بر «نصب برنامه» در همان پنلِ باز ظاهر می‌شود
     (بدون بستن دستی)؛ کلیک روی آن پنل را می‌بندد و مودال نصب را باز می‌کند. */
  {
   const pw=await browser.newPage();
   await pw.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
   await pw.setViewport({width:390,height:844});
   await pw.setRequestInterception(true);
   pw.on('request',req=>req.url().startsWith('https://trustseal.enamad.ir/')?req.abort():req.continue());
   await pw.evaluateOnNewDocument(()=>{localStorage.setItem('aop.site-tour.v1','seen');localStorage.setItem('aop.voice.consent.v1','dismissed');localStorage.setItem('aop.state.v1',JSON.stringify({v:1,profile:{name:'آزمایش'},settings:{onboarded:true,modules:{}},economy:{xp:0,coins:0,renown:0},inventory:[],achievements:[],quests:[],health:{}}));});
   await pw.goto(`http://127.0.0.1:${server.address().port}/index.html?skip-entry=1`,{waitUntil:'networkidle0'});
   await pw.waitForSelector('.aop-menu-trigger');
   for(let i=0;i<6;i++)await pw.evaluate(()=>{const b=[...document.querySelectorAll('button')].find(b=>['ادامه بدون تمام‌صفحه','بعداً','فعلاً','رد این بخش'].some(s=>b.textContent.includes(s))&&b.getClientRects().length);b?.click();});
   await pw.$eval('.aop-menu-trigger',el=>el.click());
   await pw.waitForSelector('#aopQuickAccess.aop-qa.is-open');
   assert.equal(!!await pw.$('#aopQuickAccess [data-aop-install]'),false,'no install shortcut before the browser allows it');
   /* Real event objects cannot be given a working prompt() in Chromium, so the state
      is announced the way install-prompt.js does it after a real event. */
   await pw.evaluate(()=>document.dispatchEvent(new Event('aop:install-state')));
   await pw.waitForFunction(()=>!!document.querySelector('#aopQuickAccess.aop-qa.is-open [data-aop-install]'),{timeout:3000});
   const chip=await pw.$eval('#aopQuickAccess [data-aop-install]',el=>{const r=el.getBoundingClientRect();return {label:el.getAttribute('aria-label'),h:Math.round(r.height),glyph:!!el.querySelector('svg')};});
   assert.equal(chip.label,'نصب برنامه');
   assert.ok(chip.h>=44,'install chip must keep a 44px touch target');
   assert.ok(chip.glyph,'install chip needs its glyph');
   await pw.click('#aopQuickAccess [data-aop-install]');
   await pw.waitForFunction(()=>!document.querySelector('#aopQuickAccess.aop-qa.is-open'),{timeout:3000});
   await pw.waitForSelector('dialog.aop-install-dialog[open]',{timeout:3000});
   await pw.keyboard.press('Escape');
   await pw.waitForFunction(()=>!document.querySelector('dialog.aop-install-dialog'),{timeout:3000});
   await pw.close();
  }
  for(const [name,route] of [['ورزش','workout'],['جعبهٔ جادویی','magicbox'],['تنظیمات','settings']]){
   await page.$eval('.aop-menu-trigger',el=>el.click());
   await page.waitForSelector('#aopQuickAccess.aop-qa.is-open');
   await page.evaluate(name=>[...document.querySelectorAll('#aopQuickAccess [data-go]')].find(el=>(el.getAttribute('aria-label')||el.textContent).includes(name)).click(),name);
   await page.waitForFunction(route=>location.hash.includes(route),{},route);
   assert.equal(await page.evaluate(()=>document.querySelector('#aopQuickAccess')?.classList.contains('is-open')),false,'overlay must close after navigation');
  }
  await page.$eval('.aop-menu-trigger',el=>el.click());
  await page.waitForSelector('#aopQuickAccess.aop-qa.is-open');
  await page.click('#aopQuickAccess [data-go="commitment"]');
  await page.waitForSelector('.aop-commit-panel--locked');
  const lockNotice=await page.$eval('.aop-commit-panel--locked',el=>({
   text:el.textContent,
   modal:el.getAttribute('aria-modal'),
   label:el.getAttribute('aria-labelledby'),
  }));
  assert.match(lockNotice.text,/به‌روزرسانی بعدی/,'commitment card must open the lock notice');
  assert.equal(lockNotice.modal,'true','lock notice must be a modal dialog');
  assert.ok(lockNotice.label,'lock notice needs an accessible label');
  assert.equal(await page.evaluate(()=>document.querySelector('#aopQuickAccess')?.classList.contains('is-open')),false,'Quick Access must close before the notice opens');
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>!document.querySelector('.aop-commit-panel--locked'),{timeout:3000});
 }
 await writeFile(`.tmp-shots/navigation/${before?'before':'after'}-measurements.json`,JSON.stringify(measurements,null,2));
 console.log(`${before?'BEFORE':'PASS'} navigation tiles: `+JSON.stringify(measurements.map(g=>({width:g.width,columns:g.columns,counts:g.counts,tiles:g.tileGeo.slice(0,2)}))));
}finally{await browser?.close();await new Promise(r=>server.close(r));}
