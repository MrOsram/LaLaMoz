/* Rendered layout and hit-testing checks for the AOP entry flow.
 *
 * Run: node scripts/test_entry_layout.mjs
 * Optional: LAYOUT_VIEWPORTS=320x568,844x390 LAYOUT_SCREENS=diet,goal ...
 * Playwright/Chromium are optional in the repository; set NODE_PATH and
 * CHROME_PATH to use an external local install when needed. */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = normalize(join(fileURLToPath(new URL('.', import.meta.url)), '..'));
const DEFAULT_VIEWPORTS = [[320, 568], [390, 844], [430, 932], [768, 1024], [1280, 800], [844, 390]];
const DEFAULT_SCREENS = ['welcome', 'gender', 'age', 'height', 'weight', 'activity', 'goal', 'pace', 'target', 'result', 'diet', 'work', 'mind', 'rest', 'habits', 'social', 'name'];
const NO_CTA = new Set();
const parseViewports = (value) => value
  ? value.split(',').map((item) => {
      const match = item.trim().match(/^(\d+)x(\d+)$/);
      if (!match) throw new Error(`Invalid LAYOUT_VIEWPORTS item: ${item}`);
      return match.slice(1).map(Number);
    })
  : DEFAULT_VIEWPORTS;
const VIEWPORTS = parseViewports(process.env.LAYOUT_VIEWPORTS);
const SCREENS = process.env.LAYOUT_SCREENS
  ? process.env.LAYOUT_SCREENS.split(',').map((item) => item.trim()).filter(Boolean)
  : DEFAULT_SCREENS;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2',
  '.mp4': 'video/mp4', '.webmanifest': 'application/manifest+json',
};

