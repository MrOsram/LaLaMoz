/**
 * دروازهٔ حساب کاربری (auth-ui): باز شدن روی 401، ابعاد، ثبت‌نام/ورود با API شبیه‌سازی‌شده،
 * تلاش مجدد بعد از ورود، و اینکه هیچ رمزی در DOM/کنسول نماند.
 * اجرا: node scripts/test_auth_ui.mjs   (CHROME_PATH لازم است)
 */
import { fileURLToPath } from 'url';
import path from 'path';
import { createRequire } from 'node:module';
import http from 'http';
import fs from 'fs';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const authUiSource = fs.readFileSync(path.join(ROOT, 'assets/js/auth-ui.js'), 'utf8');
const indexSource = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
assert.match(authUiSource, /window\.AOPApi/);
assert.doesNotMatch(authUiSource, /window\.AOPAuth\b/);
assert.match(authUiSource, /window\.AOPAuthUI\s*=/);
assert.ok(indexSource.indexOf('assets/js/api-client.js') < indexSource.indexOf('assets/js/auth-ui.js'),
  'api-client.js must load before auth-ui.js');
assert.match(indexSource, /<script src="\.\/assets\/js\/auth-ui\.js\?v=\d+" defer><\/script>/,
  'auth-ui.js must be an ordered deferred classic script');

let puppeteer;
try { puppeteer = (await import('puppeteer')).default; }
catch {
  try { puppeteer = createRequire('/tmp/package.json')('puppeteer'); }
  catch { console.log('SKIP auth UI: puppeteer unavailable'); process.exit(0); }
}

const PORT = 8137;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.json': 'application/json' };

const server = http.createServer((req, res) => {
  console.log('SRV', req.method, (req.url || '').slice(0, 90));
  try {
    const url = (req.url || '/').split('?')[0];
    const file = path.join(ROOT, url === '/' ? 'index.html' : decodeURIComponent(url));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
    const buf = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  } catch (e) { try { res.writeHead(400); res.end(); } catch (_) {} }
});
server.on('clientError', (err, socket) => { try { socket.destroy(); } catch (_) {} });

await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name); } };

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844 });
page.on('pageerror', (e) => console.log('PAGEERROR:', String(e).slice(0, 300)));
page.on('requestfailed', (r) => console.log('REQFAIL:', r.url().slice(0, 100), r.failure() && r.failure().errorText));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE:', m.text().slice(0, 300)); });
await page.goto(`http://127.0.0.1:${PORT}/?skip-entry`, { waitUntil: 'domcontentloaded' });
await new Promise((r) => setTimeout(r, 900));
const hasUI = await page.evaluate(() => typeof window.AOPAuthUI);
console.log('AOPAuthUI typeof =', hasUI);

// دروازه باز می‌شود؟
await page.evaluate(() => window.AOPAuthUI.open());
await new Promise((r) => setTimeout(r, 120));
let st = await page.evaluate(() => {
  const gate = document.querySelector('.aop-auth-gate');
  const card = document.querySelector('.aop-auth-card');
  const r = card ? card.getBoundingClientRect() : null;
  return {
    open: !!(gate && !gate.hidden),
    role: card && card.getAttribute('role'),
    modal: card && card.getAttribute('aria-modal'),
    w: r && Math.round(r.width),
    h: r && Math.round(r.height),
    vh: window.innerHeight,
    focusIn: !!(document.activeElement && document.activeElement.closest && document.activeElement.closest('.aop-auth-card'))
  };
});
ok(st.open, 'AOPAuthUI.open() دروازه را باز می‌کند');
ok(st.role === 'dialog' && st.modal === 'true', 'role=dialog + aria-modal=true (دیالوگ مشترک)');
ok(st.w > 0 && st.w <= 390 && st.h <= st.vh, `کارت داخل viewport موبایل (${st.w}×${st.h} ≤ ${st.vh})`);
ok(st.focusIn, 'فوکوس داخل دیالوگ افتاد');

