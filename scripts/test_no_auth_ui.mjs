/* سیاست محصول: هیچ مودال ورود/ثبت‌نام و هیچ نشانگر حساب در رابط کاربری نیست.
 * «ثبت‌نام» = آنبوردینگ، و همگام‌سازی بی‌صدا از حسابِ موجود ادامه می‌یابد.
 *
 * باگ‌هایی که این تست نگه می‌دارد:
 *  - auth-gate.js در aop-entry.html هم لود می‌شد و کارت «ورود به هسته» روی آنبوردینگ می‌افتاد.
 *  - چیپ گوشهٔ صفحه نام حساب را نشان می‌داد.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const pages = ['index.html', 'aop-entry.html'];

test('the login/register gate and its stylesheet are gone', () => {
  assert.equal(existsSync(join(ROOT, 'assets/js/auth-gate.js')), false, 'auth-gate.js must not exist');
  assert.equal(existsSync(join(ROOT, 'assets/css/auth.css')), false, 'auth.css must not exist');
  for (const page of pages) {
    const html = read(page);
    assert.doesNotMatch(html, /auth-gate\.js|auth\.css/, page + ' still loads the gate');
  }
});

test('no account chip / panel / login dialog is referenced anywhere', () => {
  const files = ['index.html', 'aop-entry.html', 'assets/js/app.js', 'assets/js/account-sync.js'];
  for (const file of files) {
    const src = read(file);
    for (const id of ['aop-auth-gate', 'aop-account-chip', 'aop-account-panel', 'aop-form-login', 'aop-form-register']) {
      assert.equal(src.includes(id), false, file + ' still references ' + id);
    }
  }
});

test('the main shell resumes sync silently, with no UI', () => {
  const sync = read('assets/js/account-sync.js');
  assert.match(sync, /data-aop-shell/, 'only the main shell runs it');
  assert.match(sync, /AOPApi\.me\(\)/, 'resumes only for an existing session');
  assert.doesNotMatch(sync, /createElement|innerHTML/, 'it must not build any DOM');
  assert.doesNotMatch(sync, /showGate|dialog|role="alert"/, 'no dialogs, no alerts');
  const index = read('index.html');
  assert.match(index, /account-sync\.js\?v=\d+/, 'cache-busted script tag');
});

test('onboarding is the only signup surface', () => {
  const entry = read('aop-entry.html');
  assert.match(entry, /<body data-aop-shell="entry"/, 'entry shell marker');
  assert.match(entry, /id="btnStart"/, 'onboarding start button exists');
  assert.match(entry, /syncToApp/, 'onboarding writes the app state');
  assert.doesNotMatch(entry, /form[\s\S]{0,80}password/i, 'no password form in onboarding');
});
