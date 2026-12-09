/* اعلان «نسخهٔ پیش‌انتشار»: در هر ورود به سایت نمایش داده می‌شود و بستن آن
 * فقط تا پایان همان بارگذاری اثر دارد (هیچ حافظه‌ای ندارد).
 * Pure Node: یک DOM/window stub کوچک، assets/js/pre-release-notice.js واقعی
 * را اجرا می‌کند تا قرارداد «هر بار» حتی بدون مرورگر واقعی تست شود.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile('assets/js/pre-release-notice.js', 'utf8');
const css = await readFile('assets/css/pre-release-notice.css', 'utf8');
const index = await readFile('index.html', 'utf8');
const entry = await readFile('aop-entry.html', 'utf8');

/* ── هر دو صفحه باید اعلان را بارگذاری کنند ── */
for (const [name, html] of [['index.html', index], ['aop-entry.html', entry]]) {
  assert.match(html, /pre-release-notice\.css\?v=\d+/, `${name} must load the notice CSS`);
  assert.match(html, /pre-release-notice\.js\?v=\d+/, `${name} must load the notice JS`);
  assert.match(html, /<script src="\.\/assets\/js\/pre-release-notice\.js\?v=\d+" defer>/, `${name} notice script must defer`);
}

/* ── متن‌ها و قراردادها ── */
assert.match(source, /فعلاً از این نسخه استفاده نکنید/, 'title copy');
assert.match(source, /نسخهٔ اصلی به‌زودی منتشر می‌شود/, 'main-release copy');
assert.match(source, /متوجه شدم/, 'dismiss button copy');
assert.match(source, /showModal\(\)/, 'native dialog');
/* بررسی حافظه روی کد واقعی (بدون کامنت‌ها) انجام می‌شود */
const codeOnly = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
assert.doesNotMatch(codeOnly, /localStorage|sessionStorage/, 'no storage: every visit must show again');
assert.doesNotMatch(source, /location\s*\.\s*(replace|assign|href)/, 'no navigation');
/* ?skip-entry و ?skipNotice/?skipPrerelease فقط برای QA/دسترسی‌پذیری‌اند:
   در آن حالت هیچ مودالی ساخته نمی‌شود تا صفحه قابل استفاده بماند. */
