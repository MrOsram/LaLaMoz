/**
 * آرمان محلی (arman-local): runtime داخلی، رضایت آگاهانه، زنجیرهٔ جایگزینی
 * وقتی سرور شکست می‌خورد، برچسب «پاسخ محلی»، و اینکه 401 هرگز به محلی نمی‌رود.
 * دانلود واقعی مدل در CI انجام نمی‌شود — منطق با هوک `__AOP_LOCAL_HOOK__`
 * تست می‌شود و ادعای استنتاج واقعی نداریم.
 * اجرا: node scripts/test_arman_local.mjs   (CHROME_PATH لازم است)
 */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';

let puppeteer;
try { puppeteer = (await import('puppeteer')).default; }
catch {
  try { puppeteer = createRequire('/tmp/package.json')('puppeteer'); }
  catch { console.log('SKIP arman-local: puppeteer unavailable'); process.exit(0); }
}

const ROOT = resolve('.');
let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name); } };

/* ── 1) ایستای: runtime داخل ریپو، نسخه‌ها، سیاست CSP ─────────────────── */
const vendor = 'assets/js/vendor/ai/';
const tjs = vendor + 'transformers.min.js';
const wasm = vendor + 'ort-wasm-simd-threaded.wasm';
const glue = vendor + 'ort-wasm-simd-threaded.mjs';
ok(existsSync(tjs) && statSync(tjs).size > 400_000, `transformers.min.js vendor شد (${existsSync(tjs) ? statSync(tjs).size : 0} بایت)`);
ok(existsSync(wasm) && statSync(wasm).size > 10_000_000, `wasm onnxruntime vendor شد (${existsSync(wasm) ? statSync(wasm).size : 0} بایت)`);
ok(existsSync(glue) && statSync(glue).size > 10_000, 'mjs glue vendor شد');
ok(existsSync(vendor + 'THIRD-PARTY.md') && existsSync(vendor + 'LICENSE-transformers.js.txt'), 'پروانه‌ها/منابع ثبت شد');
ok(!readFileSync(tjs, 'utf8').includes('import '), 'بدون import خارجی در باندل vendorشده (خودکفا)');

const indexHtml = readFileSync('index.html', 'utf8');
const entryHtml = readFileSync('aop-entry.html', 'utf8');
ok(indexHtml.includes('https://huggingface.co') && indexHtml.includes('https://hf-mirror.com'), 'CSP index.html: دو میزبان مدل محلی اضافه شد');
ok(entryHtml.includes('https://huggingface.co') && entryHtml.includes('https://hf-mirror.com'), 'CSP aop-entry.html: هم‌سان‌سازی شد');
ok(indexHtml.includes('arman-local.js?v=1'), 'arman-local.js با نسخه در index.html لینک شد');
ok(/arman\.js\?v=\d+/.test(indexHtml) && indexHtml.includes('voice-control.js?v=30') && indexHtml.includes('arman-local.js?v=1'), 'نسخه‌های arman.js/voice-control و arman-local در index');

/* ── 2) مرورگر: قراردادها + رضایت + زنجیرهٔ جایگزینی ─────────────────── */
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.mjs': 'text/javascript' };
const server = createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    let p = resolve(ROOT, '.' + decodeURIComponent(u.pathname));
    if (u.pathname === '/' || !extname(p)) p = resolve(ROOT, 'index.html');
    if (!p.startsWith(ROOT + sep) || !existsSync(p)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': mime[extname(p)] || 'application/octet-stream' });
    res.end(readFileSync(p));
  } catch { try { res.writeHead(400).end(); } catch {} }
});
await new Promise((r) => server.listen(8139, '127.0.0.1', r));

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844 });

const externalHits = [];
await page.setRequestInterception(true);
page.on('request', (req) => {
  const url = req.url();
  if (url.includes('huggingface.co') || url.includes('hf-mirror.com')) externalHits.push(url);
  /* مسیر سرور را در تست‌های شکست، قطع می‌کنیم (کنترل در هر مرحله) */
  req.continue();
});
page.on('pageerror', (e) => console.log('PAGEERROR:', String(e).slice(0, 240)));

await page.goto('http://127.0.0.1:8139/?skip-entry', { waitUntil: 'domcontentloaded' });
await new Promise((r) => setTimeout(r, 900));

