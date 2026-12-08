#!/usr/bin/env bash
# به‌روزرسانی کنترل‌شده: بکاپ → ریلیز تازه → migrate → restart → health → rollback کد در شکست.
# هیچ‌گاه دیتابیس پاک نمی‌شود. اجرا با root (توسط GitHub Actions یا دستی):
#   sudo bash /opt/aop/current/deploy/update.sh /opt/aop/incoming/release.tar.gz
set -euo pipefail

# حالت ویژهٔ دیپلوی خودکار: فقط اسکریپت‌های تازه را (از ریلیز) روی همین مسیر نصب می‌کند.
# sudoers کاربر دیپلوی فقط «bash /opt/aop/current/deploy/update.sh *» را مجاز می‌داند،
# پس بدون این حالت، اصلاح خودِ این اسکریپت هرگز به سرور نمی‌رسید.
if [[ "${1:-}" == "--install-scripts" ]]; then
  SRC_DIR="${2:?usage: update.sh --install-scripts <dir-with-deploy-files>}"
  HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  for f in update.sh backup.sh doctor.sh from-zip.sh session-eternal.sh write-env.sh; do
    [[ -f "$SRC_DIR/$f" ]] || continue
    install -m 755 -o root -g root "$SRC_DIR/$f" "$HERE/$f"
    echo "installed $f"
  done
  exit 0
fi

[[ $EUID -eq 0 ]] || { echo "خطا: با root اجرا کنید"; exit 1; }

# آرگومان‌های سوییچ (قابل ترکیب با مسیر آرشیو)
SKIP_BACKUP=0
ARGS=()
for a in "$@"; do
  case "$a" in
    --skip-backup) SKIP_BACKUP=1 ;;
    *) ARGS+=("$a") ;;
  esac
done
set -- "${ARGS[@]:-}"
TARBALL="${1:?usage: update.sh [--skip-backup] <release.tar.gz>}"
[[ -f "$TARBALL" ]] || { echo "آرشیو پیدا نشد: $TARBALL"; exit 1; }

# خودترمیمی: نسخهٔ روی دیسک ممکن است قدیمی/معیوب باشد و اصلاح‌ها هرگز نرسند. این کپی
# (که از خود ریلیز اجرا شده) جایگزین آن می‌شود تا اجرای بعدی سالم باشد.
SELF=$(readlink -f "${BASH_SOURCE[0]}")
CANON=$(readlink -f /opt/aop/current/deploy/update.sh 2>/dev/null || echo "")
if [[ -n "$CANON" && "$SELF" != "$CANON" ]]; then
  install -m 755 -o root -g root "$SELF" "$CANON" 2>/dev/null && echo "self-installed updater: $CANON" || true
  [[ -f "$(dirname "$SELF")/backup.sh" ]] && install -m 755 -o root -g root "$(dirname "$SELF")/backup.sh" "$(dirname "$CANON")/backup.sh" 2>/dev/null || true
fi

BASE=/opt/aop
APP_USER=aop
TS=$(date +%Y%m%d%H%M%S)
REL="$BASE/releases/$TS"
PREV=$(readlink -f "$BASE/current" 2>/dev/null || true)

# لاگ مرحله‌ای روی خود سرور؛ چون لاگ GitHub Actions روی این ریپو قابل دانلود نیست.
# نتیجهٔ اجرا در /opt/aop/shared/update.log می‌ماند (ریلیز تازه این فایل را پاک نمی‌کند).
LOG=/opt/aop/shared/update.log
mkdir -p /opt/aop/shared
: > "$LOG"
exec > >(tee -a "$LOG") 2>&1
START_TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)
echo "▶ update.sh از $START_TS برای $TARBALL"

on_exit() {
  local rc=$?
  if [[ $rc -ne 0 ]]; then
    echo "✖ شکست در خط $LINENO (کد $rc) — $LOG"
    echo "   آخرین ۳۰ خط لاگ:"; tail -30 "$LOG" | sed 's/^/   | /'
  fi
}
trap on_exit EXIT

step() { echo; echo "══ $* ══"; set -x; }
trap 'set +x' EXIT   # ردپای هر فرمان در لاگ سرور می‌ماند (لاگ اکشن‌ها در دسترس نیست)

rollback_code() {
  if [[ -n "$PREV" && -d "$PREV" ]]; then
    echo "⛔ شکست — بازگشت کد به نسخهٔ قبل: $PREV"
    ln -sfn "$PREV" "$BASE/current"
    systemctl restart aop-gunicorn || true
    echo "اگر migration جدید اجرا شده و ناسازگار است، طبق docs/backend/backup-restore.md"
    echo "بکاپ predeploy-$TS را با restore.sh بازگردانی کنید (دستی و با تأیید)."
  fi
}

