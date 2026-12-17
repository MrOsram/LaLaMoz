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
async function open(screen = 'optional-gate', viewport = { width: 390, height: 844 }, options = {}) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce', bypassCSP: true });
  await context.addInitScript(() => {
    localStorage.removeItem('aop_onboarding_v1');
    sessionStorage.setItem('aop.fullscreen.passed.v1', '1');
    window.__nextReactionListenerCount = 0;
    const add = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, listener, config) {
      if (this?.id === 'nextReaction' && type === 'click') window.__nextReactionListenerCount += 1;
      return add.call(this, type, listener, config);
    };
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  if (options.failMesh) {
    await page.route('**/assets/games/fruit-ninja-replica/web-meshes.json', (route) => route.abort());
  }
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
      assert.equal(await page.evaluate(() => window.__nextReactionListenerCount), 1,
        'the reaction continue action must be registered exactly once');
      await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-screen="game-reaction"] .mini-game'), '::before')
        .backgroundImage.includes('onboarding-ancient-gate.svg'));
      const fruitRenderer = await page.evaluate(() => ({
        images: document.querySelectorAll('#reactionArena img').length,
        canvas: !!document.querySelector('#bladeCanvas'),
      }));
      assert.equal(fruitRenderer.images, 0, 'the fruit is drawn procedurally, without any watermelon image');
      assert.equal(fruitRenderer.canvas, true, 'fruit, halves, blade trail, and juice are rendered on canvas');
      await capture(page, 'reaction');
      await page.waitForFunction(() => window.__fruitNinjaMeshLoaded === true, { timeout: 8000 });
      await page.locator('#reactionStart').click();
      for (let attempt = 0; attempt < 3; attempt++) {
        await page.waitForFunction(() => {
          const target = document.querySelector('#reactionTarget');
          return target && !target.hidden && !target.disabled;
        }, null, { timeout: 5000 });
        if (attempt === 0) await capture(page, 'reaction-ready');
        let fruit = await page.locator('#reactionTarget').boundingBox();
        assert.ok(fruit && fruit.width > 70, 'a whole fruit is launched into the play area');
        if (attempt === 0) {
          await page.waitForTimeout(80);
          const fruitInMotion = await page.locator('#reactionTarget').boundingBox();
          assert.ok(Math.abs(fruitInMotion.y - fruit.y) > 5, 'the fruit follows a live throw arc rather than staying static');
          const meshPixels = await page.locator('#bladeCanvas').evaluate((canvas) => {
            const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
            let visible = 0;
            for (let i = 3; i < data.length; i += 16) if (data[i] > 0) visible++;
            return visible;
          });
          assert.ok(meshPixels > 20, 'the copied Blender mesh is rendered into the gameplay canvas');
          await page.mouse.click(fruitInMotion.x + fruitInMotion.width / 2, fruitInMotion.y + fruitInMotion.height / 2);
          assert.equal(await page.locator('#reactionTarget').evaluate((node) => node.classList.contains('is-sliced')), false, 'a tap alone does not count as a fruit slice');
          fruit = await page.locator('#reactionTarget').boundingBox();
        }
        const y = fruit.y + fruit.height * 0.54;
        await page.mouse.move(fruit.x - 18, y);
        await page.mouse.down();
        await page.mouse.move(fruit.x + fruit.width + 18, y - 8, { steps: 2 });
        await page.mouse.up();
        await page.waitForFunction(() => document.querySelector('#reactionTarget')?.classList.contains('is-sliced'), null, { timeout: 2500 });
        if (attempt === 0 && shotDir) await page.screenshot({ path: join(shotDir, 'reaction-sliced.png'), fullPage: true });
      }
      await page.waitForFunction(() => !document.querySelector('#nextReaction').disabled, { timeout: 6000 });
      assert.match(await page.locator('#reactionBest').textContent(), /میلی‌ثانیه/);
      const reactionResult = await page.evaluate(() => JSON.parse(localStorage.getItem('aop_onboarding_v1') || '{}').miniGameResults?.reaction);
      assert.equal(reactionResult?.attempts, 3);
      assert.equal(reactionResult?.hits, 3, 'a swipe through the moving fruit, not a tap, scores a slice');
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

  // The game remains playable when the optional 3D mesh request fails or is blocked.
  {
    const { context, page } = await open('game-reaction', { width: 390, height: 844 }, { failMesh: true });
    try {
      await page.waitForFunction(() => window.__fruitNinjaMeshFallback === true, null, { timeout: 8000 });
      await page.locator('#reactionStart').click();
      const target = page.locator('#reactionTarget');
      for (let attempt = 0; attempt < 3; attempt++) {
        await page.waitForFunction(() => {
          const item = document.querySelector('#reactionTarget');
          return item && !item.hidden && !item.disabled;
        }, null, { timeout: 5000 });
        if (attempt === 0) {
          const painted = await page.evaluate(() => {
            const canvas = document.querySelector('#bladeCanvas');
            const context = canvas?.getContext('2d');
            if (!context || !canvas.width || !canvas.height) return 0;
            const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
            let count = 0;
            for (let i = 3; i < data.length; i += 64) if (data[i] > 8) count += 1;
            return count;
          });
          assert.ok(painted > 18, 'fallback renderer must paint a visible fruit before the swipe');
        }
        const rect = await target.boundingBox();
        assert.ok(rect && rect.width > 0 && rect.height > 0, 'fallback fruit keeps a real swipe hit area');
        const y = rect.y + rect.height * 0.52;
        await page.mouse.move(rect.x - 14, y, { steps: 2 });
        await page.mouse.down();
        await page.mouse.move(rect.x + rect.width + 14, y - 8, { steps: 2 });
        await page.mouse.up();
        await page.waitForFunction(() => document.querySelector('#reactionTarget')?.classList.contains('is-sliced'),
          null, { timeout: 2500 });
      }
      await page.waitForFunction(() => !document.querySelector('#nextReaction').disabled, null, { timeout: 8000 });
      const result = await page.evaluate(() => JSON.parse(localStorage.getItem('aop_onboarding_v1') || '{}').miniGameResults?.reaction);
      assert.equal(result?.attempts, 3);
      assert.equal(result?.hits, 3, 'fallback watermelon halves must slice on pointer swipes');
    } finally { await context.close(); }
  }

  // Ancient-Iran onboarding illustrations are served locally and load without external requests.
  {
    const { context, page } = await open('welcome');
    try {
      await page.waitForFunction(() => {
        const image = document.querySelector('.welcome-art');
        return image?.complete && image.naturalWidth > 0;
      }, null, { timeout: 5000 });
      const statuses = await page.evaluate(async () => {
        const paths = [
          './assets/images/onboarding-ancient-persepolis.svg?v=1',
          './assets/images/onboarding-ancient-gate.svg?v=1',
          './assets/images/onboarding-ancient-sunrise.svg?v=1',
        ];
        return Promise.all(paths.map(async (path) => (await fetch(path)).status));
      });
      assert.deepEqual(statuses, [200, 200, 200], 'all ancient-Iran onboarding art stays first-party and available');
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
  console.log('entry assessments: PASS — mandatory route, math scoring, three Simon rounds, three reaction trials with copied Blender mesh rendering, saved results, optional-detail skip, mobile controls, and no page errors');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