const require = createRequire(import.meta.url);
let playwright = null;
for (const name of ['playwright', 'playwright-core']) {
  try { playwright = require(name); break; } catch {}
}
if (!playwright?.chromium) {
  console.log('entry layout: SKIPPED (install Playwright and provide Chromium to run browser checks)');
  process.exit(0);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    let relative = decodeURIComponent(url.pathname);
    if (relative.endsWith('/')) relative += 'index.html';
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

const launchOptions = {
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
};
let browser;
try {
  browser = await playwright.chromium.launch(launchOptions);
} catch (error) {
  await new Promise((resolve) => server.close(resolve));
  console.log(`entry layout: SKIPPED (Chromium could not launch: ${String(error).split('\n')[0]})`);
  process.exit(0);
}

const failures = [];
const pageErrors = [];
const ctaOverlaps = [];
const smallTargets = [];
const unhittableControls = [];
const horizontalOverflow = [];
const cases = VIEWPORTS.length * SCREENS.length;
const ctaPositions = {};
const CONTROL_SELECTOR = 'button,a,input:not([type="hidden"]),textarea,select,[role="button"],[role="radio"],[role="checkbox"],[role="slider"],[tabindex]:not([tabindex="-1"])';

try {
  for (const [width, height] of VIEWPORTS) {
    // Reduced motion makes this a deterministic final-layout assertion rather
    // than a measurement of the .screen entrance animation mid-flight.
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
    await context.addInitScript(() => sessionStorage.setItem('aop.fullscreen.passed.v1', '1'));
    for (const screen of SCREENS) {
      const page = await context.newPage();
      const label = `${width}x${height} ${screen}`;
      page.on('pageerror', (error) => pageErrors.push(`${label}: ${error.message}`));
      page.on('console', (message) => {
        if (message.type() === 'error' && !message.text().includes('Failed to load resource')) {
          pageErrors.push(`${label}: ${message.text().slice(0, 220)}`);
        }
      });
      try {
        await page.goto(`${base}/aop-entry.html#step=${screen}&demo=1`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction((expected) => document.querySelector('.screen.active')?.dataset.screen === expected, screen, { timeout: 10000 });
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.evaluate(() => document.fonts ? document.fonts.ready : Promise.resolve());
        const result = await page.evaluate(({ viewportWidth, viewportHeight, noCta, controlSelector }) => {
          const box = (element) => {
            if (!element) return null;
            const rect = element.getBoundingClientRect();
            return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
          };
          const describe = (element) => ({
            tag: element?.tagName || '', id: element?.id || '',
            role: element?.getAttribute?.('role') || '',
            className: String(element?.className || ''),
          });
          const visible = (element) => {
            if (!element || element.closest('[hidden],[aria-hidden="true"]')) return false;
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return style.display !== 'none' && style.visibility !== 'hidden'
              && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0;
          };
          const hitAt = (element, x, y) => {
            const hit = document.elementFromPoint(x, y);
            return { ...describe(element), x, y, receivesPointer: !!hit && (hit === element || element.contains(hit)), hit: describe(hit) };
          };
          const active = document.querySelector('.screen.active');
          const screens = document.querySelector('#screens');
          const cta = active?.querySelector('.cta-area') || null;
          const ctaBox = box(cta);
          const ctaCss = cta ? getComputedStyle(cta) : null;
          const controls = [...(active?.querySelectorAll(controlSelector) || [])].filter(visible);
          const size = controls.map((element) => ({ ...describe(element), box: box(element) }))
            .filter((item) => item.box.width < 44 || item.box.height < 44);
          const screenBox = box(screens);
          const centerOf = (rect, clip) => {
            const left = Math.max(rect.left, clip.left);
            const right = Math.min(rect.right, clip.right);
            const top = Math.max(rect.top, clip.top);
            const bottom = Math.min(rect.bottom, clip.bottom);
            return right > left && bottom > top ? { x: (left + right) / 2, y: (top + bottom) / 2 } : null;
          };
          const viewportBox = { left: 0, top: 0, right: viewportWidth, bottom: viewportHeight };
          const activeClip = {
            left: Math.max(viewportBox.left, screenBox?.left ?? 0),
            right: Math.min(viewportBox.right, screenBox?.right ?? 0),
            top: Math.max(viewportBox.top, screenBox?.top ?? 0),
            bottom: Math.min(viewportBox.bottom, screenBox?.bottom ?? 0),
          };
          const unhittable = [];
          for (const element of controls) {
            const rect = box(element);
            const point = centerOf(rect, activeClip);
            if (point) {
              const hit = hitAt(element, point.x, point.y);
              if (!hit.receivesPointer) unhittable.push(hit);
            }
          }
          const overlapTests = [];
          if (ctaBox) {
            for (const element of controls.filter((item) => !cta?.contains(item))) {
              const rect = box(element);
              const intersection = {
                left: Math.max(rect.left, ctaBox.left, activeClip.left),
                right: Math.min(rect.right, ctaBox.right, activeClip.right),
                top: Math.max(rect.top, ctaBox.top, activeClip.top),
                bottom: Math.min(rect.bottom, ctaBox.bottom, activeClip.bottom),
              };
              if (intersection.right - intersection.left <= 1 || intersection.bottom - intersection.top <= 1) continue;
              const insetX = Math.min(2, (intersection.right - intersection.left) / 4);
              const insetY = Math.min(2, (intersection.bottom - intersection.top) / 4);
              const points = [
                [(intersection.left + intersection.right) / 2, (intersection.top + intersection.bottom) / 2],
                [intersection.left + insetX, intersection.top + insetY],
                [intersection.right - insetX, intersection.top + insetY],
                [intersection.left + insetX, intersection.bottom - insetY],
                [intersection.right - insetX, intersection.bottom - insetY],
              ];
              const hits = points.map(([x, y]) => hitAt(element, x, y));
              const blocked = hits.filter((hit) => !hit.receivesPointer);
              if (blocked.length) overlapTests.push({ ...describe(element), intersection, blocked });
            }
          }
          const ctaControls = [...(cta?.querySelectorAll(controlSelector) || [])].filter(visible);
          const ctaHitTests = ctaControls.map((element) => {
            const point = centerOf(box(element), viewportBox);
            return point ? hitAt(element, point.x, point.y) : { ...describe(element), receivesPointer: false, hit: null };
          }).filter((hit) => !hit.receivesPointer);
          const topbarControls = [...document.querySelectorAll('#topbar button,#topbar a,#topbar input,#topbar select')].filter(visible);
          const topbarSmall = topbarControls.map((element) => ({ ...describe(element), box: box(element) }))
            .filter((item) => item.box.width < 44 || item.box.height < 44);
          const topbarUnhittable = topbarControls.flatMap((element) => {
            const point = centerOf(box(element), viewportBox);
            if (!point) return [];
            const hit = hitAt(element, point.x, point.y);
            return hit.receivesPointer ? [] : [hit];
          });
          const documentWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
          const activityGrid = active?.querySelector('#activityGrid') || null;
          const heading = active?.querySelector('.q-head') || null;
          const activityLayout = active?.dataset.screen === 'activity' && activityGrid && heading && cta
            ? (() => {
                const gridStyle = getComputedStyle(activityGrid);
                const actionStyle = getComputedStyle(cta);
                const margin = (value) => Number.parseFloat(value) || 0;
                const gridStart = margin(gridStyle.marginBlockStart);
                const gridEnd = margin(gridStyle.marginBlockEnd);
                const actionStart = margin(actionStyle.marginBlockStart);
                return {
                  gridStart,
                  gridEnd,
                  actionStart,
                  balanced: Math.abs(gridStart - gridEnd) <= 1 && Math.abs(actionStart) <= 1,
                };
              })()
            : null;
          const ctaVisible = noCta || (!!ctaBox && ctaCss.display !== 'none' && ctaCss.visibility !== 'hidden'
            && Number(ctaCss.opacity) > 0 && ctaBox.top >= -1 && ctaBox.bottom <= viewportHeight + 1);
          return {
            activeName: active?.dataset.screen || null,
            activityLayout,
            ctaBox,
            ctaStyle: ctaCss ? { position: ctaCss.position, zIndex: ctaCss.zIndex, pointerEvents: ctaCss.pointerEvents, visibility: ctaCss.visibility } : null,
            ctaPosition: ctaCss?.position || 'none',
            isLong: active?.classList.contains('is-long') || false,
            ctaVisible,
            ctaHitTests,
            small: size,
            topbarSmall,
            unhittable,
            topbarUnhittable,
            overlapTests,
            horizontalOverflow: documentWidth > viewportWidth + 1,
            screenOverflow: Math.max(0, (active?.scrollHeight || 0) - (active?.clientHeight || 0)),
          };
        }, { viewportWidth: width, viewportHeight: height, noCta: NO_CTA.has(screen), controlSelector: CONTROL_SELECTOR });

        const ctaPositionKey = `${result.ctaPosition}${result.isLong ? ' (is-long)' : ''}`;
        ctaPositions[ctaPositionKey] = (ctaPositions[ctaPositionKey] || 0) + 1;
        if (result.activeName !== screen) failures.push(`${label}: active screen was ${result.activeName}`);
        if (screen === 'activity' && !result.activityLayout?.balanced) {
          failures.push(`${label}: activity choices are not vertically centered between the question and footer (${JSON.stringify(result.activityLayout)})`);
        }
        if (!result.ctaVisible) failures.push(`${label}: CTA is missing or outside the viewport (${JSON.stringify(result.ctaBox)})`);
        if (result.small.length || result.topbarSmall.length) smallTargets.push({ label, screen: result.small, topbar: result.topbarSmall });
        if (result.unhittable.length || result.topbarUnhittable.length || result.ctaHitTests.length) {
          unhittableControls.push({ label, screen: result.unhittable, topbar: result.topbarUnhittable, cta: result.ctaHitTests });
        }
        if (result.overlapTests.length) ctaOverlaps.push({ label, controls: result.overlapTests });
        if (result.horizontalOverflow) horizontalOverflow.push(label);
      } catch (error) {
        failures.push(`${label}: ${String(error).split('\n')[0]}`);
      } finally {
        await page.close();
      }
    }
    await context.close();
  }
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

if (smallTargets.length) failures.push(`${smallTargets.length} case(s) have visible interactive targets below 44px`);
if (unhittableControls.length) failures.push(`${unhittableControls.length} case(s) have controls that fail elementFromPoint hit-testing`);
if (ctaOverlaps.length) failures.push(`${ctaOverlaps.length} case(s) have controls obscured where they intersect the CTA`);
if (horizontalOverflow.length) failures.push(`${horizontalOverflow.length} case(s) have horizontal overflow`);

// The core layout assertions are summarized in stdout; detailed failures are
// emitted as JSON so a failing viewport can be reproduced with LAYOUT_* filters.
console.log(`entry layout: ${cases} screen/viewport cases; small targets=${smallTargets.length}; hit-test failures=${unhittableControls.length}; CTA-obscured controls=${ctaOverlaps.length}; horizontal overflow=${horizontalOverflow.length}; page errors=${pageErrors.length}`);
console.log(`computed CTA positions: ${JSON.stringify(ctaPositions)}`);
if (failures.length || pageErrors.length) {
  for (const failure of failures) console.error(`FAIL ${failure}`);
  for (const detail of [...smallTargets, ...unhittableControls, ...ctaOverlaps]) console.error(JSON.stringify(detail));
  for (const error of pageErrors) console.error(`BROWSER ${error}`);
  process.exitCode = 1;
} else {
  console.log('PASS — final layout, 44px targets, and visible control hit-tests are clear.');
}
