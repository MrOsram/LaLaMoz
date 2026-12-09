import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

/* APPEARANCE engine contract (Settings → ظاهر سیستم).
   The engine is a plain browser script, so this test guards its *shape* and the
   invariants that a refactor could silently break. The visual/contrast side is
   covered by scripts/test_system_palette.mjs. */

const js = await readFile('assets/js/appearance.js', 'utf8');
const css = await readFile('assets/css/appearance.css', 'utf8');
const html = await readFile('index.html', 'utf8');

/* 1) syntax: the file is loaded synchronously in <head>, a parse error would
   blank the whole app, so fail loudly here */
await import('node:vm').then(async ({ default: vm }) => {
  vm.compileFunction(js, [], { filename: 'appearance.js' });
});

/* 2) the five presets the owner asked for, with their exact palettes
      (sage/navy/dawn + samurai/ninja, added 2026-12-09) */
const PRESETS = [
  { id: 'sage', swatches: ['#A8B5A0', '#C7D3C1', '#F2F5EF', '#FAFAF7'] },
  { id: 'navy', swatches: ['#24344D', '#FCF3B2'] },
  { id: 'dawn' },
  { id: 'samurai', swatches: ['#A3312A', '#FBF7EE'] },
  { id: 'ninja', swatches: ['#9FC6D8', '#151B21'] },
];
for (const p of PRESETS) {
  assert.ok(js.includes(`id: "${p.id}"`), `preset ${p.id} is missing from the engine`);
  assert.ok(css.includes(`html[data-theme="${p.id}"]`), `preset ${p.id} has no palette block`);
  for (const swatch of p.swatches || []) {
    assert.ok(js.toUpperCase().includes(swatch), `preset ${p.id} is missing swatch ${swatch}`);
  }
}

/* 3) exactly five presets — the owner's set; a sixth must be a deliberate change */
const ids = [...js.matchAll(/id: "(sage|navy|dawn|samurai|ninja)",\s*\n\s*name:/g)].map(m => m[1]);
assert.equal(ids.length, 5, `expected 5 presets, found ${ids.length}: ${ids.join(', ')}`);

/* 4) persistence: one namespaced key, "system" clears it */
assert.ok(js.includes('aop.appearance.v1'), 'storage key missing');
assert.ok(/id === "system"[^\n]*removeItem/.test(js) || /removeItem\(KEY\)/.test(js), 'system must clear the saved theme');

/* 5) the engine must never remove data-theme: the token layer needs it */
assert.ok(!/removeAttribute\("data-theme"\)/.test(js), 'data-theme must not be removed (it would drop every --t-* token)');

/* 6) public surface used by the app and by the chart helpers */
for (const api of ['apply', 'get', 'list', 'refresh', 'color', 'legible', 'syncAppAccent']) {
  assert.ok(new RegExp(`${api}:`).test(js), `window.AopAppearance.${api} is missing`);
}
assert.ok(js.includes('window.AopAppearance = {'), 'window.AopAppearance is not exported');

/* 7) the app's own accent (cyan/blue/gold) must still work when no theme is set */
for (const key of ['cyan', 'blue', 'gold']) {
  assert.ok(js.includes(`${key}: "#`), `APP_ACCENT.${key} missing`);
}

/* 8) the script must be wired before first paint, and the CSS after the shell */
assert.ok(html.includes('./assets/js/appearance.js?v='), 'index.html must load appearance.js');
const cssIdx = html.indexOf('./assets/css/appearance.css');
const shadowIdx = html.indexOf('./assets/css/system-shadow.css');
assert.ok(cssIdx > shadowIdx, 'appearance.css must load after system-shadow.css so it can win with tokens');

/* 9) the panel is injected into the real Settings page, not a dialog */
assert.ok(js.includes('findAppearanceAnchor'), 'settings anchor lookup missing');
assert.ok(!/querySelector\('\[role="dialog"\]'\)/.test(js), 'must not target a dialog (Settings is a page)');

console.log(`PASS Appearance engine: ${ids.length} presets (${ids.join('/')}), exact swatches, single storage key, no data-theme removal, full public API, wired before first paint`);
