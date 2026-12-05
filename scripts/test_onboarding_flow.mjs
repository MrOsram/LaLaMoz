/* Browser-level checks for the 4A onboarding paths.
 * Run with Playwright + Chromium; if they are unavailable this reports SKIP.
 * In the shared QA sandbox: NODE_PATH=/tmp/lalamoz-test-tools/node_modules
 * CHROME_PATH=/tmp/chromium LD_LIBRARY_PATH=/tmp/al2023/lib node this-file.mjs */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = normalize(join(fileURLToPath(new URL('.', import.meta.url)), '..'));
const require = createRequire(import.meta.url);
let playwright = null;
for (const name of ['playwright', 'playwright-core']) {
  try { playwright = require(name); break; } catch {}
}
if (!playwright?.chromium) {
  console.log('onboarding flow: SKIPPED (install Playwright and provide Chromium)');
  process.exit(0);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.mp4': 'video/mp4',
};
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    const relative = pathname === '/' ? '/index.html' : pathname;
    const absolute = normalize(join(ROOT, relative));
    if (!absolute.startsWith(`${ROOT}${sep}`) && absolute !== ROOT) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const body = await readFile(absolute);
    res.writeHead(200, { 'Content-Type': MIME[extname(absolute)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await playwright.chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  });
} catch (error) {
  await new Promise((resolve) => server.close(resolve));
  console.log(`onboarding flow: SKIPPED (Chromium could not launch: ${String(error).split('\n')[0]})`);
  process.exit(0);
}

const pageErrors = [];
async function newPage(viewport = { width: 390, height: 844 }) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    try {
      if (location.pathname.endsWith('/aop-entry.html')) {
        localStorage.removeItem('aop_onboarding_v1');
        localStorage.removeItem('aop.state.v1');
        localStorage.removeItem('aop.profile');
      }
      sessionStorage.setItem('aop.fullscreen.passed.v1', '1');
    } catch {}
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  return { context, page };
}
async function waitScreen(page, screen) {
  await page.waitForSelector(`.screen.active[data-screen="${screen}"]`, { timeout: 12000 });
}
async function waitForApp(page) {
  try {
    await page.waitForFunction(() => /\/index\.html$/.test(location.pathname), { timeout: 8000 });
  } catch (error) {
    const state = await page.evaluate(() => ({
      href: location.href,
      active: document.querySelector('.screen.active')?.dataset.screen || null,
      resultError: document.querySelector('#entrySaveError')?.textContent || '',
      nameError: document.querySelector('#nameSaveError')?.textContent || '',
      onboarding: localStorage.getItem('aop_onboarding_v1'),
      appState: localStorage.getItem('aop.state.v1'),
    })).catch(() => null);
    console.error('entry completion diagnostic:', JSON.stringify(state));
    throw error;
  }
}

