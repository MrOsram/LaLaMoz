#!/usr/bin/env bash
# pull-latest.sh — گرفتن آخرین کد از GitHub و اجرای update.sh، بدون هیچ توکنی.
#
# چرا بی‌توکن؟ مخزن عمومی است و آرشیو شاخه از codeload.github.com بدون احراز هویت
# دانلود می‌شود. سرور فقط «بیرون» به GitHub وصل می‌شود (HTTPS خروجی)، هیچ دسترسی
# ورودی یا کلیدی لازم نیست.
#
# دو حالت اجرا:
#   sudo bash pull-latest.sh                 # دستی از ترمینال
#   sudo bash pull-latest.sh --from-request  # با systemd path unit (دکمهٔ پنل)
#   sudo bash pull-latest.sh --force         # حتی اگر SHA عوض نشده باشد
#
# ترتیب کار: پیدا کردن SHA شاخه → مقایسه با نسخهٔ نصب‌شده → دانلود آرشیو →
# مهر نسخه → update.sh (بکاپ، migrate، restart، health، rollback).
# وضعیت هر مرحله در /opt/aop/shared/update-status.json می‌نشیند تا پنل مدیریت
# بدون تماس با شبکه آن را نشان دهد.
set -euo pipefail

BASE=${AOP_BASE:-/opt/aop}
REQ_FILE="$BASE/shared/requests/update.request"
STATUS="$BASE/shared/update-status.json"
SHA_FILE="$BASE/shared/deployed-sha"
LOG="$BASE/shared/update.log"
SOURCE_ENV="$BASE/shared/deploy-source.env"
TARBALL="$BASE/incoming/aop-release-latest.tar.gz"

# ── پیکربندی: مخزن و شاخه از deploy-source.env (نوشته‌شده توسط setup-auto-pull.sh) ──
REPO="MrOsram/LaLaMoz"
BRANCH="main"
[[ -f "$SOURCE_ENV" ]] && . "$SOURCE_ENV"

FROM_REQUEST=0
FORCE=0
for a in "$@"; do
  case "$a" in
    --from-request) FROM_REQUEST=1 ;;
    --force) FORCE=1 ;;
    --*) echo "usage: pull-latest.sh [--from-request] [--force]"; exit 2 ;;
  esac
done

[[ $EUID -eq 0 ]] || { echo "خطا: با root اجرا کنید"; exit 1; }

# درخواست پنل را همان اول برمی‌داریم تا systemd دوباره و دوباره trigger نشود.
[[ "$FROM_REQUEST" == "1" ]] && rm -f "$REQ_FILE"

mkdir -p "$(dirname "$STATUS")" "$BASE/incoming" "$BASE/shared/requests"

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
STARTED=$(now)

# ── نوشتن وضعیت (اتمیک: نوشتن در فایل موقت و mv) ──
write_status() {
  local state="$1" message="$2" sha="${3:-}" extra="${4:-0}"
  python3 - "$STATUS" "$state" "$message" "$sha" "$STARTED" "$(now)" "$extra" "$LOG" <<'PY'
import json, os, sys
path, state, message, sha, started, finished, extra, logpath = sys.argv[1:9]
data = {
    "state": state,
    "message": message,
    "sha": (sha or "")[:12],
    "started_at": started,
    "updated_at": finished,
    "finished": extra == "1",
    "repo": os.environ.get("PULL_REPO", ""),
    "branch": os.environ.get("PULL_BRANCH", ""),
    "log": logpath,
}
tmp = path + ".tmp"
with open(tmp, "w", encoding="utf-8") as fh:
    json.dump(data, fh, ensure_ascii=False)
os.chmod(tmp, 0o644)
os.replace(tmp, path)   # اتمیک؛ خواننده هرگز فایل نیمه‌نوشته نمی‌بیند
PY
}

step() { echo; echo "══ $* ══"; }

step "پیکربندی"
echo "repo=$REPO branch=$BRANCH base=$BASE"
export PULL_REPO="$REPO" PULL_BRANCH="$BRANCH"
write_status "running" "در حال بررسی نسخهٔ تازه روی GitHub…"

# ── ۱) دانلود آرشیو شاخه (بدون توکن) ──
step "دانلود آخرین نسخه از GitHub"
URL="https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH"
TMPTAR=$(mktemp "$BASE/incoming/pull-XXXXXX.tar.gz")
trap 'rm -f "$TMPTAR"' EXIT
if ! curl -fsSL --retry 3 --retry-delay 3 --connect-timeout 15 --max-time 300 \
      -o "$TMPTAR" "$URL"; then
  echo "✖ دانلود ناموفق: $URL"
  write_status "failed" "دانلود از GitHub ناموفق بود (شبکه/دسترسی خروجی)." "" 1
  exit 1
