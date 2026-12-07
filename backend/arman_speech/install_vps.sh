#!/usr/bin/env bash
# install_vps.sh — نصب مدل‌های گفتار آرمان روی VPS (شبکه VPS باز است؛ sandbox نه).
# فقط و فقط با اجرای اپراتور (دستور Command1: بدون تغییر سرویس/شبکه بدون مجوز).
# خروجی صادقانه: چه چیزی نصب شد، چه چیزی نشد؛ شکست = خطای غیرصفر + پیام،
# ولی سایت/سرویس صوت با espeak فعال می‌ماند (gunicorn به این اسکریپت وابسته نیست).
#
# منابع (به ترتیب؛ چون huggingface روی برخی شبکه‌ها — مثلاً ایران — در دسترس نیست):
#   STT: HuggingFace → قطعات npm registry (بازسازی + sha256)
#   TTS: HuggingFace → release گیت‌هاب (zip صدای piper فارسی)
set -u

SHARED="${ARMAN_SHARED_DIR:-/opt/aop/shared}"
MODELS="$SHARED/arman-models"
STT_DIR="$MODELS/faster-whisper-small"
mkdir -p "$MODELS"

log() { printf '[arman-install] %s\n' "$*"; }

# ── 1) مدل STT (faster-whisper-small CT2) ────────────────────────────────
stt_ok() { [ -f "$STT_DIR/model.bin" ] && [ -f "$STT_DIR/config.json" ] && [ -s "$STT_DIR/model.bin" ]; }

verify_stt_sha() {
  # sha256 ترجیحاً از خود بستهٔ npm (model.sha256 در p0)
  local sha_file="$STT_DIR/.npm-sha256"
  [ -f "$sha_file" ] || return 0  # بدون فایل sha → صرفاً وجود فایل‌ها را قبول می‌کنیم و یادداشت می‌کنیم
  local want got
  want=$(awk '{print $1}' "$sha_file" | head -1)
  got=$(sha256sum "$STT_DIR/model.bin" | awk '{print $1}')
  if [ "$want" = "$got" ]; then log "STT: sha256 تأیید شد"; return 0; fi
  log "STT: sha256 نادرست است (want=$want got=$got) — پاک می‌شود"
  rm -f "$STT_DIR/model.bin"
  return 1
}