try {
  // Complete the required path with a weight-neutral goal and enter directly
  // without visiting any optional screen or providing a display name.
  {
    const { context, page } = await newPage();
    await page.goto(`${base}/aop-entry.html`, { waitUntil: 'domcontentloaded' });
    await waitScreen(page, 'welcome');
    await page.click('#btnStart');
    await waitScreen(page, 'gender');
    await page.click('.gender-card[data-gender="female"]');
    await page.click('#nextGender');
    await waitScreen(page, 'age');
    await page.click('#nextAge');
    await waitScreen(page, 'height');
    await page.click('#nextHeight');
    await waitScreen(page, 'weight');
    await page.click('#nextWeight');
    await page.waitForSelector('#bodyConfirm:not([hidden])', { timeout: 5000 });
    await page.check('#bodyConfirmChk');
    await page.click('#nextWeight');
    await waitScreen(page, 'activity');
    await page.click('#activityGrid .opt[data-v="light"]');
    await page.click('#nextActivity');
    await waitScreen(page, 'goal');
    await page.click('#goalList .goal-card[data-goal="maintain"]');
    const neutralProgress = await page.locator('#progress').evaluate((el) => ({ max: el.getAttribute('aria-valuemax'), now: el.getAttribute('aria-valuenow') }));
    assert.equal(neutralProgress.max, '7', 'neutral goals should omit pace and target from the active route');
    await page.click('#nextGoal');
    await waitScreen(page, 'result');

    const beforeEntry = await page.evaluate(() => ({
      active: document.querySelector('.screen.active')?.dataset.screen,
      counter: document.querySelector('#stepCount')?.textContent,
      progressMax: document.querySelector('#progress')?.getAttribute('aria-valuemax'),
      calories: document.querySelector('#resultCal')?.textContent,
      name: document.querySelector('#fName')?.value,
      hasPhoneField: !!document.querySelector('#phoneIn'),
      onboarding: JSON.parse(localStorage.getItem('aop_onboarding_v1') || 'null'),
    }));
    assert.equal(beforeEntry.active, 'result');
    assert.equal(beforeEntry.progressMax, '7');
    assert.match(beforeEntry.counter, /۷ از ۷/);
    assert.notEqual(beforeEntry.calories, '—', 'result must render compute() values');
    assert.equal(beforeEntry.name, '', 'name belongs to the optional path and remains blank by default');
    assert.equal(beforeEntry.hasPhoneField, false);
    assert.equal(beforeEntry.onboarding?.goal, 'maintain');
    assert.equal(beforeEntry.onboarding?.optionalStarted, false);

    await page.click('#btnEnterApp');
    await waitForApp(page);
    const saved = await page.evaluate(() => ({
      state: JSON.parse(localStorage.getItem('aop.state.v1') || 'null'),
      onboarding: localStorage.getItem('aop_onboarding_v1'),
    }));
    assert.equal(saved.state?.settings?.onboarded, true);
    assert.equal(saved.state?.profile?.body?.goal, 'maintain');
    assert.equal(saved.state?.profile?.body?.plan?.cal, saved.state?.settings?.kcalTarget);
    assert.equal(saved.state?.profile?.phone, undefined, 'a new flow must not create a phone field');
    assert.equal(saved.onboarding, null, 'temporary onboarding data is removed only after successful transfer');
    await context.close();
  }

  // The result precedes personalization; optional answers and the optional
  // display name are merged into aop.state.v1 only on final entry.
  {
    const { context, page } = await newPage();
    await page.goto(`${base}/aop-entry.html#step=result&demo=1`, { waitUntil: 'domcontentloaded' });
    await waitScreen(page, 'result');
    const initial = await page.evaluate(() => ({
      progressMax: document.querySelector('#progress')?.getAttribute('aria-valuemax'),
      calories: document.querySelector('#resultCal')?.textContent,
      onboarding: JSON.parse(localStorage.getItem('aop_onboarding_v1') || 'null'),
    }));
    assert.equal(initial.progressMax, '9', 'weight-changing goals include pace and target');
    assert.notEqual(initial.calories, '—');
    assert.equal(initial.onboarding?.optionalStarted, false);

    await page.click('#btnPersonalize');
    await waitScreen(page, 'diet');
    const optionalProgress = await page.locator('#progress').evaluate((el) => ({ max: el.getAttribute('aria-valuemax'), now: el.getAttribute('aria-valuenow') }));
    assert.equal(optionalProgress.max, '16', 'personalization should extend the active path');
    assert.equal(optionalProgress.now, '10');
    await page.click('#dietGrid .opt[data-v="keto"]');
    await page.click('#nextDiet');
    for (const screen of ['work', 'mind', 'rest', 'habits', 'social']) {
      await waitScreen(page, screen);
      await page.click('#btnSkip');
    }
    await waitScreen(page, 'name');
    await page.fill('#fName', 'مینا');
    const pending = await page.evaluate(() => JSON.parse(localStorage.getItem('aop_onboarding_v1') || 'null'));
    assert.equal(pending?.firstName, 'مینا');
    assert.equal(pending?.diet, 'keto');
    assert.equal(pending?.optionalStarted, true);
    assert.equal(await page.locator('#phoneIn').count(), 0);

    await page.click('#btnFinishOnboarding');
    await waitForApp(page);
    const saved = await page.evaluate(() => ({
      state: JSON.parse(localStorage.getItem('aop.state.v1') || 'null'),
      onboarding: localStorage.getItem('aop_onboarding_v1'),
    }));
    assert.equal(saved.state?.settings?.onboarded, true);
    assert.equal(saved.state?.profile?.name, 'مینا');
    assert.equal(saved.state?.profile?.body?.diet, 'keto');
    assert.equal(saved.state?.profile?.body?.plan?.cal, saved.state?.settings?.kcalTarget);
    assert.ok(saved.state?.memory?.preferences?.some((item) => item.includes('کتوژنیک')));
    assert.equal(saved.onboarding, null);
    await context.close();
  }

  assert.deepEqual(pageErrors, [], `browser errors: ${pageErrors.join(' | ')}`);
  console.log('onboarding flow: PASS — result-first, neutral/weight routes, direct entry, optional answers, and state transfer');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