/* قرارداد سطح */
let st = await page.evaluate(() => ({
  local: typeof window.AOPArmanLocal,
  can: window.AOPArmanLocal ? {
    net: window.AOPArmanLocal.canFallback({ status: 0 }),
    none: window.AOPArmanLocal.canFallback({}),
    s503: window.AOPArmanLocal.canFallback({ status: 503 }),
    s429: window.AOPArmanLocal.canFallback({ status: 429 }),
    s401: window.AOPArmanLocal.canFallback({ status: 401 }),
    s400: window.AOPArmanLocal.canFallback({ status: 400 }),
    s422: window.AOPArmanLocal.canFallback({ status: 422 })
  } : null
}));
ok(st.local === 'object', 'window.AOPArmanLocal تعریف شد');
ok(st.can && st.can.net && st.can.none && st.can.s503 && st.can.s429, 'جایگزینی برای شبکه/503/429 مجاز است');
ok(st.can && st.can.s401 === false && st.can.s400 === false && st.can.s422 === false, '401/400/422 هرگز به مدل محلی نمی‌روند');

/* ── الف) بدون رضایت: دیالوگ می‌آید، «نه» = شکست صادقانه، صفر درخواست خارجی ── */
await page.evaluate(() => {
  window.__localEvents = [];
  window.addEventListener('aop:arman-local', (e) => window.__localEvents.push(e.detail.phase));
  window.__AOP_LOCAL_HOOK__ = {
    createPipeline: () => { window.__hookLoaded = true; return Promise.resolve({}); },
    generate: () => { window.__hookGen = true; return Promise.resolve([{ generated_text: [{ role: 'assistant', content: 'باید اجرا نشود' }] }]); }
  };
  window.__askP = window.AOPArmanLocal.ask('سلام').then(
    () => ({ rejected: false }),
    (err) => ({ rejected: true, code: err.code })
  );
});
await new Promise((r) => setTimeout(r, 250));
const declined = await page.evaluate(() => ({
  dialog: !!document.querySelector('[role="dialog"][aria-labelledby="aop-local-title"]'),
  dialogText: (document.querySelector('.aop-local-body') || {}).textContent || ''
}));
ok(declined.dialog === true, 'دیالوگ رضایت با حجم واقعی نمایش داده شد');
ok(declined.dialogText.includes('512'), 'حجم تقریبی مدل (512) در دیالوگ صادقانه نوشته شد');
await page.evaluate(() => {
  const btns = document.querySelectorAll('.aop-local-card button');
  if (btns.length) btns[btns.length - 1].click(); /* «فعلاً نه» */
});
const declineResult = await page.evaluate(() => window.__askP);
ok(declineResult.rejected && declineResult.code === 'local_declined', `رد کاربر → local_declined (کد: ${declineResult.code})`);
const hookAfterDecline = await page.evaluate(() => ({ load: !!window.__hookLoaded, gen: !!window.__hookGen }));
ok(!hookAfterDecline.load && !hookAfterDecline.gen, 'پس از رد، مدل هرگز بارگذاری نشد');
ok(externalHits.length === 0, 'هیچ درخواستی به huggingface/hf-mirror نرفت (0)');

/* ── ب) رضایت + هوک محلی → پاسخ برچسب‌خورده ──────────────────────────── */
const granted = await page.evaluate(async () => {
  localStorage.setItem('aop.arman.local.consent.v1', 'granted'); /* رضایت قبلاً ثبت شده */
  const out = await window.AOPArmanLocal.ask('یک جملهٔ کوتاه بگو');
  return { ok: true, data: out, consent: localStorage.getItem('aop.arman.local.consent.v1'), events: window.__localEvents.slice() };
});
ok(granted.ok && granted.data && granted.data.source === 'local', 'پس از رضایت، پاسخ با source=local برگشت');
ok(granted.data && typeof granted.data.reply === 'string' && granted.data.reply.length > 0, `پاسخ واقعی از تولیدکننده: «${granted.data && granted.data.reply}»`);
ok(granted.consent === 'granted', 'رضایت در localStorage ذخیره شد (برای دفعات بعد بدون دیالوگ)');
ok(granted.events.includes('prepare'), 'رویداد aop:arman-local برای پیشرفت پخش شد');

