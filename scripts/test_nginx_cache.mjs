/* «تغییرات اعمال نشد» — علت واقعی روی سرور این بود که nginx کل /assets/ را با
   expires 7d سرو می‌کرد. فایل‌هایی که ?v= ندارند (و سرویس‌ورکر بازی هم با
   fetch ساده می‌گیردشان) تا ۷ روز در کش مرورگر می‌ماندند، پس بعد از دیپلوی
   هم نسخهٔ قدیمی اجرا می‌شد.

   قرارداد: فایل هش‌دار → کش طولانی و immutable؛ بقیهٔ /assets/ → no-cache
   (revalidate). این تست متنی است و در CI بدون nginx اجرا می‌شود. */

import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

const conf = await readFile(new URL('../deploy/nginx/aop.conf', import.meta.url), 'utf8');

const assets = conf.match(/location\s+\/assets\/\s*\{([^}]*)\}/);
assert.ok(assets, 'location /assets/ not found in deploy/nginx/aop.conf');
const body = assets[1];

/* 1) هیچ expires ثابتی روی کل پوشه نماند (۷روزه = باگ) */
assert.doesNotMatch(body, /expires\s+\d+[dhm]/, 'a fixed expires on /assets/ caches un-busted files for days');
assert.match(body, /expires\s+off;/, '/assets/ must not let nginx add its own Expires/CC');

/* 2) کش از روی یک متغیر تصمیم گرفته شود، با مقدار پیش‌فرض no-cache */
const guard = conf.match(/if\s*\(\s*\$uri\s*!~\*\s*"[^"]*"\s*\)\s*\{\s*set\s+\$aop_asset_cache\s+"([^"]+)"/);
assert.ok(guard, 'the hashed-filename guard (if $uri !~*) is missing');
assert.match(guard[1], /no-cache/, 'un-hashed assets must fall back to no-cache');
assert.match(conf, /set\s+\$aop_asset_cache\s+"public, max-age=\d+, immutable"/,
  'the long-lived branch for hashed filenames is missing');

/* 3) هدر واقعاً به پاسخ‌ها بسته شود */
assert.match(body, /add_header\s+Cache-Control\s+\$aop_asset_cache\s+always;/,
  '/assets/ must send Cache-Control from the computed variable');

/* 4) HTML و ریشه همچنان no-cache باشند (پوستهٔ اپ باید فوراً تازه شود) */
assert.match(conf, /location\s+~\*\s*\\\.html\$?\s*\{\s*expires\s+-1;/, 'html must stay no-cache');
assert.match(conf, /location\s+=\s+\/\s*\{\s*expires\s+-1;/, 'the root document must stay no-cache');

/* 5) Django admin is restricted at the edge to the explicitly authorized IPv4. */
const admin = conf.match(/location\s+\/admin\/\s*\{([^}]*)\}/);
assert.ok(admin, 'location /admin/ not found in deploy/nginx/aop.conf');
assert.match(admin[1], /allow\s+113\.203\.86\.167\/32;/,
  'admin must allow only the user-authorized IPv4 address');
assert.match(admin[1], /deny\s+all;/, 'all other admin requests must be denied');

/* 6) update.sh باید این فایل را روی سرور اعمال کند، وگرنه تغییر بی‌اثر است */
const update = await readFile(new URL('../deploy/update.sh', import.meta.url), 'utf8');
assert.match(update, /NGX_SRC="\$REL\/deploy\/nginx\/aop\.conf"/, 'update.sh does not ship aop.conf');
assert.match(update, /nginx -t/, 'update.sh does not validate the config before reloading');
assert.match(update, /systemctl reload nginx/, 'update.sh does not reload nginx');

console.log('PASS — nginx: hashed assets cached long, everything else revalidates, html always fresh');
