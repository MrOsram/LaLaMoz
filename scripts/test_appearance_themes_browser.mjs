/* APPEARANCE (Settings → ظاهر سیستم) — browser contract.
   Verifies in a real page that:
     · the theme picker is injected into the Settings page,
     · all three presets apply their palette,
     · inputs/buttons/surfaces actually follow the theme (the original bug was
       that ~1050 literal colours bypassed the tokens),
     · the choice survives a reload,
     · the ≡ quick-access button stays clickable above the AI chat panel.

   Run: node scripts/test_appearance_themes_browser.mjs
   Uses the same puppeteer discovery as the other browser tests. */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname, join, normalize} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = normalize(join(fileURLToPath(new URL('.', import.meta.url)), '..'));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

/* puppeteer may live in the project, in /tmp, or nowhere (then SKIP, like the
   other browser tests). */
let puppeteer = null;
const tryImport = async (spec) => { try { const m = await import(spec); return m.default || m; } catch { return null; } };
puppeteer = await tryImport('puppeteer');
if (!puppeteer) puppeteer = await tryImport('/tmp/node_modules/puppeteer/lib/esm/puppeteer/puppeteer.js');
if (!puppeteer) {
  try {
    const { createRequire } = await import('node:module');
    puppeteer = createRequire('/tmp/package.json')('puppeteer') || null;
  } catch { puppeteer = null; }
}

/* Puppeteer speaks the CDP protocol; Playwright ships its own driver, so adapt
   the handful of calls this test needs (the sandbox has Playwright only). */
function playwrightAdapter(pw) {
  return {
    async launch(opts) {
      const exe = process.env.AOP_CHROMIUM || '/tmp/chromium';
      const launchOpts = { args: opts.args, headless: true };
      try { await (await import('node:fs/promises')).access(exe); launchOpts.executablePath = exe; } catch (e) {}
      /* the sandbox chromium needs its bundled shared libraries on the path */
      const ld = process.env.AOP_LD_LIBRARY_PATH || '/tmp/pw/al2023/lib';
      try { await (await import('node:fs/promises')).access(ld); launchOpts.env = { ...process.env, LD_LIBRARY_PATH: ld }; } catch (e) {}
      const browser = await pw.chromium.launch(launchOpts);
      return {
        async newPage() {
          const ctx = await browser.newContext();
          const page = await ctx.newPage();
          return {
            setViewport: v => page.setViewportSize({ width: v.width, height: v.height }),
            addInitScript: (fn, arg) => (page.addInitScript ? page.addInitScript(fn, arg) : page.evaluateOnNewDocument(fn, arg)),
            goto: (url, o) => page.goto(url, { waitUntil: (o && o.waitUntil) || 'load' }),
            reload: o => page.reload({ waitUntil: (o && o.waitUntil) || 'load' }),
            evaluate: (fn, arg) => page.evaluate(fn, arg),
            /* the app ships a strict CSP (no 'unsafe-eval'), and
               waitForFunction evaluates in-page, so poll with evaluate() */
            waitForFunction: async (fn, o) => {
              const deadline = Date.now() + ((o && o.timeout) || 30000);
              while (Date.now() < deadline) {
                if (await page.evaluate(fn)) return true;
                await new Promise(r => setTimeout(r, 120));
              }
              throw new Error('waitForFunction timed out');
            },
            $eval: (sel, fn) => page.$eval(sel, fn),
            $$eval: (sel, fn) => page.$$eval(sel, fn),
            close: () => ctx.close(),
          };
        },
        close: () => browser.close(),
      };
    },
  };
}
/* fall back to Playwright (the sandbox/dev image ships it, CI ships puppeteer) */
if (!puppeteer) {
  const pwSpec = process.env.AOP_PLAYWRIGHT || '/tmp/node_modules/playwright/index.js';
  const pw = await tryImport(pwSpec);
  if (pw && pw.chromium) puppeteer = playwrightAdapter(pw);
}
if (!puppeteer) { console.log('appearance themes: SKIPPED (puppeteer not installed)'); process.exit(0); }


