/* Browser-level checks for the AOP onboarding paths and real final-video playback.
 * Run with Playwright + Chromium; if unavailable this reports SKIP.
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
    const type = MIME[extname(absolute)] || 'application/octet-stream';
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
      if (start >= body.length || end < start) {
        res.writeHead(416, { 'Content-Range': `bytes */${body.length}` }).end();
        return;
      }
      const chunk = body.subarray(start, end + 1);
      res.writeHead(206, {
        'Content-Type': type, 'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${body.length}`,
        'Content-Length': chunk.length, 'Cache-Control': 'no-store',
      });
      res.end(chunk);
      return;
    }
    res.writeHead(200, {
      'Content-Type': type, 'Accept-Ranges': 'bytes',
      'Content-Length': body.length, 'Cache-Control': 'no-store',
    });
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
async function newPage(viewport = { width: 390, height: 844 }, onboardingSeed = null) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce', bypassCSP: true });
  await context.addInitScript((seed) => {
    try {
      if (location.pathname.endsWith('/aop-entry.html')) {
        localStorage.removeItem('aop_onboarding_v1');
        localStorage.removeItem('aop.state.v1');
        localStorage.removeItem('aop.profile');
        if (seed) localStorage.setItem('aop_onboarding_v1', JSON.stringify(seed));
      }
      sessionStorage.setItem('aop.fullscreen.passed.v1', '1');
    } catch {}
  }, onboardingSeed);
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  return { context, page };
}
async function waitScreen(page, screen) {
  await page.waitForSelector(`.screen.active[data-screen="${screen}"]`, { timeout: 12000 });
}
async function waitForApp(page) {
  try {
    /* PR #235: بعد از پایان ویدئو کاربر عمداً اول به «ظاهر سیستم» می‌رود
       (aop-entry.html:2446-2456) و آن صفحه بعد از تأیید به index.html می‌رود.
       پس هر دو مقصد «خروج از صفحهٔ ورود»اند؛ توقف روی aop-entry همان باگِ
       قدیمی است که این تابع می‌گرفت. */
    await page.waitForFunction(() => /\/(index|aop-appearance)\.html$/.test(location.pathname), null, { timeout: 8000 });
  } catch (error) {
    const state = await page.evaluate(() => ({
      href: location.href,
      active: document.querySelector('.screen.active')?.dataset.screen || null,
      doneError: document.querySelector('#doneSaveError')?.textContent || '',
      videoStatus: document.querySelector('#doneVideoStatus')?.textContent || '',
      onboarding: localStorage.getItem('aop_onboarding_v1'),
      appState: localStorage.getItem('aop.state.v1'),
    })).catch(() => null);
    console.error('entry completion diagnostic:', JSON.stringify(state));
    throw error;
  }
  const onAppearance = await page.evaluate(() => /\/aop-appearance\.html$/.test(location.pathname));
  if (onAppearance) {
    await page.waitForSelector('#apgGo', { state: 'visible', timeout: 8000 });
    await page.click('#apgGo');
    await page.waitForFunction(() => /\/index\.html$/.test(location.pathname), null, { timeout: 12000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('aop.appearance.onboarded.v1')), '1',
      'ورود از صفحهٔ ظاهر باید آن را «دیده‌شده» علامت بزند تا در ورود بعدی تکرار نشود');
  }
}
async function finishVideo(page, { seekToEnd = false } = {}) {
  await waitScreen(page, 'done');
  /* سقفِ ۱۵ ثانیه در CI کافی نبود (رانِ #252: `page.waitForFunction: Timeout 15000ms
     exceeded` در همین سطر، درحالی‌که همان تست در سندباکس با همان فایلِ ۲٫۹MB ویدئو
     سبز است). علتِ قطعی هنوز دستِ من نیست — لاگ CI قابل دانلود نیست — پس دو کار
     می‌کنیم: (۱) سقف به ۴۵ ثانیه، که برای decode+play یک ویدئوی محلی روی رانِ
     دو‌هسته‌ای واقع‌بینانه است؛ (۲) در صورت شکست، حالتِ واقعیِ عنصر را چاپ می‌کنیم
     تا در annotationِ قدم («tail -n 25») خوانده شود: error کدک، readyState،
     visibilityState، و خطاهای صفحه. ادعای جدیدی ساخته نمی‌شود؛ فقط عددِ سقف و
     تشخیص. */
  try {
    await page.waitForFunction(() => {
      const video = document.querySelector('#onboardingVideo');
      return video && video.videoWidth > 0 && video.readyState >= 2
        && !video.paused && video.currentTime > 0.15 && Number.isFinite(video.duration);
    }, null, { timeout: 45000 });
  } catch (error) {
    const diag = await page.evaluate(() => {
      const v = document.querySelector('#onboardingVideo');
      const src = (el) => (el ? new URL(el.src || el.currentSrc || location.href).pathname : null);
      return {
        activeScreen: document.querySelector('.screen.active')?.dataset.screen || null,
        hasVideo: !!v, src: src(v), currentSrc: v?.currentSrc || null,
        codecError: v?.error ? `${v.error.name}/code=${v.error.code}` : null,
        networkState: v?.networkState, readyState: v?.readyState, videoWidth: v?.videoWidth,
        paused: v?.paused, muted: v?.muted, currentTime: Math.round((v?.currentTime || 0) * 100) / 100,
        duration: v?.duration ?? null, buffered: v ? v.buffered.length : 0,
        visibility: document.visibilityState, hidden: document.hidden,
        pageErrors: (window.__pageErrors || []).slice(0, 3),
      };
    }).catch((e) => ({ diagFailed: String(e).slice(0, 80) }));
    console.error('onboarding video diagnostic:', JSON.stringify(diag), 'pageErrors=' + JSON.stringify(pageErrors.slice(0, 3)));
    throw error;
  }

  const playing = await page.evaluate(() => {
    const video = document.querySelector('#onboardingVideo');
    return {
      active: document.querySelector('.screen.active')?.dataset.screen,
      src: new URL(video.currentSrc).pathname,
      width: video.videoWidth,
      height: video.videoHeight,
      duration: video.duration,
      currentTime: video.currentTime,
      paused: video.paused,
      continueDisabled: document.querySelector('#btnContinueAfterVideo').disabled,
      scale: window.visualViewport?.scale ?? 1,
    };
  });
  assert.equal(playing.active, 'done');
  assert.ok(playing.src.endsWith('/VID_20261201_113305_613.mp4'), `unexpected video source: ${playing.src}`);
  assert.equal(playing.width, 1024, 'the embedded video should decode real video frames');
  assert.equal(playing.height, 576);
  assert.ok(playing.duration > 8, `unexpected video duration: ${playing.duration}`);
  assert.ok(playing.currentTime > 0.15, 'the final video must actually advance');
  assert.equal(playing.paused, false);
  assert.equal(playing.continueDisabled, true, 'entry stays disabled until playback ends');

  await page.waitForTimeout(350);
  const stillPlaying = await page.evaluate(() => ({
    active: document.querySelector('.screen.active')?.dataset.screen,
    currentTime: document.querySelector('#onboardingVideo').currentTime,
    continueDisabled: document.querySelector('#btnContinueAfterVideo').disabled,
  }));
  assert.equal(stillPlaying.active, 'done', 'the flow must not silently move to the app');
  assert.ok(stillPlaying.currentTime > playing.currentTime, 'the movie is playing rather than frozen on a poster');
  assert.equal(stillPlaying.continueDisabled, true);

  if (seekToEnd) {
    await page.evaluate(() => {
      const video = document.querySelector('#onboardingVideo');
      video.currentTime = Math.max(0, video.duration - 0.25);
    });
  }
  await page.waitForFunction(() => document.querySelector('#onboardingVideo')?.ended, null, { timeout: 15000 });
  /* مشخصات جدید: بعد از «پایان» بدون هیچ دکمه/متنی، با سایهٔ ریز وارد برنامه می‌شویم (auto-enter). */
  await waitForApp(page);
}

