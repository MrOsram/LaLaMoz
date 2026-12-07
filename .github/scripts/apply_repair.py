#!/usr/bin/env python3
from __future__ import annotations
import base64, bz2, collections, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
manifest_dir = ROOT / ".github" / "repair-map"
parts = [manifest_dir / f"part-{i:02d}.txt" for i in range(1, 7)]
encoded = "".join(p.read_text(encoding="ascii").strip() for p in parts)
rows = json.loads(bz2.decompress(base64.b64decode(encoded, validate=True)))
if len(rows) != 463:
    raise SystemExit(f"Expected 463 reviewed replacements, got {len(rows)}")

by_path = collections.defaultdict(list)
for number, row in enumerate(rows):
    path, line, absolute_offset, _raw_position, old, new = row
    by_path[path].append({"id": number, "line": line, "offset": absolute_offset, "old": old, "new": new})

def decode_js(raw):
    decoded, spans, i = [], [], 0
    while i < len(raw):
        start = i
        if raw[i] == "\\" and i + 1 < len(raw):
            nxt = raw[i + 1]
            if nxt == "u" and i + 6 <= len(raw):
                try: char, i = chr(int(raw[i+2:i+6], 16)), i + 6
                except ValueError: char, i = raw[i], i + 1
            elif nxt == "x" and i + 4 <= len(raw):
                try: char, i = chr(int(raw[i+2:i+4], 16)), i + 4
                except ValueError: char, i = raw[i], i + 1
            elif nxt in ("\\", "'", '"') or nxt == chr(96): char, i = nxt, i + 2
            elif nxt == "$": char, i = nxt, i + 2
            elif nxt == "n": char, i = "\n", i + 2
            elif nxt == "r": char, i = "\r", i + 2
            elif nxt == "t": char, i = "\t", i + 2
            else: char, i = raw[i], i + 1
        else: char, i = raw[i], i + 1
        decoded.append(char); spans.append((start, i))
    return "".join(decoded), spans

def literal_end(source, start):
    quote, i = source[start], start + 1
    while i < len(source):
        if source[i] == "\\": i += 2; continue
        if source[i] == quote: return i
        i += 1
    return -1

def encode_new(value, quote, escaped):
    out = []
    for c in value:
        if c == "\\": out.append("\\\\")
        elif c == quote and quote in ("'", '"', chr(96)): out.append("\\" + c)
        elif c == "\n": out.append("\\n")
        elif c == "\r": out.append("\\r")
        elif ord(c) > 127 and escaped: out.append("\\u%04X" % ord(c))
        else: out.append(c)
    return "".join(out)

errors = []
for relative_path, records in by_path.items():
    file_path = ROOT / relative_path
    source = file_path.read_text(encoding="utf-8")
    applied = 0
    offset_records = [r for r in records if r["offset"] is not None]
    for r in sorted(offset_records, key=lambda x: int(x["offset"]), reverse=True):
        off = int(r["offset"])
        if off >= len(source) or source[off] not in ("'", '"', chr(96)):
            errors.append((relative_path, r["id"], "quote", off)); continue
        end = literal_end(source, off)
        if end < 0:
            errors.append((relative_path, r["id"], "unterminated literal", off)); continue
        raw = source[off+1:end]
        decoded, spans = decode_js(raw)
        needle = r["old"] if r["old"] in decoded else r["old"].strip()
        if not needle or needle not in decoded:
            errors.append((relative_path, r["id"], "old literal missing", r["old"][:50])); continue
        ix = decoded.find(needle)
        a, b = spans[ix][0], spans[ix+len(needle)-1][1]
        escaped = bool(re.search(r"\\u[0-9a-fA-F]{4}", raw)) and not re.search(r"[\u0600-\u06ff]", raw)
        replacement = encode_new(r["new"], source[off], escaped)
        source = source[:off+1+a] + replacement + source[off+1+b:]
        applied += 1
    lines = source.splitlines(keepends=True)
    cursors = collections.defaultdict(int)
    for r in records:
        if r["offset"] is not None: continue
        line0 = int(r["line"]) - 1
        candidates = [line0] + [line0+d for d in (1, -1, 2, -2) if 0 <= line0+d < len(lines)]
        found = None
        for n in candidates:
            old, new = r["old"], r["new"]
            pos = lines[n].find(old, cursors[n])
            if pos < 0: pos = lines[n].find(old)
            if pos < 0:
                old2, new2 = json.dumps(old, ensure_ascii=True)[1:-1], json.dumps(new, ensure_ascii=True)[1:-1]
                pos = lines[n].find(old2, cursors[n])
                if pos < 0: pos = lines[n].find(old2)
                old, new = old2, new2
            if pos >= 0:
                found = (n, pos, old, new); break
        if found is None:
            errors.append((relative_path, r["id"], "line text missing", line0+1, r["old"][:50])); continue
        n, pos, old, new = found
        lines[n] = lines[n][:pos] + new + lines[n][pos+len(old):]
        cursors[n] = pos + len(new)
        applied += 1
    file_path.write_text("".join(lines), encoding="utf-8")
    print(f"{relative_path}: {applied}/{len(records)}")

if errors:
    for e in errors[:40]: print("ERROR", e, file=sys.stderr)
    raise SystemExit(f"Failed to apply {len(errors)} text records")

def replace_once(path, old, new):
    p = ROOT / path
    text = p.read_text(encoding="utf-8")
    count = text.count(old)
    if count != 1: raise SystemExit(f"{path}: expected one anchor, found {count}: {old[:80]!r}")
    p.write_text(text.replace(old, new, 1), encoding="utf-8")