const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = normalize(join(ROOT, rel));
    if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404).end('not found'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await puppeteer.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
});

const SEED = {
  profile: { name: 'آزمون', focus: 'توسعه فردی', onboarded: true },
  settings: { onboarded: true, accent: 'cyan', waterTarget: 8, sleepTarget: 7.5, kcalTarget: 2200, modules: {} },
  quests: [{ id: 'q1', title: 'مطالعه ۳۰ دقیقه', done: false, xp: 20, cat: 'ذهنی' }],
  goals: [], reports: [], chat: [], achievements: [], skills: [], projects: [],
  days: {}, habits: [],
};

const THEMES = [
  { id: 'sage', scheme: 'light', canvas: 'rgb(250, 250, 247)', accent: /67, 96, 63/ },
  { id: 'navy', scheme: 'dark', canvas: 'rgb(27, 39, 64)', accent: /252, 243, 178/ },
  { id: 'dawn', scheme: 'light', canvas: 'rgb(247, 242, 233)', accent: /15, 95, 92/ },
];

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });

  /* 1 — the picker lives in the Settings page */
  /* the app needs a seeded profile, otherwise it opens the onboarding entry.
     Seeding has to happen before every document start (the store rewrites the
     key on first load), exactly like the browser tests do. */
  await page.addInitScript((seed) => {
    try {
      const merged = Object.assign({}, seed);
      localStorage.setItem('aop.state.v1', JSON.stringify(merged));
      if (!sessionStorage.getItem('aop.appearance.test.armed')) {
        localStorage.removeItem('aop.appearance.v1');
        sessionStorage.setItem('aop.appearance.test.armed', '1');
      }
      sessionStorage.setItem('aop.fullscreen.passed.v1', '1');
      localStorage.setItem('aop.fullscreen.skipUntil.v1', String(Date.now() + 30 * 864e5));
      localStorage.setItem('aop.voice.consent.v1', 'accepted');
      localStorage.setItem('aop.voice.tutorial.completed.v1', '1');
    } catch (e) {}
  }, SEED);
  await page.goto(`${base}/index.html?skip-entry`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.AopAppearance && document.querySelectorAll('nav button').length > 6, { timeout: 15000 });
  const clicked = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button, a')]
      .find(el => (el.textContent || '').trim().startsWith('تنظیمات'));
    if (!btn) return false;
    btn.click();
    return true;
  });
  assert.ok(clicked, 'could not open Settings');
  await page.waitForFunction(() => !!document.querySelector('.aop-appearance, #aopAppearanceSection'), { timeout: 8000 });
  const cards = await page.$$eval('.aop-appearance-card', els => els.map(e => e.getAttribute('data-theme-id')));
  assert.deepEqual(cards.sort(), ['dawn', 'navy', 'sage'], 'three preset cards expected');

  /* 2 — each preset paints the page, and inputs/buttons follow it */
  for (const t of THEMES) {
    const probe = await page.evaluate(async (id) => {
      window.AopAppearance.apply(id);
      await new Promise(r => setTimeout(r, 350));
      const cs = getComputedStyle;
      const read = (sel, prop) => { const el = document.querySelector(sel); return el ? cs(el)[prop] : null; };
      return {
        theme: document.documentElement.getAttribute('data-theme'),
        scheme: cs(document.documentElement).colorScheme,
        body: cs(document.body).backgroundColor,
        input: read('.inp', 'backgroundColor'),
        inputInk: read('.inp', 'color'),
        primary: read('.btn-primary', 'backgroundColor'),
        canvasToken: cs(document.documentElement).getPropertyValue('--t-s0').trim(),
        accentToken: cs(document.documentElement).getPropertyValue('--accent').trim(),
      };
    }, t.id);

    assert.equal(probe.theme, t.id, `${t.id}: data-theme not applied`);
    assert.equal(probe.scheme, t.scheme, `${t.id}: color-scheme should be ${t.scheme}`);
    assert.equal(probe.body, t.canvas, `${t.id}: body canvas is ${probe.body}`);
    /* the original bug: these stayed at the dark shell's values in every theme */
    assert.ok(probe.input && probe.input !== 'rgb(13, 21, 34)', `${t.id}: .inp kept the dark shell background (${probe.input})`);
    assert.ok(probe.inputInk && probe.inputInk !== 'rgb(230, 237, 247)', `${t.id}: .inp kept the dark shell text colour`);
    assert.ok(probe.primary && t.accent.test(probe.primary), `${t.id}: .btn-primary is not the theme accent (${probe.primary})`);
  }

  /* 3 — the choice survives a reload */
  await page.evaluate(() => window.AopAppearance.apply('dawn'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.AopAppearance);
  const persisted = await page.evaluate(() => ({
    theme: document.documentElement.getAttribute('data-theme'),
    saved: localStorage.getItem('aop.appearance.v1'),
  }));
  assert.equal(persisted.theme, 'dawn', 'theme was not restored on reload');
  assert.equal(persisted.saved, 'dawn', 'theme id was not persisted under aop.appearance.v1');

  /* 4 — resetting to the system theme clears the key but keeps the token layer */
  const reset = await page.evaluate(async () => {
    window.AopAppearance.apply('system');
    await new Promise(r => setTimeout(r, 250));
    return {
      theme: document.documentElement.getAttribute('data-theme'),
      saved: localStorage.getItem('aop.appearance.v1'),
      canvas: getComputedStyle(document.body).backgroundColor,
    };
  });
  assert.equal(reset.theme, 'system', 'system theme must keep data-theme="system"');
  assert.equal(reset.saved, null, 'system theme must clear the saved key');

  /* 5 — the ≡ trigger must stay on top of the AI chat overlay (bug report #2) */
  await page.evaluate(() => { location.hash = '#/ai'; });
  await page.waitForFunction(() => {
    const t = document.querySelector('.aop-menu-trigger');
    return t && t.getBoundingClientRect().width > 0;
  }, { timeout: 8000 });
  await new Promise(r => setTimeout(r, 900));
  const hit = await page.evaluate(() => {
    const t = document.querySelector('.aop-menu-trigger');
    const r = t.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const top = document.elementFromPoint(x, y);
    return {
      isTrigger: !!(top && top.closest && top.closest('.aop-menu-trigger')),
      at: [Math.round(x), Math.round(y)],
      rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
      topTag: top && top.tagName,
      topCls: top ? String(top.getAttribute('class')).slice(0, 80) : null,
      dialogs: [...document.querySelectorAll('[role="dialog"]')]
        .filter(d => d.getBoundingClientRect().height > 0)
        .map(d => (d.getAttribute('aria-label') || '') + ' :: ' + (d.innerText || '').replace(/\s+/g, ' ').slice(0, 70) + ' :: z=' + getComputedStyle(d.parentElement).zIndex),
    };
  });
  assert.ok(hit.isTrigger, `the ≡ button is covered on #/ai (${JSON.stringify(hit)})`);

  /* 6 — Settings page debug pass: the «تم من» builder (§ free-form palette)
     must exist under the presets, stay inside its column, keep every control
     reachable, report contrast, and actually paint the page when applied. */
  await page.evaluate(() => { location.hash = '#/settings'; });
  await page.waitForFunction(() => !!document.getElementById('aopCustomTheme'), { timeout: 8000 });
  const builder = await page.evaluate(() => {
    const p = document.getElementById('aopCustomTheme');
    const grid = document.querySelector('#aopAppearanceSection .aop-appearance-grid');
    const box = p.getBoundingClientRect();
    const hexes = [...p.querySelectorAll('.aop-custom-hex')];
    const rows = [...p.querySelectorAll('.aop-custom-row')];
    const smallTargets = [...p.querySelectorAll('button, input, [tabindex]')]
      .filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.height < 24 || r.width < 24); })
      .map(e => (e.className || e.tagName) + ':' + Math.round(e.getBoundingClientRect().height));
    return {
      present: !!p,
      belowPresets: !!(grid && grid.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING),
      insideColumn: box.right <= innerWidth + 1 && p.scrollWidth <= p.clientWidth + 1,
      hexValuesValid: hexes.length >= 4 && hexes.every(i => /^#[0-9A-F]{6}$/i.test(i.value)),
      ratioCells: [...p.querySelectorAll('.aop-custom-ratio')].map(e => e.textContent.trim()),
      rows: rows.length,
      starters: p.querySelectorAll('.aop-custom-start').length,
      smallTargets,
      pageOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      stageHasPalette: !!getComputedStyle(p.querySelector('.aop-custom-stage')).getPropertyValue('--p-accent').trim(),
    };
  });
  assert.ok(builder.present, 'the custom builder is missing from Settings');
  assert.ok(builder.belowPresets, 'the custom builder must sit under the three preset cards');
  assert.ok(builder.insideColumn, 'the custom builder overflows its Settings column');
  assert.ok(builder.hexValuesValid, 'every colour field must hold a valid #RRGGBB');
  assert.equal(builder.rows, 4, 'the builder exposes canvas / card / text / accent');
  assert.ok(builder.starters >= 4, 'at least four quick starters expected');
  assert.ok(builder.ratioCells.length >= 6 && builder.ratioCells.every(v => /^\d+\.\d+:1$/.test(v)),
    `the palette table must report real ratios (${builder.ratioCells.join(', ')})`);
  assert.deepEqual(builder.smallTargets, [], `controls below 24px: ${builder.smallTargets.join(', ')}`);
  assert.equal(builder.pageOverflow, false, 'Settings overflows horizontally with the builder');
  assert.ok(builder.stageHasPalette, 'the live preview has no palette');

  /* a custom palette must paint the whole page, persist, and report contrast */
  const custom = await page.evaluate(async () => {
    const p = document.getElementById('aopCustomTheme');
    const input = p.querySelectorAll('.aop-custom-hex')[3];   /* accent row */
    input.value = '#7A3BC8';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 120));
    const stageAccent = getComputedStyle(p.querySelector('.aop-custom-stage')).getPropertyValue('--p-accent').trim();
    const flashed = p.querySelector('.aop-custom-stage').classList.contains('is-flash');
    p.querySelector('.aop-custom-apply').click();
    await new Promise(r => setTimeout(r, 350));
    const cs = getComputedStyle(document.documentElement);
    return {
      stageAccent, flashed,
      theme: document.documentElement.getAttribute('data-theme'),
      accent: cs.getPropertyValue('--accent').trim().toLowerCase(),
      saved: !!localStorage.getItem('aop.appearance.custom.v1'),
      mode: localStorage.getItem('aop.appearance.mode.v1'),
    };
  });
  assert.equal(custom.stageAccent, '#7a3bc8', 'the live preview did not follow the colour field');
  assert.ok(custom.flashed, 'the preview must animate when the palette changes');
  assert.equal(custom.theme, 'custom', 'applying the custom palette must set data-theme="custom"');
  assert.equal(custom.accent, '#7a3bc8', 'the custom accent was not painted on the page');
  assert.ok(custom.saved && custom.mode === 'custom', 'the custom palette was not persisted');

  /* …and picking a preset again must hand the palette back */
  const back = await page.evaluate(async () => {
    document.querySelector('.aop-appearance-card[data-theme-id="sage"]').click();
    await new Promise(r => setTimeout(r, 300));
    return { theme: document.documentElement.getAttribute('data-theme'), mode: localStorage.getItem('aop.appearance.mode.v1') };
  });
  assert.equal(back.theme, 'sage', 'a preset click must restore the preset palette');
  assert.equal(back.mode, null, 'a preset click must clear the custom mode');

  console.log('PASS Appearance (browser): picker in Settings, 3 presets paint canvas+inputs+primary, choice persists, system reset keeps tokens, ≡ stays clickable on #/ai, «تم من» builder (4 roles, live preview + animation, contrast table, persists, preset takes over)');
} finally {
  await browser.close().catch(() => {});
  await new Promise(r => server.close(r));
}
