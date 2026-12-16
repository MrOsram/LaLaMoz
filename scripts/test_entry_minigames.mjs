/* Browser regression for mandatory onboarding assessment mini-games.
 * Run with: scripts/with-local-chromium.sh node scripts/test_entry_minigames.mjs
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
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
  console.log('entry mini-games: SKIPPED (install Playwright and provide local Chromium)');
  process.exit(0);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.mp4': 'video/mp4',
};
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    const relative = pathname === '/' ? '/index.html' : pathname;
    const absolute = normalize(join(ROOT, relative));
    if (!absolute.startsWith(`${ROOT}${sep}`) && absolute !== ROOT) { res.writeHead(403).end('forbidden'); return; }
    const body = await readFile(absolute);
    res.writeHead(200, { 'Content-Type': MIME[extname(absolute)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch { res.writeHead(404).end('not found'); }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await playwright.chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
} catch (error) {
  await new Promise((resolve) => server.close(resolve));
  console.log(`entry mini-games: SKIPPED (Chromium could not launch: ${String(error).split('\n')[0]})`);
  process.exit(0);
}
const pageErrors = [];
const shotDir = process.env.ENTRY_MINIGAME_SHOTS ? join(ROOT, '.tmp-shots', 'onboarding-mini-games') : null;
if (shotDir) await mkdir(shotDir, { recursive: true });
async function capture(page, name) {
  if (!shotDir) return;
  await page.waitForTimeout(460); // allow the onboarding step transition to settle
  await page.screenshot({ path: join(shotDir, `${name}.png`), fullPage: true });
}
async function open(screen = 'optional-gate', viewport = { width: 390, height: 844 }) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce', bypassCSP: true });
  await context.addInitScript(() => {
    localStorage.removeItem('aop_onboarding_v1');
    sessionStorage.setItem('aop.fullscreen.passed.v1', '1');
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(`${base}/aop-entry.html#step=${screen}&demo=1`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector(`.screen.active[data-screen="${screen}"]`, { timeout: 12000 });
  return { context, page };
}

try {
  // Main onboarding answers lead directly to mandatory assessments; only
  // additional personalization/account creation remains optional afterward.
  {
    const { context, page } = await open('goal');
    try {
      await page.locator('#nextGoal').click();
      await page.waitForSelector('.screen.active[data-screen="game-math"]');
      assert.equal(await page.locator('#btnSkip').isVisible(), false, 'required assessment cannot be skipped');
      await capture(page, 'math');
      await page.locator('.math-answer[data-answer="36"]').click();
      assert.match(await page.locator('#mathStatus').textContent(), /دیگه/);
      await page.locator('.math-answer[data-answer="42"]').click();
      assert.equal(await page.locator('#nextMath').isEnabled(), true);
      assert.equal(await page.locator('.math-answer[data-answer="42"]').getAttribute('aria-pressed'), 'true');
      assert.ok(Number((await page.locator('#mathScore').textContent()).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))) > 0);

      await page.locator('#nextMath').click();
      await page.waitForSelector('.screen.active[data-screen="game-memory"]');
      await capture(page, 'memory');
      await page.evaluate(() => {
        window.__memoryFlashes = [];
        const board = document.querySelector('#memoryBoard');
        const observer = new MutationObserver((records) => {
          for (const record of records) {
            if (record.attributeName !== 'class' || (record.oldValue || '').includes('active')) continue;
            if (record.target.classList.contains('active')) window.__memoryFlashes.push(Number(record.target.dataset.pad));
          }
        });
        observer.observe(board, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
      });
      await page.locator('#memoryStart').click();
      for (let round = 1; round <= 3; round++) {
        await page.waitForFunction((expected) => {
          const pads = [...document.querySelectorAll('#memoryBoard .memory-pad')];
          return pads.length === 4 && pads.every((pad) => !pad.disabled)
            && Number((document.querySelector('#memoryRound')?.textContent || '').split('/')[0].replace(/[^0-9۰-۹]/g, '').replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))) === expected;
        }, round, { timeout: 8000 });
        const sequence = await page.evaluate((length) => window.__memoryFlashes.slice(-length), round);
        assert.equal(sequence.length, round, `Simon sequence should contain ${round} color(s)`);
        for (const color of sequence) await page.locator(`#memoryBoard .memory-pad[data-pad="${color}"]`).click();
      }
      await page.waitForFunction(() => !document.querySelector('#nextMemory').disabled, { timeout: 5000 });
      await page.locator('#nextMemory').click();
      await page.waitForSelector('.screen.active[data-screen="game-reaction"]');
      await capture(page, 'reaction');
      await page.locator('#reactionStart').click();
      for (let attempt = 0; attempt < 3; attempt++) {
        await page.waitForFunction(() => {
          const target = document.querySelector('#reactionTarget');
          return target && !target.hidden && !target.disabled;
        }, null, { timeout: 5000 });
        if (attempt === 0) await capture(page, 'reaction-ready');
        await page.locator('#reactionTarget').click();
      }
      await page.waitForFunction(() => !document.querySelector('#nextReaction').disabled, { timeout: 5000 });
      assert.match(await page.locator('#reactionBest').textContent(), /میلی‌ثانیه/);
      await page.locator('#nextReaction').click();
      await page.waitForSelector('.screen.active[data-screen="game-focus"]');
      await capture(page, 'focus');
      await page.locator('.focus-chip[data-focus="mind"]').click();
      await page.locator('.focus-chip[data-focus="wellbeing"]').click();
      await page.locator('#nextFocus').click();
      await page.waitForSelector('.screen.active[data-screen="optional-gate"]');
      assert.equal(await page.locator('#btnTryMiniGames').count(), 0, 'there is no optional assessment entry point');
      const tested = await page.evaluate(() => JSON.parse(localStorage.getItem('aop_onboarding_v1') || '{}'));
      assert.deepEqual(tested.focusAreas, ['mind', 'wellbeing']);
      assert.ok(['math', 'memory', 'reaction', 'focus'].every((key) => tested.miniGameResults?.[key]), 'all assessment results are saved');
      await page.locator('#btnContinueOptional').click();
      await page.waitForSelector('.screen.active[data-screen="diet"]');
      await page.locator('#btnSkip').click();
      await page.waitForSelector('.screen.active[data-screen="name"]');
      const doneSkipping = await page.evaluate(() => JSON.parse(localStorage.getItem('aop_onboarding_v1') || '{}'));
      assert.equal(doneSkipping.gamesStarted, true, 'skipping only the optional personalization does not undo completed onboarding tests');
    } finally { await context.close(); }
  }

  // Previously saved onboarding state from before the assessment rollout is
  // migrated back into the required test sequence rather than bypassing it.
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', bypassCSP: true });
    try {
      await context.addInitScript(() => {
        localStorage.setItem('aop_onboarding_v1', JSON.stringify({ gender: 'female', goal: 'lose', age: 27, height: 165, weight: 65, step: 'name', optionalStarted: false, miniGameResults: {} }));
        sessionStorage.setItem('aop.fullscreen.passed.v1', '1');
      });
      const page = await context.newPage();
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await page.goto(`${base}/aop-entry.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('.screen.active[data-screen="welcome"]');
      assert.equal(await page.locator('#btnResume').isVisible(), true, 'saved onboarding can resume');
      await page.locator('#btnResume').click();
      await page.waitForSelector('.screen.active[data-screen="game-math"]');
    } finally { await context.close(); }
  }

  // No assessment can be skipped through the global skip control or keyboard tab order.
  {
    for (const screen of ['game-math', 'game-memory', 'game-reaction', 'game-focus']) {
      const { context, page } = await open(screen);
      try {
        assert.equal(await page.locator('#btnSkip').isVisible(), false, `${screen} has no skip action`);
        assert.equal(await page.locator('#btnSkip').getAttribute('aria-hidden'), 'true');
        assert.equal(await page.locator('#btnSkip').evaluate((button) => button.tabIndex), -1);
      } finally { await context.close(); }
    }
  }

  for (const viewport of [{ width: 320, height: 568 }, { width: 844, height: 390 }]) {
    for (const [screen, selector, expectedCount] of [
      ['game-math', '.math-answer', 4], ['game-memory', '.memory-pad', 4],
      ['game-reaction', '#reactionStart', 1], ['game-focus', '.focus-chip', 6],
    ]) {
      const { context, page } = await open(screen, viewport);
      try {
        await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth
          && document.querySelector('.screen.active')?.scrollWidth <= document.querySelector('.screen.active')?.clientWidth);
        const controls = await page.locator(selector).evaluateAll((items) => items.map((item) => {
          const rect = item.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        }));
        assert.equal(controls.length, expectedCount);
        assert.ok(controls.every((control) => control.width > 0 && control.height >= 44), `${screen} controls remain usable at ${viewport.width}×${viewport.height}`);
        const cta = page.locator({ 'game-math': '#nextMath', 'game-memory': '#nextMemory', 'game-reaction': '#nextReaction', 'game-focus': '#nextFocus' }[screen]);
        await cta.scrollIntoViewIfNeeded();
        assert.equal(await cta.isVisible(), true, `${screen} CTA remains reachable at ${viewport.width}×${viewport.height}`);
      } finally { await context.close(); }
    }
  }

  assert.deepEqual(pageErrors, [], `unexpected onboarding mini-game page errors: ${pageErrors.join(' | ')}`);
  console.log('entry assessments: PASS — mandatory route, math scoring, three Simon rounds, three reaction trials, saved focus areas/results, optional-detail skip, mobile controls, and no page errors');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