try {
  // A previously saved result/calc step must resume on a real screen without
  // restoring the deleted estimate page.
  {
    const legacyState = {
      gender: 'female', age: 27, height: 165, weight: 65.5, activity: 'light',
      goal: 'maintain', step: 'result', optionalStarted: false,
    };
    const { context, page } = await newPage({ width: 390, height: 844 }, legacyState);
    await page.goto(`${base}/aop-entry.html`, { waitUntil: 'domcontentloaded' });
    await waitScreen(page, 'welcome');
    assert.equal(await page.locator('#btnResume').isVisible(), true, 'legacy state should offer a safe resume');
    await page.click('#btnResume');
    await waitScreen(page, 'done');
    assert.equal(await page.locator('.screen[data-screen="result"],.screen[data-screen="calc"]').count(), 0);
    await context.close();
  }

  // Weight-neutral core path: result/calc screens are gone. The optional path
  // can be skipped, but the final video must play before explicit app entry.
  {
    const { context, page } = await newPage();
    await page.goto(`${base}/aop-entry.html`, { waitUntil: 'domcontentloaded' });
    await waitScreen(page, 'welcome');
    assert.equal(await page.locator('.screen[data-screen="result"],.screen[data-screen="calc"]').count(), 0);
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
    const neutralProgress = await page.locator('#progress').evaluate((el) => ({
      max: el.getAttribute('aria-valuemax'), now: el.getAttribute('aria-valuenow'),
    }));
    assert.equal(neutralProgress.max, '7', 'the neutral route includes six required answers and the account step');
    const goalChart = await page.locator('#pathSvg').evaluate((svg) => ({
      title: svg.querySelector('title')?.textContent || '',
      description: svg.querySelector('desc')?.textContent || '',
      path: svg.querySelector('.path-line')?.getAttribute('d') || '',
      hasFill: !!svg.querySelector('.path-area'),
    }));
    assert.equal(goalChart.title, 'پیش‌نمایش روند وزن');
    assert.match(goalChart.description, /حفظ وزن/);
    assert.ok(goalChart.path && goalChart.hasFill, 'the selected goal draws an accessible line and trend area');
    await page.click('#nextGoal');
    await waitScreen(page, 'optional-gate');
    await page.click('#btnContinueOptional');
    await waitScreen(page, 'diet');
    const optionalProgress = await page.locator('#progress').evaluate((el) => ({
      max: el.getAttribute('aria-valuemax'), now: el.getAttribute('aria-valuenow'),
    }));
    assert.equal(optionalProgress.max, '13', 'optional questions extend the route without an estimate page');
    assert.equal(optionalProgress.now, '7');
    await page.click('#btnSkip');
    /* سیاست فعلی: رد کردن اختیاری‌ها نباید صفحهٔ حساب (الزامی) را دور بزند. */
    await waitScreen(page, 'name');
    const accountGate = await page.evaluate(() => ({
      nameField: !!document.querySelector('#fName'),
      phoneType: document.querySelector('#fPhone')?.type || '',
      hasResult: !!document.querySelector('[data-screen="result"]'),
      onboarding: JSON.parse(localStorage.getItem('aop_onboarding_v1') || 'null'),
    }));
    assert.equal(accountGate.nameField, true, 'the account screen asks for a name');
    assert.equal(accountGate.phoneType, 'tel', 'the account screen asks for a phone');
    assert.equal(accountGate.hasResult, false);
    assert.equal(accountGate.onboarding?.goal, 'maintain');
    assert.equal(accountGate.onboarding?.optionalStarted, false, 'skipping optional setup clears its route flag');
    await page.fill('#fName', 'سارا');
    await page.fill('#fPhone', '09123456789');
    await page.click('#btnFinishOnboarding');
    await waitScreen(page, 'done');
    const preVideo = await page.evaluate(() => ({
      hasResult: !!document.querySelector('[data-screen="result"]'),
      onboarding: JSON.parse(localStorage.getItem('aop_onboarding_v1') || 'null'),
    }));
    assert.equal(preVideo.hasResult, false);
    assert.equal(preVideo.onboarding?.goal, 'maintain');
    assert.equal(preVideo.onboarding?.optionalStarted, false, 'skipping optional setup clears its route flag');

    await finishVideo(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => /\/index\.html$/.test(location.pathname), null, { timeout: 8000 });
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

  // The required-to-optional interstitial also offers the direct account route.
  {
    const { context, page } = await newPage();
    await page.goto(`${base}/aop-entry.html#step=goal&demo=1`, { waitUntil: 'domcontentloaded' });
    await waitScreen(page, 'goal');
    await page.click('#nextGoal');
    await waitScreen(page, 'optional-gate');
    await page.click('#btnCreateAccountNow');
    await waitScreen(page, 'name');
    const state = await page.evaluate(() => JSON.parse(localStorage.getItem('aop_onboarding_v1') || 'null'));
    assert.equal(state?.optionalStarted, false, 'direct account creation bypasses optional setup');
    await context.close();
  }

  // Weight-loss path still includes pace/target, then optional profile answers
  // and name are transferred only after the final clip ends.
  {
    const { context, page } = await newPage();
    await page.goto(`${base}/aop-entry.html#step=target&demo=1`, { waitUntil: 'domcontentloaded' });
    await waitScreen(page, 'target');
    const coreProgress = await page.locator('#progress').evaluate((el) => el.getAttribute('aria-valuemax'));
    assert.equal(coreProgress, '9', 'the weighted route also includes pace, target, and the account step');
    await page.click('#nextTarget');
    await waitScreen(page, 'optional-gate');
    await page.click('#btnContinueOptional');
    await waitScreen(page, 'diet');
    const optionalProgress = await page.locator('#progress').evaluate((el) => ({
      max: el.getAttribute('aria-valuemax'), now: el.getAttribute('aria-valuenow'),
    }));
    assert.equal(optionalProgress.max, '15');
    assert.equal(optionalProgress.now, '9');
    await page.click('#dietGrid .opt[data-v="keto"]');
    await page.click('#nextDiet');
    for (const screen of ['work', 'mind', 'rest', 'habits', 'social']) {
      await waitScreen(page, screen);
      await page.click('#btnSkip');
    }
    await waitScreen(page, 'name');
    await page.fill('#fName', 'مینا');
    /* سیاست «ورود فقط با حساب»: شمارهٔ موبایل هم در صفحهٔ حساب الزامی است. */
    assert.equal(await page.locator('#fPhone').count(), 1, 'the account screen has a phone field');
    await page.fill('#fPhone', '09123456789');
    const pending = await page.evaluate(() => JSON.parse(localStorage.getItem('aop_onboarding_v1') || 'null'));
    assert.equal(pending?.firstName, 'مینا');
    assert.equal(pending?.diet, 'keto');
    assert.equal(pending?.optionalStarted, true);

    await page.click('#btnFinishOnboarding');
    await finishVideo(page, { seekToEnd: true });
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
  console.log('onboarding flow: PASS — result removed, optional answers preserved, real final video gated, and state transfer verified');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