fi
echo "downloaded: $(du -h "$TMPTAR" | cut -f1)"

# ── ۲) شناسهٔ نسخه (SHA) شاخه ──
# منبع اول: API عمومی گیت‌هاب — بدون توکن، ۶۰ درخواست/ساعت برای هر IP که برای
# این کار (چند کلیک در روز) بیش از اندازه کافی است. اگر API در دسترس نبود،
# از خود آرشیو استفاده می‌کنیم (سربرگ pax گاهی وجود دارد).
SHA=$(curl -fsSL --max-time 20 -H 'Accept: application/vnd.github+json' \
        "https://api.github.com/repos/$REPO/commits/$BRANCH" 2>/dev/null \
      | python3 -c 'import json,sys;print(json.load(sys.stdin).get("sha",""))' 2>/dev/null || true)
if [[ -z "$SHA" ]]; then
  SHA=$(tar -xOzf "$TMPTAR" --wildcards '*pax_global_header*' 2>/dev/null \
        | sed -n 's/^.*comment=\([0-9a-f]\{40\}\).*$/\1/p' | head -1 || true)
fi
SHA=${SHA:-unknown}
echo "commit: $SHA"

# ── ۳) اگر همین نسخه نصب است، کاری نکن ──
DEPLOYED=$(cat "$SHA_FILE" 2>/dev/null || true)
echo "deployed: ${DEPLOYED:-unknown}"
if [[ "$SHA" != "unknown" && "$SHA" == "$DEPLOYED" && "$FORCE" != "1" ]]; then
  echo "✓ همین نسخه از قبل نصب است؛ بدون تغییر."
  write_status "done" "سرور از قبل به‌روزترین نسخه است (چیزی برای انتشار نبود)." "$SHA" 1
  rm -f "$TMPTAR"; trap - EXIT; exit 0
fi

# ── ۴) مهر نسخه در آرشیو (تا release.json و متای صفحه SHA درست داشته باشند) ──
step "آماده‌سازی ریلیز"
WORK=$(mktemp -d "$BASE/incoming/unpack-XXXXXX")
trap 'rm -rf "$TMPTAR" "$WORK"' EXIT
tar -xzf "$TMPTAR" -C "$WORK"
ROOT=$(find "$WORK" -maxdepth 1 -mindepth 1 -type d | head -1)
if [[ -n "${ROOT:-}" && -f "$ROOT/scripts/stamp_release.py" && "$SHA" != "unknown" ]]; then
  python3 "$ROOT/scripts/stamp_release.py" "$ROOT" "$SHA" && echo "stamped: $SHA" || echo "⚠️ مهر نسخه ناموفق (بی‌اثر بر دیپلوی)"
fi
[[ -n "${ROOT:-}" ]] || { echo "✖ ساختار آرشیو نامعتبر است"; write_status "failed" "آرشیو دانلودشده ساختار معتبری نداشت." "$SHA" 1; exit 1; }
tar -czf "$TARBALL" -C "$ROOT" .
rm -rf "$WORK"
echo "release: $TARBALL ($(du -h "$TARBALL" | cut -f1))"

# ── ۵) اجرای مسیر امن موجود: بکاپ → migrate → restart → health → rollback ──
step "اجرای update.sh"
write_status "running" "در حال نصب نسخهٔ تازه روی سرور…" "$SHA"
UPDATER="$BASE/current/deploy/update.sh"
[[ -f "$UPDATER" ]] || { echo "✖ $UPDATER پیدا نشد (نصب ناقص است)"; write_status "failed" "اسکریپت update.sh پیدا نشد." "$SHA" 1; exit 1; }

set +e
bash "$UPDATER" "$TARBALL"
RC=$?
set -e

if [[ $RC -ne 0 ]]; then
  echo "✖ update.sh با کد $RC شکست خورد (بازگشت خودکار انجام شد اگر ممکن بود)"
  echo "   لاگ: $LOG"
  write_status "failed" "بروزرسانی ناموفق بود؛ نسخهٔ قبلی بازگردانده شد. لاگ: $LOG" "$SHA" 1
  exit $RC
fi

# ── ۶) ثبت نسخهٔ موفق ──
printf '%s\n' "$SHA" > "$SHA_FILE"
chmod 644 "$SHA_FILE"
rm -f "$TARBALL"
echo "✓ بروزرسانی کامل شد: $SHA"
write_status "done" "بروزرسانی با موفقیت انجام شد؛ سرور روی نسخهٔ تازه است." "$SHA" 1