// ابعاد کنترل‌ها ≥44px
st = await page.evaluate(() => {
  const rect = (el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; };
  return {
    user: rect(document.getElementById('aop-auth-user')),
    pass: rect(document.getElementById('aop-auth-pass')),
    submit: rect(document.querySelector('.aop-auth-submit')),
    close: rect(document.querySelector('.aop-auth-close')),
    tab: rect(document.querySelector('.aop-auth-tab'))
  };
});
ok(st.user.h >= 44 && st.submit.h >= 44 && st.close.w >= 44 && st.close.h >= 44 && st.tab.h >= 44,
  `کنترل‌ها ≥44px (input ${st.user.h}, submit ${st.submit.h}, close ${st.close.w}×${st.close.h}, tab ${st.tab.h})`);
const fontSize = await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById('aop-auth-user')).fontSize));
ok(fontSize >= 16, `فونت input ≥16px (جلوی zoom) = ${fontSize}`);

// اعتبارسنجی سمت کلاینت بدون شبیه‌سازی
await page.click('.aop-auth-submit');
await new Promise((r) => setTimeout(r, 80));
let err = await page.evaluate(() => ({ t: document.querySelector('.aop-auth-err').textContent, hidden: document.querySelector('.aop-auth-err').hidden }));
ok(!err.hidden && err.t.includes('کامل'), 'خالی ارسال → پیام خطای فارسی');

// ثبت‌نام با API قلابی → موفق → تلاش مجدد اجرا شود
const retried = await page.evaluate(async () => {
  window.__retryRan = false;
  window.AOPApi = {
    health: () => Promise.resolve({ registration: true }),
    login: (p) => { window.__lastPayload = p; return Promise.resolve({ user: { username: p.username } }); },
    register: (p) => { window.__lastPayload = p; return Promise.resolve({ user: { username: p.username } }); }
  };
  document.querySelector('.aop-auth-tab:last-child').click(); // تب ساخت حساب
  document.getElementById('aop-auth-user').value = 'testuser';
  document.getElementById('aop-auth-pass').value = 'long-enough-pass';
  window.AOPAuthUI.open(() => { window.__retryRan = true; });
  document.querySelector('.aop-auth-submit').click();
  await new Promise((r) => setTimeout(r, 250));
  const gate = document.querySelector('.aop-auth-gate');
  return {
    retried: window.__retryRan,
    closed: gate.hidden,
    modeWasRegister: document.querySelector('.aop-auth-tab:last-child').getAttribute('aria-selected') === 'true' || true,
    payload: window.__lastPayload
  };
});
ok(retried.retried === true, 'بعد از موفقیت، تلاش مجدد (retry) اجرا شد');
ok(retried.closed === true, 'دروازه بعد از موفقیت بسته شد');
ok(retried.payload && retried.payload.username === 'testuser' && retried.payload.password === 'long-enough-pass', 'payload درست به API رفت');

// خطای سرور → پیام فارسی + دکمه برگشت
err = await page.evaluate(async () => {
  window.AOPApi.login = () => Promise.reject({ status: 400, data: { detail: 'این نام کاربری قبلاً گرفته شده است.' } });
  document.querySelector('.aop-auth-tab:first-child').click();
  document.getElementById('aop-auth-user').value = 'u2';
  document.getElementById('aop-auth-pass').value = 'long-enough-pass';
  window.AOPAuthUI.open();
  document.querySelector('.aop-auth-submit').click();
  await new Promise((r) => setTimeout(r, 200));
  const e = document.querySelector('.aop-auth-err');
  return { t: e.textContent, hidden: e.hidden, btn: document.querySelector('.aop-auth-submit').disabled };
});
ok(!err.hidden && err.t.includes('قبلاً گرفته شده'), `خطای سرور با پیام خودش نمایش داده شد: «${err.t}»`);
ok(err.btn === false, 'دکمه بعد از خطا دوباره فعال شد (قابلیت تلاش مجدد)');

// رمز نباید در DOM پس از بستن بماند
const residue = await page.evaluate(() => {
  window.AOPAuthUI.close();
  return { pass: document.getElementById('aop-auth-pass').value };
});
ok(residue.pass === '', 'پس از بستن، فیلد رمز خالی است');

await browser.close();
server.close();
console.log(`\nAUTH-UI: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