assert.match(source, /skipNotice\|skipPrerelease/, 'an opt-out flag must exist for QA/debug');
assert.match(source, /skip-entry/, '?skip-entry must also skip the notice');
assert.match(source, /if \(optOut\) return null;/, 'the opt-out must prevent the element entirely');
assert.doesNotMatch(source, /window\s*\.\s*open|document\s*\.\s*write|eval\s*\(|new\s+Function/, 'no forbidden primitives');
assert.doesNotMatch(source, /https?:\/\//, 'no external hosts');

/* ── استایل: دسترسی‌پذیری و RTL ── */
assert.match(css, /\.aop-prerelease-dialog\s*\{/, 'dialog styles');
assert.match(css, /\.aop-prerelease-dialog::backdrop/, 'backdrop styles');
assert.match(css, /:focus-visible/, 'visible focus');
assert.match(css, /prefers-reduced-motion/, 'reduced motion honored');
assert.match(css, /min-height:\s*44px/, '44px touch targets');
assert.doesNotMatch(css, /font-size:\s*(0|1[01])px/, 'no text below 12px');

/* ── اجرای واقعی در stub ── */
function makeElement(tag) {
  const node = {
    tagName: String(tag).toUpperCase(),
    children: [],
    attributes: {},
    listeners: {},
    className: '',
    dir: '',
    open: false,
    tabIndex: 0,
    isConnected: true,
    removed: false,
    _inner: '',
    _text: '',
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; },
    appendChild(child) { this.children.push(child); child.isConnected = true; return child; },
    remove() { this.removed = true; this.isConnected = false; },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    removeEventListener(type, fn) {
      const list = this.listeners[type] || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatch(type) { (this.listeners[type] || []).forEach((fn) => fn({ type })); },
    focus() { doc.activeElement = this; },
    contains(other) {
      if (other === this) return true;
      return this.children.some((c) => c.contains(other));
    },
    showModal() { this.open = true; },
    close() { this.open = false; this.dispatch('close'); },
    querySelector(sel) { return findOne(this, sel); },
    querySelectorAll(sel) { return findAll(this, sel); },
    get innerHTML() { return this._inner; },
    set innerHTML(html) {
      this._inner = String(html);
      this.children = [];
      /* دکمه‌های [data-close] و [data-ok] را از markup بساز تا querySelector پیدایشان کند */
      if (/data-close/.test(html)) {
        const b = makeElement('button');
        b.setAttribute('data-close', '');
        this.children.push(b);
      }
      if (/data-ok/.test(html)) {
        const b = makeElement('button');
        b.setAttribute('data-ok', '');
        this.children.push(b);
      }
    },
    get textContent() {
      if (this._text) return this._text;
      return this.children.map((c) => c.textContent || '').join('');
    },
    set textContent(v) { this._text = String(v); },
  };
  return node;
}

function matches(node, part) {
  part = part.trim();
  if (part === 'dialog[open]') return node.tagName === 'DIALOG' && node.open;
  if (part.startsWith('.')) {
    const cls = part.slice(1);
    return (node.className || '').split(/\s+/).includes(cls);
  }
  if (part.startsWith('[') && part.endsWith(']')) {
    const attr = part.slice(1, -1);
    return node.getAttribute(attr) !== null;
  }
  return node.tagName === part.toUpperCase();
}

function findAll(root, sel) {
  const parts = sel.split(',').map((s) => s.trim());
  const out = [];
  (function walk(node) {
    for (const child of node.children || []) {
      if (parts.some((p) => matches(child, p))) out.push(child);
      walk(child);
    }
  })(root);
  return out;
}

function findOne(root, sel) {
  return findAll(root, sel)[0] || null;
}

function runOnce() {
  const timeouts = [];
  const docListeners = {};
  const body = makeElement('body');
  const doc = {
    body,
    activeElement: body,
    hidden: false,
    readyState: 'complete',
    createElement: (tag) => makeElement(tag),
    querySelector(sel) {
      /* جست‌وجو در کل درخت body + خود body */
      const all = findAll(body, sel);
      if (all.length) return all[0];
      if (matches(body, sel.split(',')[0].trim())) return body;
      return null;
    },
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    removeEventListener(type, fn) {
      const list = docListeners[type] || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
  };
  const win = {
    document: doc,
    HTMLDialogElement: function HTMLDialogElement() {},
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; },
    clearTimeout: () => {},
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(source, win);
  /* تایمرهای settle را اجرا کن تا اعلان ساخته و نمایش داده شود */
  while (timeouts.length) timeouts.shift().fn();
  return { win, doc, body, timeouts };
}

/* ورود اول: اعلان ساخته و نمایش داده می‌شود */
{
  const { win, body } = runOnce();
  const dialog = body.children.find((c) => (c.className || '').includes('aop-prerelease-dialog'));
  assert.ok(dialog, 'notice dialog must be built on every load');
  assert.equal(dialog.tagName, 'DIALOG', 'native dialog element');
  assert.equal(dialog.open, true, 'dialog must be shown (showModal)');
  assert.match(dialog.innerHTML, /فعلاً از این نسخه استفاده نکنید/, 'title in dialog');
  assert.match(dialog.innerHTML, /نسخهٔ اصلی به‌زودی منتشر می‌شود/, 'message in dialog');
  assert.equal(dialog.getAttribute('aria-labelledby'), 'aop-prerelease-title');
  assert.equal(dialog.getAttribute('aria-describedby'), 'aop-prerelease-message');
  assert.equal(win.AOPPreReleaseNotice.visible, true, 'API reports visible');

  /* بستن با دکمهٔ «متوجه شدم» */
  const ok = dialog.querySelector('[data-ok]');
  assert.ok(ok, 'dismiss button exists');
  (ok.listeners.click || []).forEach((fn) => fn({}));
  assert.equal(dialog.open, false, 'dialog closes on dismiss');
  assert.equal(dialog.removed, true, 'dialog removed after close (no memory for next visit)');
  assert.equal(win.AOPPreReleaseNotice.visible, false, 'API reports hidden after close');
}

/* ورود دوم (بارگذاری تازه): بدون هیچ حافظه‌ای، اعلان دوباره نمایش داده می‌شود */
{
  const { body } = runOnce();
  const dialog = body.children.find((c) => (c.className || '').includes('aop-prerelease-dialog'));
  assert.ok(dialog, 'second visit must build the notice again');
  assert.equal(dialog.open, true, 'second visit must show the notice again');
}

console.log('pre-release notice: OK — shown on every visit, dismissible, no storage memory');
