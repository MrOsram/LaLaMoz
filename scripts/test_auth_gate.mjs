/* دروازهٔ ورود/ثبت‌نام: ساختار فرم، جدا شدن از آنبوردینگ، و سیاست ثبت‌نام.
 *
 * باگی که این تست نگه می‌دارد: auth-gate.js در aop-entry.html هم بارگذاری می‌شد و
 * کارت «ورود به هسته» روی آنبوردینگ می‌افتاد؛ فرم‌ها هم برچسب بدون for/id داشتند و
 * روی موبایل/خوانندهٔ صفحه تکراری خوانده می‌شدند.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

test('the entry page never loads the auth gate', () => {
  const entry = read('aop-entry.html');
  assert.doesNotMatch(entry, /auth-gate\.js/, 'aop-entry.html must not load auth-gate.js');
  assert.doesNotMatch(entry, /auth\.css/, 'aop-entry.html must not load auth.css');
  assert.match(entry, /data-aop-shell="entry"/, 'entry shell marker');
});

test('the main shell marks itself so the gate can opt in', () => {
  const index = read('index.html');
  assert.match(index, /<body data-aop-shell="main"/, 'index.html body marker');
  assert.match(index, /auth-gate\.js\?v=\d+/, 'main shell loads the gate with a version');
});

test('every auth field is bound: label[for] + input[id] + unique ids', () => {
  const src = read('assets/js/auth-gate.js');
  assert.doesNotMatch(src, /<label>[^<]*<input/, 'no unbound label wrapping an input');
  assert.match(src, /label for="/, 'labels use for=');
  assert.match(src, /'id="' \+ id \+ '"'/, 'inputs get an id');
  // idها یا در رشته‌های id="..." هستند یا از field('aop-...') ساخته می‌شوند
  const ids = [
    ...[...src.matchAll(/id="(aop-[a-z0-9-]+)"/g)].map((m) => m[1]),
    ...[...src.matchAll(/field\('(aop-[a-z0-9-]+)'/g)].map((m) => m[1]),
  ];
  assert.ok(ids.length > 10, 'gate declares its ids');
  assert.equal(new Set(ids).size, ids.length, 'ids are unique: ' + ids.join(','));
  // هر فرم باید دکمهٔ submit داشته باشد (بدون دکمهٔ مرده)
  for (const form of ['aop-form-login', 'aop-form-register', 'aop-form-reset', 'aop-form-newpass']) {
    const at = src.indexOf(`id="${form}"`);
    assert.ok(at > 0, form + ' exists');
    const slice = src.slice(at, at + 2600);
    assert.match(slice, /type="submit"/, form + ' has a submit button');
  }
});

test('local onboarding data is only pushed when the server has none', () => {
  const src = read('assets/js/auth-gate.js');
  const fn = src.slice(src.indexOf('async function migrateLocalOnce'), src.indexOf('async function afterAuth'));
  assert.match(fn, /st\.importPending/, 'guarded by importPending');
  assert.match(fn, /MIGRATED_KEY/, 'runs at most once per device');
});

test('signup can be closed by the server and the tab is hidden then', () => {
  const gate = read('assets/js/auth-gate.js');
  assert.match(gate, /health\.registration === false/, 'gate hides the register tab');
  const view = read('backend/apps/core/views.py');
  assert.match(view, /"registration": bool\(getattr\(settings, "ALLOW_SIGNUP", True\)\)/, 'health advertises signup');
  const accounts = read('backend/apps/accounts/views.py');
  assert.match(accounts, /if not settings\.ALLOW_SIGNUP:/, 'register endpoint refuses when closed');
});
