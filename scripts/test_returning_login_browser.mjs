/* test_returning_login_browser.mjs — e2e واقعی دیالوگ «ورود و بازیابی اطلاعات»
 *
 * گزارش کاربر: دکمه هیچ کاری نمی‌کرد و بعد از ورود به همان صفحهٔ معرفی برمی‌گشت.
 * ریشهٔ بازمانده: index.html با state خالی/ناتمام (سندِ سرور null یا pull
 * ناموفق) همان دیالوگ را نشان می‌دهد — حلقهٔ بی‌صدا. این تست دو سناریو را با
 * مرورگر واقعی و سرور مِک‌شدهٔ /api/v1 می‌سنجد:
 *   A) سند آنبوردینگ‌شده  → ورود باید به پوستهٔ index برسد و همان‌جا بماند.
 *   B) سند null            → باید در همان دیالوگ خطای صادقانه ببیند؛ نه ریدایرکت،
 *                            نه برگشتِ بی‌صدا به صفحهٔ معرفی.
 * اجرا:  node scripts/test_returning_login_browser.mjs
 * CI:    REQUIRE_BROWSER_TESTS=1 CHROME_PATH=... node scripts/test_returning_login_browser.mjs
 */
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

let puppeteer = null;
try { ({ default: puppeteer } = await import('puppeteer')); } catch {}
if (!puppeteer) {
  if (process.env.REQUIRE_BROWSER_TESTS === '1') {
    console.error('FATAL: REQUIRE_BROWSER_TESTS=1 but puppeteer is not available');
    process.exit(1);
  }
  console.log('SKIPPED (puppeteer not installed)');
  process.exit(0);
}

const epoch = '0a867014298d2012c3224fe4';
const ONBOARDED_DOC = {
  v: 1, profile: { name: 'آرمان', body: { age: 31 } },
  settings: { onboarded: true }, epoch: 3,
};
const USER = {
  id: 'u-aop-restored', phone_number: '+989121234567',
  display_name: 'حساب بازیابی‌شده', created: false, account_ref: 'u-aop-restored',
};

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.woff2': 'font/woff2',
};

function startStaticServer() {
  const server = createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    let filePath = join(root, urlPath === '/' ? 'index.html' : urlPath);
    if (!filePath.startsWith(root)) { res.writeHead(403); res.end(); return; }
    if (existsSync(filePath) && filePath.endsWith('/')) filePath = join(filePath, 'index.html');
    if (!existsSync(filePath)) { res.writeHead(404); res.end('not found'); return; }
    const type = MIME[filePath.slice(filePath.lastIndexOf('.'))] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(readFileSync(filePath));
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

function startMockApi(scenario) {
  const stateDoc = scenario === 'onboarded' ? ONBOARDED_DOC : null;
  const server = createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Headers': 'Content-Type, X-CSRFToken',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, OPTIONS',
        'Access-Control-Allow-Origin': req.headers.origin || '',
        'X-Frame-Options': 'SAMEORIGIN',
      });
      res.end(JSON.stringify(body));
    };
    const url = req.url || '';
    if (req.method === 'OPTIONS') return send(200, {});
    if (url.startsWith('/api/v1/auth/csrf/')) return send(200, { csrf: 'csrf-token' });
    if (url.startsWith('/api/v1/auth/me/')) return send(200, { user: USER, display_name: USER.display_name, created: false, account_ref: USER.account_ref });
    if (url.startsWith('/api/v1/auth/login-phone/')) {
      // همان شکل پاسخ واقعی (و مِکِ test_account_restore_browser): user تو در تو.
      return send(200, {
        user: USER,
        display_name: USER.display_name,
        created: false,
        account_ref: USER.account_ref,
      });
    }
    if (url.startsWith('/api/v1/state/revision/')) return send(200, { revision: 41, updated_at: null });
    if (url.startsWith('/api/v1/state/save/')) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
          send(200, { revision: 42, updated_at: '2026-12-15T00:00:00Z', data: body.data || null });
        } catch { send(400, { detail: 'bad payload' }); }
      });
      return;
    }
    if (url.startsWith('/api/v1/state')) return send(200, { revision: 41, updated_at: null, data: stateDoc });
    if (url.startsWith('/api/v1/health/')) return send(200, {
      status: 'ok', ai_keys: '9/9', tts_keys: '1/1', speech_unit: 'active',
      model_chain: 34, ai_proxy_origin: null, coarena: true, ws8767: true,
      tts: 'ok', tts_endpoint: '/api/v1/tts/', ws_health: true, ws_status: 'up',
      onboarding_epoch: epoch,
    });
    if (url.startsWith('/api/v1/ai/keys')) return send(200, {
      keys: ['coarena', 'copilot', 'coapi', 'openrouter', 'openai', 'mistral', 'groq', 'tavily', 'deepseek'],
      origin: null,
    });
    send(200, {});
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freshPage(browser, baseUrl, mockUrl) {
  const page = await browser.newPage();
  page.setDefaultTimeout(25000);
  page.setDefaultNavigationTimeout(30000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  // کلید و قالبِ واقعیِ گیت fullscreen (همان تست account_restore): عددِ میلی‌ثانیه.
  await page.evaluateOnNewDocument(() => {
    try { localStorage.setItem('aop.fullscreen.skipUntil.v1', String(Date.now() + 30 * 864e5)); } catch {}
  });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = req.url();
    if (url.startsWith(`${mockUrl}/api/`)) {
      const headers = { ...req.headers(), origin: baseUrl };
      req.continue({ headers });
    } else {
      req.continue();
    }
  });
  // تاریچهٔ ناوبری: تشخیص «هرگز رفت» از «رفت و bounce خورد».
  const navs = [];
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navs.push(frame.url());
  });
  return { page, navs, errors };
}

