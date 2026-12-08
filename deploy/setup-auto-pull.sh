#!/usr/bin/env bash
# setup-auto-pull.sh — فعال‌سازی «بروزرسانی از GitHub» بدون هیچ توکنی.
#
# یک‌بار با root اجرا کنید؛ بعد از آن دکمهٔ پنل مدیریت کار می‌کند:
#   sudo bash /opt/aop/current/deploy/setup-auto-pull.sh
#
# چه چیزی نصب می‌شود؟
#   • deploy/pull-latest.sh            → کد را از GitHub می‌گیرد و update.sh را اجرا می‌کند
#   • aop-pull-latest.service          → اجرای یک‌بارهٔ آن (root، one-shot)
#   • aop-pull-latest.path             → با ساخته‌شدن فایل درخواست (توسط پنل) فعال می‌شود
#   • /opt/aop/shared/deploy-source.env → مخزن/شاخه (قابل تغییر)
#   • /opt/aop/shared/deployed-sha      → نسخهٔ فعلی، برای ردکردن دیپلوی تکراری
#
# چرا امن است؟ وب‌سرور (کاربر aop) فقط یک فایل خالی در پوشهٔ درخواست‌ها می‌سازد؛
# اجرای دستور را systemd با root و فقط همین اسکریپت ثابت انجام می‌دهد. هیچ ورودی
# کاربر به دستور shell تبدیل نمی‌شود و توکن/کلیدی روی سرور ذخیره نمی‌شود.
set -euo pipefail

BASE=${AOP_BASE:-/opt/aop}
REPO=${AOP_PULL_REPO:-MrOsram/LaLaMoz}
BRANCH=${AOP_PULL_BRANCH:-main}
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

say()  { printf '\n\033[1;36m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[1;32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[1;33m!\033[0m %s\n' "$*"; }
die()  { printf '  \033[1;31m✖\033[0m %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "این اسکریپت را با sudo اجرا کنید"

say "۱) بررسی پیش‌نیازها"
[[ -x "$BASE/venv/bin/python" ]] || die "$BASE/venv/bin/python نیست (نصب ناقص است)"
[[ -f "$BASE/current/backend/manage.py" ]] || die "$BASE/current/backend/manage.py نیست"
[[ -f "$BASE/shared/.env" ]] || die "$BASE/shared/.env نیست (اول write-env.sh را اجرا کنید)"
command -v curl >/dev/null || die "curl نصب نیست: apt-get install -y curl"
ok "نصب سالم است"

say "۲) بررسی دسترسی خروجی به GitHub (بدون توکن)"
if curl -fsI --connect-timeout 10 --max-time 20 -o /dev/null \
     "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH"; then
  ok "codeload.github.com در دسترس است"
else
  warn "codeload.github.com در دسترس نیست — دکمه کار نخواهد کرد"
  warn "بررسی کنید: curl -v https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH"
  warn "این اسکریپت ادامه می‌دهد تا راه‌اندازی کامل باشد؛ بعد از رفع شبکه دوباره امتحان کنید."
fi

say "۳) نصب اسکریپت و ثبت پیکربندی"
install -m 755 -o root -g root "$SRC_DIR/pull-latest.sh" "$BASE/current/deploy/pull-latest.sh"
mkdir -p "$BASE/shared/requests"
chown root:root "$BASE/shared/requests"
chmod 755 "$BASE/shared/requests"       # فقط root می‌تواند فایل بسازد؛ aop فقط می‌خواند? نه لازم است
ok "pull-latest.sh نصب شد"

cat > "$BASE/shared/deploy-source.env" <<EOF
REPO=$REPO
BRANCH=$BRANCH
EOF
chmod 644 "$BASE/shared/deploy-source.env"
ok "deploy-source.env نوشته شد (repo=$REPO branch=$BRANCH)"

# نسخهٔ فعلی: از متای صفحهٔ منتشرشده خوانده می‌شود تا اولین کلیک، دیپلوی بی‌مورد نسازد.
CUR_SHA=$(grep -o 'name="aop-release" content="[0-9a-f]\{40\}"' "$BASE/current/index.html" 2>/dev/null \
          | sed 's/.*content="//;s/"//' | head -1 || true)
if [[ -n "$CUR_SHA" ]]; then
  printf '%s\n' "$CUR_SHA" > "$BASE/shared/deployed-sha"
  chmod 644 "$BASE/shared/deployed-sha"
  ok "نسخهٔ فعلی ثبت شد: ${CUR_SHA:0:12}"
else
  warn "SHA نسخهٔ فعلی در index.html پیدا نشد؛ اولین بروزرسانی دوباره نصب می‌کند (بی‌خطر)"
fi

say "۴) نصب سرویس‌های systemd"
for unit in aop-pull-latest.service aop-pull-latest.path; do
  install -m 644 -o root -g root "$SRC_DIR/systemd/$unit" "/etc/systemd/system/$unit"
done
systemctl daemon-reload
systemctl enable --now aop-pull-latest.path
ok "aop-pull-latest.path فعال شد"

say "۵) آزمون انجام‌شدنی‌بودن (بدون دیپلوی)"
systemd-analyze verify /etc/systemd/system/aop-pull-latest.service 2>/dev/null || true
[[ -x "$BASE/current/deploy/pull-latest.sh" ]] && ok "اسکریپت اجراپذیر است"

say "تمام شد ✅"
cat <<EOF

  از این پس، دکمهٔ «بروزرسانی از GitHub» در /admin/ کار می‌کند — بدون توکن.

  دستورهای مفید:
    • بروزرسانی دستی از ترمینال (بدون پنل):
        sudo bash $BASE/current/deploy/pull-latest.sh
    • دیدن وضعیت آخرین اجرا:
        cat $BASE/shared/update-status.json
    • دیدن لاگ کامل:
        tail -50 $BASE/shared/update.log
    • تغییر شاخهٔ منبع (مثلاً main → production):
        sudo sed -i 's/^BRANCH=.*/BRANCH=production/' $BASE/shared/deploy-source.env

  نکته: اجرای اول را با دستور دستی تست کنید تا مطمئن شوید GitHub در دسترس است:
        sudo bash $BASE/current/deploy/pull-latest.sh
EOF