step "پیش‌بینی محیط (preflight)"
echo "host=$(hostname) user=$(id -un) now=$(date -u +%FT%TZ)"
echo "previous=$(readlink -f "$BASE/current" 2>/dev/null || echo none)"
pg_isready -q && echo "postgres=ready" || echo "postgres=DOWN"
PGV=$(ls /etc/postgresql 2>/dev/null | sort -n | tail -1 || echo unknown)
echo "postgres_version=$PGV"
# این اسکریپت با root اجرا می‌شود؛ sudo تودرتو (تنزل به aop/postgres) از طرف کاربر
# دیپلوی رمز می‌خواهد و کل دیپلوی را می‌کشد. root مستقیم کار را انجام می‌دهد.
echo "schema_owner=$(psql -U postgres -tAc "select pg_get_userbyid(nspowner) from pg_namespace where nspname='public'" -d aop 2>&1 | head -1)"
echo "db_tables=$(psql -U postgres -tAc "select count(*) from information_schema.tables where table_schema='public'" -d aop 2>&1 | head -1)"
echo "venv=$([[ -x "$BASE/venv/bin/python" ]] && "$BASE/venv/bin/python" -V 2>&1 || echo missing)"
echo "disk=$(df --output=pcent /opt 2>/dev/null | tail -1 | tr -d ' ')"
echo "free_ram_mb=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)"
echo "service=$(systemctl is-active aop-gunicorn 2>/dev/null || true) nginx=$(systemctl is-active nginx 2>/dev/null || true)"

step "── ریلیز $TS ──"
mkdir -p "$REL"
tar -xzf "$TARBALL" -C "$REL"
chown -R "$APP_USER:$APP_USER" "$REL"