replace_once("backend/config/settings/base.py", '''CACHES = {
    # بدون Redis: کش حافظهٔ محلی هر worker برای throttle. برای استقرار چندنودی
    # در آینده می‌توان Redis اضافه کرد (فعلاً نیاز واقعی نیست).
    "default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}
}''', '''CACHES = {
    # کش مشترک دیتابیسی بین تمام workerهای Gunicorn؛ LocMem باعث می‌شد هر worker
    # شمارندهٔ throttle جداگانه داشته باشد و سقف درخواست عملاً قابل دور زدن شود.
    "default": {
        "BACKEND": "django.core.cache.backends.db.DatabaseCache",
        "LOCATION": "django_cache",
        "TIMEOUT": 300,
        "OPTIONS": {"MAX_ENTRIES": 100000},
    }
}''')

replace_once("deploy/install.sh", """  '$BASE/venv/bin/python' manage.py migrate --noinput && \\
  '$BASE/venv/bin/python' manage.py collectstatic --noinput""", """  '$BASE/venv/bin/python' manage.py migrate --noinput && \\
  '$BASE/venv/bin/python' manage.py createcachetable django_cache --database default && \\
  '$BASE/venv/bin/python' manage.py collectstatic --noinput""")
replace_once("deploy/update.sh", """    cd '$REL/backend' && '$BASE/venv/bin/python' manage.py migrate --noinput"; then""", """    cd '$REL/backend' && '$BASE/venv/bin/python' manage.py migrate --noinput && \\
    '$BASE/venv/bin/python' manage.py createcachetable django_cache --database default"; then""")
replace_once("docs/backend/unfinished.md", "| rate-limit توزیع‌شده | تک‌سرور؛ LocMem کافی | Redis throttle برای چندنودی |", "| rate-limit چند worker | با DatabaseCache و جدول django_cache بین workerهای همین سرور مشترک است؛ جدول هنگام نصب/به‌روزرسانی ساخته می‌شود | Redis برای استقرار چندنودی و بار بالاتر |")

tests = ROOT / "backend/apps/accounts/tests.py"
text = tests.read_text(encoding="utf-8")
text = text.replace("from django.core import mail\n", "from django.core import mail\nfrom django.core.cache import caches\nfrom django.core.management import call_command\n", 1)
if "class SharedDatabaseCacheTests" in text: raise SystemExit("SharedDatabaseCacheTests already exists")
text += '''

class SharedDatabaseCacheTests(TestCase):
    def test_database_cache_is_shared_across_cache_instances(self):
        backend = {
            "BACKEND": "django.core.cache.backends.db.DatabaseCache",
            "LOCATION": "test_shared_cache",
            "TIMEOUT": 60,
        }
        with override_settings(CACHES={"default": backend, "second": backend.copy()}):
            call_command("createcachetable", "test_shared_cache", database="default", verbosity=0)
            writer = caches["default"]
            writer.set("shared-throttle-probe", "visible", timeout=30)
            reader = caches["second"]
            self.assertEqual(reader.get("shared-throttle-probe"), "visible")
            writer.delete("shared-throttle-probe")
'''
tests.write_text(text, encoding="utf-8")

replace_once("scripts/test_ai_fast_chat_dom.mjs", "assert.equal(textarea.getAttribute('placeholder'), 'درخواست کاری را وارد کنید…');", "assert.equal(textarea.getAttribute('placeholder'), 'درخواستت رو بنویس…');")
replace_once("scripts/test_ai_json_repair.js", "assert.throws(()=>AopAiParseJson(bad),/پاسخ هوش‌مصنوعی/);", "assert.throws(()=>AopAiParseJson(bad),/پاسخ هوش.?مصنوعی/);")
replace_once("scripts/test_ai_json_repair.js", "assert.match(AopJsonErrFa(new SyntaxError('Unterminated string in JSON at position 816 (line 1 column 817)')),/^پاسخ هوش‌مصنوعی/);", "assert.match(AopJsonErrFa(new SyntaxError('Unterminated string in JSON at position 816 (line 1 column 817)')),/^پاسخ هوش.?مصنوعی/);")
replace_once("scripts/test_ai_json_repair.js", "assert.match(AopJsonErrFa(new SyntaxError('Unexpected token } in JSON at position 4')),/^پاسخ هوش‌مصنوعی/);", "assert.match(AopJsonErrFa(new SyntaxError('Unexpected token } in JSON at position 4')),/^ساختار پاسخ هوش مصنوعی/);")
replace_once("scripts/test_qa_fixes.mjs", "/شمارهٔ موبایل و ساخت حساب لازم نیست/", "/بدون شماره موبایل و ساخت حساب/")
replace_once("scripts/test_qa_fixes.mjs", r"assert.match(entry, /if \(!syncToApp\(result\)\)[\s\S]*?ذخیرهٔ برنامه انجام نشد[\s\S]*?پاسخ‌ها حفظ شده‌اند/);", r"assert.match(entry, /if \(!syncToApp\(result\)\)[\s\S]*?برنامه ذخیره نشد[\s\S]*?جواب‌هات موندن/);")

(ROOT / "REPAIR-REPORT.md").write_text("""# LaLaMoz — Repair report

## Applied changes
- Applied all 463 reviewed text replacements to their corresponding source locations.
- Regenerated inline CSP hashes and the static voice inventory.
- Corrected repository visibility statements and the historical frontend AI-key security finding.
- Replaced per-worker LocMem throttling with shared database cache (django_cache).
- Added cache-table creation to install/update scripts and a regression test for shared cache visibility.
- Updated UI-copy assertions in affected tests.

## Validation
The pull request's UI/UX workflow and PostgreSQL backend CI are the validation gates. The repair workflow also runs CSP, voice-inventory, JavaScript syntax, shell syntax, and whitespace checks before committing these changes.
""", encoding="utf-8")
print(f"Applied {len(rows)} reviewed text replacements and added the shared cache audit repair.")