install_stt() {
  if stt_ok; then
    log "STT: از قبل موجود است ($(du -sh "$STT_DIR" 2>/dev/null | cut -f1)) — رد می‌شوم"
    return 0
  fi
  rm -rf "$STT_DIR"; mkdir -p "$STT_DIR"

  # ── منبع A: HuggingFace ──
  log "STT: تلاش A — HuggingFace Systran/faster-whisper-small…"
  local ok_a=1
  if command -v curl >/dev/null 2>&1; then
    local base="https://huggingface.co/Systran/faster-whisper-small/resolve/main"
    local f
    for f in config.json model.bin vocabulary.json tokenizer.json preprocessor_config.json; do
      if ! curl -fL --retry 2 --connect-timeout 10 --max-time 600 -o "$STT_DIR/$f" "$base/$f"; then ok_a=0; break; fi
    done
    [ "$ok_a" = 1 ] && stt_ok || ok_a=0
  else
    ok_a=0
  fi
  if [ "$ok_a" = 1 ]; then log "STT: نصب از HF شد ($(du -sh "$STT_DIR" | cut -f1))"; return 0; fi
  log "STT: منبع A (HF) ناموفق — تلاش B (npm registry)…"

  # ── منبع B: قطعات npm (در sandbox بازسازی+sha تأیید شده) ──
  rm -rf "$STT_DIR"; mkdir -p "$STT_DIR"
  local i tgz
  for i in 0 1 2 3; do
    tgz="/tmp/whisper-p$i.tgz"
    if ! curl -fL --retry 2 --connect-timeout 10 --max-time 600 -o "$tgz" \
        "https://registry.npmjs.org/@skillninja/shortmovie-telop-model-p$i/-/shortmovie-telop-model-p$i-1.0.0.tgz"; then
      log "STT: دانلود قطعه p$i ناموفق"; rm -f "$tgz"; return 1
    fi
    tar -xzf "$tgz" -C /tmp || { log "STT: باز کردن p$i ناموفق"; rm -f "$tgz"; return 1; }
    # پوشه استخراجشده package/ نام دارد
    if [ -d /tmp/package ]; then
      if [ "$i" = 0 ]; then
        cp -f /tmp/package/model.sha256 "$STT_DIR/.npm-sha256" 2>/dev/null || true
        cp -f /tmp/package/*.json "$STT_DIR/" 2>/dev/null || true
      fi
      if [ -f /tmp/package/model.bin.part$i ] || [ -f /tmp/package/model.bin ]; then
        if [ -f /tmp/package/model.bin ]; then
          cp -f /tmp/package/model.bin "$STT_DIR/model.bin"
        else
          cat /tmp/package/model.bin.part$i >> "$STT_DIR/model.bin"
        fi
      fi
      rm -rf /tmp/package
    fi
    rm -f "$tgz"
  done
  # تکمیل: ممکن است model.bin به‌صورت کلی در یکی از قطعه‌ها باشد — بررسی نهایی
  if stt_ok && verify_stt_sha; then
    log "STT: نصب از npm شد ($(du -sh "$STT_DIR" | cut -f1))"
    return 0
  fi
  log "STT: هیچ منبعی جواب نداد — espeak/متنی ادامه می‌دهد"
  return 1
}

# ── 2) صدای piper فارسی (P2) ────────────────────────────────────────────
install_tts() {
  if ls "$MODELS"/fa_*.onnx >/dev/null 2>&1; then
    log "TTS: صدای fa از قبل موجود است — رد می‌شوم"
    return 0
  fi
  command -v curl >/dev/null 2>&1 || { log "TTS: curl نیست — espeak فعال می‌ماند"; return 1; }
  local out="$MODELS/fa_IR-gyro-medium.onnx"
  local ok=0

  # ── منبع A: HuggingFace ──
  log "TTS: تلاش A — HF rhasspy/piper-voices…"
  if curl -fL --retry 2 --connect-timeout 10 --max-time 600 -o "$out" \
      "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/fa/fa_IR/gyro/medium/fa_IR-gyro-medium.onnx" \
     && [ -s "$out" ]; then
    ok=1
    curl -fL --retry 2 --connect-timeout 10 --max-time 120 -o "$out.json" \
      "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/fa/fa_IR/gyro/medium/fa_IR-gyro-medium.onnx.json" || true
  fi

  # ── منبع B: release گیت‌هاب (zip mana) ──
  if [ "$ok" != 1 ]; then
    log "TTS: منبع A ناموفق — تلاش B — release گیت‌هاب (mana)…"
    local zip="/tmp/fa-piper.zip"
    if curl -fL --retry 2 --connect-timeout 10 --max-time 600 -o "$zip" \
        "https://github.com/darkpsychichere-ui/mana-persian-piper-sherpa-onnx/releases/download/v1.0.0/vits-piper-fa_IR-mana-medium.zip"; then
      if python3 - "$zip" "$MODELS" <<'PY' 2>/dev/null
import sys, zipfile, os
z = zipfile.ZipFile(sys.argv[1]); dst = sys.argv[2]
onnx = [n for n in z.namelist() if n.endswith('.onnx')]
cfg = [n for n in z.namelist() if n.endswith('.onnx.json')]
if not onnx: sys.exit(1)
with open(os.path.join(dst, 'fa_IR-mana-medium.onnx'), 'wb') as f: f.write(z.read(onnx[0]))
if cfg:
    with open(os.path.join(dst, 'fa_IR-mana-medium.onnx.json'), 'wb') as f: f.write(z.read(cfg[0]))
PY
      then ok=1; fi
    fi
    rm -f "$zip"
  fi

  if [ "$ok" = 1 ] && ls "$MODELS"/fa_*.onnx >/dev/null 2>&1; then
    log "TTS: صدای piper فارسی نصب شد ($(du -sh "$MODELS"/fa_*.onnx | cut -f1))"
    return 0
  fi
  log "TTS: هیچ منبعی جواب نداد — espeak-ng فارسی فعال می‌ماند (گزارش صادقانه در UI)"
  return 1
}

log "هدف: $MODELS"
rc=0
install_stt || rc=1
install_tts || rc=1
if [ "$rc" -eq 0 ]; then
  log "همه چیز نصب شد. سرویس را ری‌استارت کن (با مجوز): systemctl restart aop-arman-speech"
else
  log "بعضی بخش‌ها نصب نشدند — سرویس با همان چیزی که هست ادامه می‌دهد (گزارش صادقانه در /info)."
fi
exit "$rc"