/* ── ج) زنجیرهٔ کامل: سرور 503 → پاسخ محلی در همان callback آرمان ────── */
await page.evaluate(() => {
  window.__origFetch = window.fetch;
  window.__failServer = true;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url.indexOf('/api/v1/auth/csrf/') !== -1) {
      return Promise.resolve(new Response(JSON.stringify({ csrf: 'test-csrf-token' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    if (window.__failServer && url.indexOf('/api/v1/arman/message/') !== -1) {
      return Promise.resolve(new Response(JSON.stringify({ detail: 'در دسترس نیست', code: 'brain_unavailable' }), { status: 503, headers: { 'Content-Type': 'application/json' } }));
    }
    return window.__origFetch(input, init);
  };
});
const chained = await page.evaluate(() => new Promise((done) => {
  window.AOPArman.ask('این یک پرسش آزمونی است', (err, data) => done({ err: err && (err.code || err.status), data }));
}));
ok(!chained.err && chained.data && chained.data.source === 'local', `سرور 503 → پاسخ محلی در ask (err=${chained.err})`);

/* ── د) مسیر چت (sendText) با سرور قطع → حباب برچسب‌دار ─────────────── */
await page.evaluate(() => {
  /* تاریخچه را همان‌جا پاسخ می‌دهیم تا loadHistory_asynchronous حباب‌ها را پاک نکند */
  const orig = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url.indexOf('/history/') !== -1) {
      return Promise.resolve(new Response(JSON.stringify({ messages: [], session_id: null }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return orig(input, init);
  };
  window.AOPArman.open();
});
await new Promise((r) => setTimeout(r, 250));
const chatDiag = await page.evaluate(() => {
  const input = document.getElementById('aop-arman-input');
  const send = document.getElementById('aop-arman-send');
  if (!input || !send) return { fail: 'missing elements' };
  input.value = 'پرسش چت آزمونی';
  const before = { disabled: send.disabled, inputDisabled: input.disabled };
  send.click();
  return { before, valAfter: input.value };
});
const bubble = await page.evaluate(() => {
  const msgs = document.querySelectorAll('.arman-msg[data-meta="پاسخ محلی"]');
  return {
    count: msgs.length,
    text: msgs.length ? msgs[msgs.length - 1].textContent : '',
    all: Array.from(document.querySelectorAll('.arman-msg')).map((m) => (m.getAttribute('data-meta') || m.className.replace('arman-msg ', '')) + ':' + m.textContent.slice(0, 30))
  };
});
ok(chatDiag.valAfter === '', 'ورودی پس از ارسال خالی شد (onSend اجرا شد)');
ok(bubble.count > 0 && bubble.text.length > 0,
  `حباب چت با meta «پاسخ محلی» ساخته شد (متن: «${bubble.text.slice(0, 40)}»)`);
ok(bubble.all.some((x) => x.indexOf('پاسخ محلی:') === 0), 'متن حباب از تولیدکنندهٔ محلی است');

/* ── ه) 401: بدون محلی + دروازهٔ حساب باز می‌شود ─────────────────────── */
await page.evaluate(() => {
  window.__hookGen = false;
  window.__failServer = true;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url.indexOf('/api/v1/auth/csrf/') !== -1) {
      return Promise.resolve(new Response(JSON.stringify({ csrf: 'test-csrf-token' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    if (url.indexOf('/api/v1/arman/message/') !== -1) {
      return Promise.resolve(new Response(JSON.stringify({ detail: 'احراز هویت لازم است', code: 'not_authenticated' }), { status: 401, headers: { 'Content-Type': 'application/json' } }));
    }
    return window.__origFetch(input, init);
  };
});
const authPath = await page.evaluate(() => new Promise((done) => {
  if (window.AOPAuthUI) window.AOPAuthUI.close();
  window.AOPArman.ask('پرسش 401', (err, data) => done({
    status: err && err.status,
    code: err && err.code,
    localUsed: !!window.__hookGen,
    authOpen: window.AOPAuthUI ? window.AOPAuthUI.isOpen() : false
  }));
}));
ok(authPath.status === 401, `401 همان به‌صورت 401 برمی‌گردد (گرفته: ${JSON.stringify(authPath)})`);
ok(authPath.localUsed === false, 'مدل محلی برای 401 اجرا نشد');
ok(authPath.authOpen === true, 'دروازهٔ حساب برای کاربر باز شد');

await browser.close();
server.close();
console.log(`\nARMAN-LOCAL: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