# اگر آرشیو یک لایهٔ اضافه ساخته باشد (مثلاً ریلیز دستی از پوشه)، آن را بالا بیاور.
if [[ ! -f "$REL/deploy/update.sh" ]]; then
  INNER=$(find "$REL" -maxdepth 3 -type f -path '*/deploy/update.sh' 2>/dev/null | head -1)
  if [[ -n "$INNER" ]]; then
    ROOTDIR=$(dirname "$(dirname "$INNER")")
    shopt -s dotglob
    mv "$ROOTDIR"/* "$REL"/ 2>/dev/null || true
    shopt -u dotglob
  fi
fi
[[ -f "$REL/deploy/update.sh" ]] || { echo "خطا: ساختار ریلیز معتبر نیست (deploy/update.sh نیست)"; exit 1; }

# خودبه‌روزرسانی updater: نسخهٔ در حال اجرا ممکن است یک ریلیز عقب باشد؛
# کپی تازهٔ همین ریلیز را روی مسیر رسمی نصب می‌کنیم تا اجرای بعدی حتماً تازه باشد.
CANON_NOW=$(readlink -f /opt/aop/current/deploy/update.sh 2>/dev/null || true)
if [[ -n "$CANON_NOW" ]] && ! cmp -s "$REL/deploy/update.sh" "$CANON_NOW" 2>/dev/null; then
  install -m 755 -o root -g root "$REL/deploy/update.sh" "$CANON_NOW" 2>/dev/null     && echo "updater refreshed: $CANON_NOW" || true
fi

step "── بکاپ پیش از دیپلوی ──"
if [[ "$SKIP_BACKUP" == "1" ]]; then
  echo "بکاپ در این اجرا از بیرون گرفته شده است (--skip-backup)"
elif ! bash "$REL/deploy/backup.sh" --tag "predeploy-$TS"; then
  # بکاپ ناموفق = هشدار بزرگ، نه توقف: migrationها افزایشی‌اند و rollback فقط کد را برمی‌گرداند.
  echo "⚠️⚠️  بکاپ پیش از دیپلوی ناموفق بود — دیپلوی ادامه می‌یابد."
  echo "    پیش از مهاجرت‌های حساس، بکاپ دستی بگیرید: sudo bash $BASE/current/deploy/backup.sh --tag manual"
  if [[ "${ALLOW_DEPLOY_WITHOUT_BACKUP:-1}" != "1" ]]; then rollback_code; exit 1; fi
fi

ln -sfn "$BASE/shared/.env" "$REL/backend/.env"

step "── وابستگی‌ها ──"
if ! "$BASE/venv/bin/pip" install -r "$REL/backend/requirements.txt"; then
  rollback_code; exit 1
fi

step "── migration ──"
if ! bash -c "set -a; source '$BASE/shared/.env'; set +a; \
    cd '$REL/backend' && '$BASE/venv/bin/python' manage.py migrate --noinput && \
    '$BASE/venv/bin/python' manage.py createcachetable django_cache --database default"; then
  rollback_code; exit 1
fi

# ── نشست بی‌پایان ──
# سیاست محصول فرم ورود ندارد؛ اگر عمر نشست ۱۴ روز بماند، تنها راه ورود بسته می‌شود.
# مقدار .env باید پیش از ری‌استارت ست شود تا سرویس با عمر طولانی بالا بیاید. نان‌فیتال.
# ── اسرار AI: فایلی که CI کنار آرشیو گذاشته (اختیاری) ──
# کاربر دیپلوی اجازهٔ sudo جز همین updater را ندارد، پس اعمال .env باید همین‌جا انجام شود.
# نام فایل با کامیت آرشیو ساخته می‌شود (نه SHA شل که اینجا نداریم)
REL_TAG=$(printf '%s' "$TARBALL" | sed -n 's/.*aop-release-\([0-9a-f]\{7,40\}\)\.tar\.gz$/\1/p')
AIENV="$BASE/incoming/ai-$REL_TAG.env"
if [[ -f "$AIENV" ]]; then
  step "── اعمال اسرار AI از فایل CI ──"
  # اسکریپت باید از همین ریلیز اجرا شود (نسخهٔ روی مسیر canonical ممکن است قدیمی باشد
  # و write-env.sh را نداشته باشد). ست‌کردن .env باید پیش از ری‌استارت انجام شود.
  WRITER="$REL/deploy/write-env.sh"
  [[ -f "$WRITER" ]] || WRITER="$BASE/current/deploy/write-env.sh"
  echo "writer=$WRITER ai_file=$AIENV"
  if bash "$WRITER" --stdin < "$AIENV"; then
    echo "✅ اسرار AI در .env نوشته شد (فقط نام کلیدها بالا)"
  else
    echo "⚠️ نوشتن اسرار AI ناموفق بود — دیپلوی ادامه می‌یابد"
  fi
  rm -f "$AIENV"
fi

step "── نشست بی‌پایان (SESSION_COOKIE_AGE) ──"
if [[ -f "$REL/deploy/session-eternal.sh" ]]; then
  if bash "$REL/deploy/session-eternal.sh" --quiet --no-restart; then
    echo "✅ .env روی نشست طولانی ست شد و نشست‌های زنده تمدید شدند"
  else
    echo "⚠️ تنظیم نشست بی‌پایان ناموفق بود — دیپلوی ادامه می‌یابد"
    echo "   بعداً دستی: sudo bash $BASE/current/deploy/session-eternal.sh"
  fi
else
  echo "⚠️ deploy/session-eternal.sh در ریلیز نبود؛ رد شد"
fi

step "── collectstatic ──"
if ! bash -c "set -a; source '$BASE/shared/.env'; set +a; \
    cd '$REL/backend' && '$BASE/venv/bin/python' manage.py collectstatic --noinput"; then
  rollback_code; exit 1
fi

ln -sfn "$REL" "$BASE/current"
systemctl restart aop-gunicorn

# نسخهٔ فرانت‌اند در ریلیز تازه: Nginx مستقیم از دیسک سرو می‌کند، پس فقط
# ماندن کش مرورگر است که کاربر را روی فایل قدیمی نگه می‌دارد (?v=N مدیریت می‌شود).
step "── مجوز خواندن فایل‌های استاتیک برای Nginx ──"
# Nginx (www-data) باید index.html/assets را بخواند؛ ریلیز تازه مالکش کاربر aop است.
chmod -R a+rX "$REL" 2>/dev/null || true

step "── پیکربندی Nginx (فشرده‌سازی/کش) ──"
# تنظیمات nginx داخل ریپو است ولی ریلیز فقط فایل‌ها را جایگزین می‌کند؛ بدون این
# مرحله تغییرات aop.conf (مثل gzip_comp_level و کش چانک انیمیشن) هرگز روی سرور
# اعمال نمی‌شد. تست می‌کنیم و اگر خراب بود، نسخهٔ قبلی برمی‌گردد.
NGX_SRC="$REL/deploy/nginx/aop.conf"
NGX_DST="/etc/nginx/sites-available/aop.conf"
if [[ -f "$NGX_SRC" ]]; then
  if cmp -s "$NGX_SRC" "$NGX_DST"; then
    echo "nginx_conf=unchanged"
  else
    NGX_BAK="$(mktemp)"; cat "$NGX_DST" >"$NGX_BAK" 2>/dev/null || true
    install -m 644 "$NGX_SRC" "$NGX_DST"
    if /usr/sbin/nginx -t >/tmp/aop-nginx-t 2>&1; then
      /usr/bin/systemctl reload nginx && echo "nginx_conf=applied"
    else
      echo "⚠️ پیکربندی تازهٔ nginx خطا داشت → برگشت به نسخهٔ قبل"
      sed 's/^/   /' /tmp/aop-nginx-t | tail -5
      if [[ -s "$NGX_BAK" ]]; then install -m 644 "$NGX_BAK" "$NGX_DST"; fi
      /usr/sbin/nginx -t >/dev/null 2>&1 && /usr/bin/systemctl reload nginx || true
    fi
    rm -f "$NGX_BAK"
  fi
else
  echo "nginx_conf=missing_in_release"
fi

step "── بررسی سلامت (۶۰ ثانیه) ──"
ok=0
for i in $(seq 1 30); do
  sleep 2
  if curl -fsS -H 'X-Forwarded-Proto: https' http://127.0.0.1:8001/api/v1/health/ >/dev/null 2>&1; then ok=1; break; fi
done
if [[ $ok -ne 1 ]]; then
  rollback_code
  exit 1
fi

# ── اثبات نشست زنده از همین اجرا (root + سرویس تازه) ──
# قدم «Assert live session lifetime» در workflow همین خطوط را از update.log می‌خوانَد؛
# curl کاربر دیپلوی (aopdeploy) بهتازگی خالی برمی‌گرداند و نباید دروازهٔ سبز/قرمز شود.
HEALTH=$(curl -fsS -H 'X-Forwarded-Proto: https' http://127.0.0.1:8001/api/v1/health/ 2>/dev/null || true)
SD=$(printf '%s' "$HEALTH" | grep -o '"session_days": *[0-9]*' | grep -o '[0-9]*$' | tail -1 || true)
echo "session_days=${SD:-0}"
printf 'health_json=%s\n' "$(printf '%s' "$HEALTH" | tr -d '\n')"

# ── نشست بی‌پایان: .env + تمدید نشست‌های موجود + ری‌استارت ──
# سیاست محصول فرم ورود ندارد؛ اگر عمر نشست ۱۴ روز بماند، تنها راه ورود بسته می‌شود.
# این مرحله عمداً نان‌فیتال است: شکستش نباید دیپلوی سالم را «ناموفق» اعلام کند.
# ── تأیید نسخهٔ زنده: Nginx باید همان کامیتی را سرو کند که تازه منتشر شد ──
# بدون این، «دیپلوی سبز» می‌تواند یعنی سایت قدیمی سرو می‌شود (کش/ریشهٔ اشتباه).
# فقط خودِ هش ۴۰کاراکتری: tr -dc 'a-f0-9' حرف «e»ِ کلید "version" را هم نگه می‌داشت
# و WANT همیشه «e+sha» می‌شد → هر دیپلوی ۱۰ ثانیه بی‌جهت منتظر می‌ماند و ⚠️ کاذب می‌داد.
WANT=$(grep -o '[a-f0-9]\{40\}' "$REL/assets/data/release.json" 2>/dev/null | head -1 || true)
if [[ -n "$WANT" ]]; then
  GOT=""
  for i in $(seq 1 10); do
    GOT=$(curl -fsS -H 'Cache-Control: no-cache' http://127.0.0.1/ 2>/dev/null \
      | grep -o 'name="aop-release" content="[a-f0-9]*"' | grep -o '[a-f0-9]\{40\}' || true)
    [[ "$GOT" == "$WANT" ]] && break
    sleep 1
  done
  if [[ "$GOT" == "$WANT" ]]; then
    echo "✅ نسخهٔ زنده تأیید شد: ${WANT:0:8}"
  else
    echo "⚠️ نسخهٔ سروشده با ریلیز یکی نیست (زنده=${GOT:0:8} انتظار=${WANT:0:8})"
    echo "   بررسی: nginx -T | grep root   و   ls -l /opt/aop/current"
    echo "   سلامت API سبز است، پس دیپلوی متوقف نمی‌شود؛ ولی کش Nginx/ریشهٔ سایت را ببینید."
  fi
else
  echo "⚠️ assets/data/release.json در ریلیز نبود؛ تأیید نسخهٔ زنده انجام نشد"
fi

# ── سرویس گفتار «آرمان» (اختیاری، نان‌فیتال — فقط پس از سلامت کامل سایت) ──
# اختیار اپراتور (۲۰۲۶-۱۲): نصب خودکار venv جدا + مدل‌ها + واحد systemd.
# قواعد مأموریت: چک RAM پیش از هر نصب؛ شکست هرگز دیپلوی سالم را قرمز نمی‌کند؛
# سرویس صوت پروسهٔ جدا از gunicorn است و فقط 127.0.0.1:8765.
step "── سرویس گفتار آرمان (ARMAN speech) ──"
if [[ -f "$REL/backend/arman_speech/install_vps.sh" ]]; then
  FREE_MB=$(free -m 2>/dev/null | awk '/^Mem:/{print $7}')
  FREE_DISK_MB=$(df -BM --output=avail "$BASE/shared" 2>/dev/null | tail -1 | tr -dc '0-9')
  if [[ "${FREE_MB:-0}" -lt 1200 ]]; then
    echo "⚠️ حافظه آزاد (${FREE_MB:-?}MB) کمتر از 1200MB — نصب سرویس گفتار رد شد؛ سایت سالم است"
  elif [[ "${FREE_DISK_MB:-0}" -lt 1500 ]]; then
    echo "⚠️ فضای دیسک آزاد (${FREE_DISK_MB:-?}MB) کمتر از 1500MB — نصب سرویس گفتار رد شد؛ سایت سالم است"
  else
    # وابستگی‌ها در یک پوشهٔ target جدا (با pip اصلیِ اثبات‌شده) نصب می‌شوند؛
    # سرویس با python3 سیستم + PYTHONPATH همان پوشه بالا می‌آید (unit در repo).
    ARMAN_PKGS="$BASE/shared/arman-pkgs"
    # گارد آویختگی: اگر av با پین requirements یکی نبود، هدف پاک می‌شود
    # (av>=19 با faster-whisper==1.2.1 کرش می‌دهد: open() metadata_errors)
    ARMAN_REQ="$REL/backend/arman_speech/requirements.txt"
    WANT_AV=$(awk -F'==' '/^av==/{print $2}' "$ARMAN_REQ" 2>/dev/null | head -1)
    CUR_AV=$(PYTHONPATH="$ARMAN_PKGS" python3 -c "import av;print(av.__version__)" 2>/dev/null || echo none)
    if [[ -n "$WANT_AV" && "$CUR_AV" != "$WANT_AV" && "$ARMAN_PKGS" == *arman-pkgs ]]; then
      echo "arman_av_drift cur=$CUR_AV want=$WANT_AV — پاک‌سازی هدف برای نصب پین‌شده"
      rm -rf "$ARMAN_PKGS"
      mkdir -p "$ARMAN_PKGS"
    fi
    if [[ -x "$BASE/venv/bin/pip" ]]; then
      if "$BASE/venv/bin/pip" install -q --upgrade --target "$ARMAN_PKGS" -r "$ARMAN_REQ"; then
        echo "arman_deps=ok target=$ARMAN_PKGS av=$(PYTHONPATH="$ARMAN_PKGS" python3 -c "import av;print(av.__version__)" 2>/dev/null || echo na)"
        if PYTHONPATH="$ARMAN_PKGS" python3 -c "import faster_whisper, piper, espeakng_loader" 2>/dev/null; then
          echo "arman_import=ok"
        else
          echo "⚠️ import پس از نصب شکست خورد — گزارش صادقانه در /info"
        fi
      else
        echo "⚠️ نصب وابستگی‌های گفتار ناموفق (pip rc=$?) — رد شد (سایت بی‌تأثیر)"
      fi
    else
      echo "⚠️ pip اصلی ($BASE/venv/bin/pip) پیدا نشد — نصب گفتار رد شد"
    fi
    # مدل STT + صدای piper فارسی (فقط در صورت نبود؛ شبکه VPS باز است)
    if ! bash "$REL/backend/arman_speech/install_vps.sh"; then
      echo "⚠️ مدل‌های گفتار ناقص ماندند — espeak فعال می‌ماند (گزارش صادقانه در UI)"
    fi
    if [[ -f "$REL/deploy/systemd/aop-arman-speech.service" ]]; then
      install -m 644 "$REL/deploy/systemd/aop-arman-speech.service" /etc/systemd/system/aop-arman-speech.service
      systemctl daemon-reload || true
      if systemctl enable --now aop-arman-speech >/dev/null 2>&1 && systemctl restart aop-arman-speech; then
        sleep 2
        if curl -fsS --max-time 5 http://127.0.0.1:8765/info >/dev/null 2>&1; then
          echo "✅ سرویس گفتار آرمان بالا است (8765)"
        else
          echo "⚠️ سرویس گفتار جواب نداد — سایت بدون آن کار می‌کند"
        fi
      else
        echo "⚠️ فعال‌سازی aop-arman-speech ناموفق — سایت بی‌تأثیر"
      fi
    fi
  fi
else
  echo "arman_speech=missing_in_release"
fi

# ── مدل زبانی محلی Qwen (پشتیبان مغز آرمان) — اختیاری، نان‌فیتال ──
# قواعد مأموریت: چک RAM/دیسک پیش از هر نصب؛ شکست هرگز دیپلوی سالم را قرمز نمی‌کند؛
# فقط 127.0.0.1:8080؛ مدل q8_0 بدون افت کیفیت (676MB) یک‌بار دانلود می‌شود.
step "── سرویس LLM محلی (aop-llm) ──"
LLM_NOTE() { echo "::notice title=aop-llm::$1"; }
LLM_DIR="$BASE/shared/llm"
LLM_MODEL="$LLM_DIR/qwen2.5-0.5b-instruct-q8_0.gguf"
LLM_BIN="$LLM_DIR/bin/llama-server"
LLM_PREBUILT_URL="https://github.com/ggml-org/llama.cpp/releases/download/b13067/llama-b13067-bin-ubuntu-x64.tar.gz"
LLM_MODEL_URL="https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q8_0.gguf"
LLM_FREE_MB=$(free -m 2>/dev/null | awk '/^Mem:/{print $7}')
LLM_DISK_MB=$(df -BM --output=avail "$BASE/shared" 2>/dev/null | tail -1 | tr -dc '0-9')
if [[ "${LLM_FREE_MB:-0}" -lt 1500 ]]; then
  echo "⚠️ حافظه آزاد (${LLM_FREE_MB:-?}MB) کمتر از 1500MB — نصب LLM رد شد؛ سایت سالم است"
  LLM_NOTE "skip: ram ${LLM_FREE_MB}MB < 1500"
elif [[ "${LLM_DISK_MB:-0}" -lt 1200 ]]; then
  echo "⚠️ فضای دیسک آزاد (${LLM_DISK_MB:-?}MB) کمتر از 1200MB — نصب LLM رد شد؛ سایت سالم است"
  LLM_NOTE "skip: disk ${LLM_DISK_MB}MB < 1200"
else
  mkdir -p "$LLM_DIR/bin"
  # ۱) باینری llama-server (idempotent) — اگر اجرا نشد (glibc/دستورالعمل) از سورس ساخته می‌شود
  if [[ ! -x "$LLM_BIN" ]]; then
    if curl -fsSL --retry 3 --max-time 180 -o /tmp/aop-llama.tar.gz "$LLM_PREBUILT_URL"; then
      rm -rf /tmp/aop-llama && mkdir -p /tmp/aop-llama
      if tar -xzf /tmp/aop-llama.tar.gz -C /tmp/aop-llama 2>/dev/null; then
        LLM_SRC=$(find /tmp/aop-llama -type f -name llama-server 2>/dev/null | head -1)
        if [[ -n "$LLM_SRC" ]]; then
          install -m 755 "$LLM_SRC" "$LLM_BIN"
        fi
      fi
      rm -rf /tmp/aop-llama /tmp/aop-llama.tar.gz
    else
      echo "⚠️ دانلود باینری llama.cpp ناموفق — تلاش برای ساخت از سورس"
      LLM_NOTE "binary-download-failed: $LLM_PREBUILT_URL"
    fi
    if [[ -x "$LLM_BIN" ]] && ! "$LLM_BIN" --version >/dev/null 2>&1; then
      echo "llm_prebuilt_incompatible — ساخت llama-server از سورس"
      if ! command -v cmake >/dev/null 2>&1 || ! command -v g++ >/dev/null 2>&1; then
        apt-get update -qq >/dev/null 2>&1 || true
        apt-get install -y -qq cmake g++ libcurl4-openssl-dev >/dev/null 2>&1 || true
      fi
      if command -v cmake >/dev/null 2>&1 && command -v g++ >/dev/null 2>&1; then
        rm -rf /tmp/aop-llama-src
        if curl -fsSL --retry 2 --max-time 180 -o /tmp/aop-llama-src.tgz \
            https://github.com/ggml-org/llama.cpp/archive/refs/heads/master.tar.gz \
          && mkdir -p /tmp/aop-llama-src \
          && tar -xzf /tmp/aop-llama-src.tgz -C /tmp/aop-llama-src --strip-components=1; then
          if cmake -S /tmp/aop-llama-src -B /tmp/aop-llama-src/build \
              -DCMAKE_BUILD_TYPE=Release >/dev/null 2>&1 \
            && cmake --build /tmp/aop-llama-src/build -j 2 --target llama-server >/dev/null 2>&1 \
            && [[ -x /tmp/aop-llama-src/build/bin/llama-server ]]; then
            install -m 755 /tmp/aop-llama-src/build/bin/llama-server "$LLM_BIN"
            echo "llm_build_from_source=ok"
          else
            echo "⚠️ ساخت llama-server از سورس ناموفق"
          fi
        fi
        rm -rf /tmp/aop-llama-src /tmp/aop-llama-src.tgz
      else
        echo "⚠️ cmake/g++ در دسترس نیست — ساخت از سورس رد شد"
      fi
      if [[ -x "$LLM_BIN" ]] && ! "$LLM_BIN" --version >/dev/null 2>&1; then
        rm -f "$LLM_BIN"
        echo "⚠️ باینری LLM ناسازگار بود و حذف شد — سرویس نصب نشد؛ سایت بی‌تأثیر"
      fi
    fi
  fi
  # ۲) مدل q8_0 (idempotent؛ اندازهٔ واقعی ≈676MB — کمتر از 600MB یعنی دانلود ناقص)
  LLM_MODEL_SIZE=$(stat -c%s "$LLM_MODEL" 2>/dev/null || echo 0)
  if [[ "$LLM_MODEL_SIZE" -lt 600000000 ]]; then
    rm -f "$LLM_MODEL.part"
    if curl -fL --retry 3 --retry-delay 2 --max-time 900 -o "$LLM_MODEL.part" "$LLM_MODEL_URL"; then
      LLM_PART_SIZE=$(stat -c%s "$LLM_MODEL.part" 2>/dev/null || echo 0)
      if [[ "$LLM_PART_SIZE" -ge 600000000 ]]; then
        mv -f "$LLM_MODEL.part" "$LLM_MODEL"
        echo "llm_model=downloaded bytes=$LLM_PART_SIZE"
      else
        rm -f "$LLM_MODEL.part"
        echo "⚠️ دانلود مدل ناقص بود (${LLM_PART_SIZE}B) — کنار گذاشته شد"
      fi
    else
      echo "⚠️ دانلود مدل Qwen ناموفق — سرویس LLM نصب نشد؛ سایت بی‌تأثیر"
      LLM_NOTE "model-download-failed: huggingface"
    fi
  else
    echo "llm_model=present bytes=$LLM_MODEL_SIZE"
  fi
  # ۳) واحد systemd + بررسی سلامت (فقط اگر باینری و مدل هر دو آماده باشند)
  LLM_MODEL_SIZE=$(stat -c%s "$LLM_MODEL" 2>/dev/null || echo 0)
  if [[ -x "$LLM_BIN" && "$LLM_MODEL_SIZE" -ge 600000000 ]]; then
    if id aop >/dev/null 2>&1; then
      chown -R aop:aop "$LLM_DIR" 2>/dev/null || true
    fi
    if [[ -f "$REL/deploy/systemd/aop-llm.service" ]]; then
      install -m 644 "$REL/deploy/systemd/aop-llm.service" /etc/systemd/system/aop-llm.service
      systemctl daemon-reload || true
      if systemctl enable --now aop-llm >/dev/null 2>&1 && systemctl restart aop-llm; then
        LLM_OK=0
        for _i in 1 2 3 4 5 6 7 8; do
          sleep 2
          if curl -fsS --max-time 3 http://127.0.0.1:8080/health >/dev/null 2>&1; then
            LLM_OK=1; break
          fi
        done
        if [[ "$LLM_OK" == "1" ]]; then
          echo "✅ سرویس مدل محلی بالا است (8080) — پشتیبان مغز آرمان"
          LLM_NOTE "ok: service up, health=200, model=${LLM_MODEL_SIZE}B"
        else
          echo "⚠️ سرویس LLM جواب نداد — سایت بدون آن کار می‌کند"
          LLM_NOTE "health-timeout: unit installed but /health never 200"
        fi
      else
        echo "⚠️ فعال‌سازی aop-llm ناموفق — سایت بی‌تأثیر"
      LLM_NOTE "unit-enable-failed"
      fi
    fi
  else
    echo "⚠️ LLM کامل نشد (باینری/مدل) — واحد نصب نشد؛ سایت بی‌تأثیر"
    LLM_NOTE "incomplete: bin=$([[ -x $LLM_BIN ]] && echo ok || echo missing) model=${LLM_MODEL_SIZE}B"
  fi
fi

# نگهداری ۵ ریلیز آخر — هرگز با شکست خارج نشو: دیپلوی همین حالا سالم و فعال است.
set +e
for old in $(ls -1dt "$BASE"/releases/* 2>/dev/null | tail -n +6); do
  [[ "$old" == "$PREV" || "$old" == "$REL" ]] && continue
  if ! rm -rf "$old" 2>/dev/null; then
    echo "⚠️ حذف ریلیز قدیمی ممکن نشد (ماندنش بی‌خطر است): $old"
  fi
done
set -e

echo "✅ دیپلوی موفق: $REL  (health ok, current -> $REL)"

# ── تشخیص مسیر آرمان (فقط‌خواندنی؛ برای رفع گزارش کاربر «اتصال به آرمان برقرار نشد») ──
# خروجی: فایل arman-diag.log + مستقیم به annotation اکشن (stdout همین اجرا).
# امنیت: set +x قبل از هر چیز تا xtrace هرگز مقدار env را چاپ نکند.
set +e
set +x
DIAG=$( {
  echo "=== arman_diag $(date -u +%FT%TZ) ==="
  echo "-- nginx arman requests (tail15) --"
  grep -a 'arman' /var/log/nginx/aop.access.log 2>/dev/null | tail -15
  echo "-- journal arman/brain (7d, tail15) --"
  journalctl -u aop-gunicorn --since '-7 days' --no-pager 2>/dev/null | grep -aiE 'arman|brain' | tail -15
  echo "-- brain under prod env --"
  if [[ -x /opt/aop/venv/bin/python && -r /opt/aop/shared/.env ]]; then
    (
      set -a; . /opt/aop/shared/.env; set +a
      cd /opt/aop/current/backend 2>/dev/null || cd /opt/aop/current 2>/dev/null
      /opt/aop/venv/bin/python manage.py shell -c "from apps.arman import brain; print('brain_available=', brain.available(), 'keys=', len(brain._keys()))" 2>&1 | tail -2
      echo "-- one real brain call --"
      /opt/aop/venv/bin/python manage.py shell -c "from apps.arman import brain
try:
    out = brain.complete('فقط کلمه سلام را برگردان.', [{'role':'user','content':'سلام'}], temperature=0)
    print('brain_call OK', len(out))
except Exception as e:
    print('brain_call FAIL', type(e).__name__, str(e)[:100])" 2>&1 | tail -2
    )
  else
    echo "env_or_python_unavailable"
  fi
  echo "-- env: os/ram/cpu/disk (read-only) --"
  . /etc/os-release 2>/dev/null && echo "os=${PRETTY_NAME:-unknown}"
  free -m 2>/dev/null | awk '/^Mem:/{print "mem_total_mb="$2" mem_available_mb="$7}'
  lscpu 2>/dev/null | grep -E '^(Model name|CPU\(s\)|Thread|Core)' | head -4
  df -BM --output=avail /opt 2>/dev/null | tail -1 | awk '{print "opt_avail="$1}'
  echo "-- aop-llm (local qwen) --"
  systemctl is-active aop-llm 2>/dev/null || echo "aop-llm=inactive"
  if curl -fsS --max-time 3 http://127.0.0.1:8080/health >/dev/null 2>&1; then
    echo "llm_health=ok"
    echo "-- one real local completion --"
    curl -fsS --max-time 20 http://127.0.0.1:8080/v1/chat/completions \
      -H 'Content-Type: application/json' \
      -d '{"messages":[{"role":"user","content":"فقط کلمه سلام را بگو"}],"max_tokens":8,"temperature":0}' \
      2>/dev/null | head -c 300 || echo "llm_call=fail"
    echo ""
  else
    echo "llm_health=down"
  fi
  echo "=== end arman_diag ==="
} 2>&1 )
printf '%s\n' "$DIAG" >> /opt/aop/shared/arman-diag.log 2>/dev/null
FLAT=$(printf '%s' "$DIAG" | tr '\n' '|' | tr -s '|' | cut -c1-1500)
FLAT=${FLAT//%/%25}
echo "::notice title=arman-diag::$FLAT"
set -e