/* diagnostics برای شکست در CI (لاگها قابل دانلود نیستند — پیام خطا باید همه‌چیز را بگوید). */
async function diag(page, navs, errors) {
  const d = await page.evaluate(() => {
    const err = document.querySelector('#returningLoginError');
    const dlg = document.querySelector('#returningLogin');
    const sub = document.querySelector('#returningLoginSubmit');
    return {
      url: location.href,
      errorText: err ? err.textContent : null,
      errorHidden: err ? err.hidden : null,
      dialogOpen: dlg ? !!dlg.open : null,
      submitText: sub ? sub.textContent : null,
      state: localStorage.getItem('aop.state.v1'),
      epoch: localStorage.getItem('aop.onboarding.epoch.v1'),
    };
  }).catch((e) => ({ evaluateFailed: String(e) }));
  return { ...d, navs: navs.slice(-8), pageErrors: errors.slice(-5) };
}

async function waitForPath(page, matcher, timeoutMs = 25000) {
  const start = Date.now();
  let last = '';
  while (Date.now() - start < timeoutMs) {
    last = page.url();
    const path = new URL(last).pathname;
    if (typeof matcher === 'string' ? path === matcher : matcher.test(path)) return last;
    await sleep(120);
  }
  throw new Error(`timeout waiting for path ${matcher}; last=${last}`);
}

async function runDialogLogin(page, baseUrl) {
  await page.goto(`${baseUrl}/aop-entry.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#btnExistingLogin');
  await page.click('#btnExistingLogin');
  // دیالوگ باید واقعاً باز شده باشد (showModal ← [open]) تا خطای بعدی گویا باشد.
  await page.waitForSelector('#returningLogin[open]', { timeout: 10000 });
  await page.waitForSelector('#returningLoginPhone', { visible: true });
  await page.evaluate(() => {
    const set = (sel, value) => {
      const el = document.querySelector(sel);
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    set('#returningLoginPhone', '09121234567');
    set('#returningLoginPassword', 'secret123');
  });
  await page.waitForSelector('#returningLoginSubmit:not([disabled])');
  await page.click('#returningLoginSubmit');
}

async function testScenario(scenario) {
  const staticServer = await startStaticServer();
  const mockServer = await startMockApi(scenario);
  const baseUrl = `http://127.0.0.1:${staticServer.address().port}`;
  const mockUrl = `http://127.0.0.1:${mockServer.address().port}`;
  const executablePath = process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH;
  const browser = await puppeteer.launch({
    headless: true,
    executablePath,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const { page, navs, errors } = await freshPage(browser, baseUrl, mockUrl);
    await runDialogLogin(page, baseUrl);

    if (scenario === 'onboarded') {
      let landed;
      try {
        landed = await waitForPath(page, /\/index\.html/, 25000);
      } catch (e) {
        throw new Error(`${e.message} | diag=${JSON.stringify(await diag(page, navs, errors))}`);
      }
      if (!landed.endsWith('/index.html')) throw new Error(`landed at ${landed}`);
      // گیتِ بوت نباید بلافاصله برگرداند: ۱٫۵ ثانیه روی index می‌ماند.
      await sleep(1500);
      const here = new URL(page.url()).pathname;
      if (here !== '/index.html') throw new Error(`boot gate bounced back to ${here} | diag=${JSON.stringify(await diag(page, navs, errors))}`);
      const store = await page.evaluate(() => ({
        state: localStorage.getItem('aop.state.v1'),
        epoch: localStorage.getItem('aop.onboarding.epoch.v1'),
      }));
      if (!store.state || !JSON.parse(store.state).profile?.name) throw new Error(`restored state missing profile name | diag=${JSON.stringify(await diag(page, navs, errors))}`);
      if (store.epoch !== epoch) throw new Error(`epoch marker not written: ${store.epoch} | diag=${JSON.stringify(await diag(page, navs, errors))}`);
      console.log(`PASS scenario ${scenario}: dialog login landed on the shell and stayed (state + epoch restored)`);
    } else {
      // سند null: نباید ریدایرکت شود؛ باید خطای صادقانه در خود دیالوگ ببیند.
      try {
        await page.waitForFunction(() => {
          const el = document.querySelector('#returningLoginError');
          return !!el && !el.hidden && el.textContent.includes('بازیابی انجام نشد');
        }, { timeout: 20000 });
      } catch (e) {
        throw new Error(`expected honest in-dialog error never appeared: ${e.message} | diag=${JSON.stringify(await diag(page, navs, errors))}`);
      }
      await sleep(1200);
      const path = new URL(page.url()).pathname;
      if (path !== '/aop-entry.html') throw new Error(`unexpected navigation to ${path} (silent bounce)`);
      const dialogOpen = await page.evaluate(() => {
        const d = document.querySelector('#returningLogin');
        return !!d && typeof d.open === 'boolean' ? d.open : false;
      });
      if (!dialogOpen) throw new Error('dialog closed despite failed restore');
      console.log(`PASS scenario ${scenario}: honest in-dialog error, no redirect, no silent bounce`);
    }

    await page.close();
  } finally {
    await browser.close();
    staticServer.close();
    mockServer.close();
  }
}

await testScenario('onboarded');
await testScenario('null');
console.log('PASS returning-login browser e2e (both scenarios)');
