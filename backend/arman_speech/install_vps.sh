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
PERSIAN_STT_DIR="$MODELS/faster-whisper-persian-turbo-int8"
PERSIAN_REV="a965a9c36c1d65eedc5d51e14dac7bc14042e02e"
PERSIAN_MODEL_SHA256="25747b0e013cf40937937461ff6ac3f876ee39b29c33ecb4930976bf039d995c"
mkdir -p "$MODELS"

log() { printf '[arman-install] %s\n' "$*"; }

# ── 1) Persian fine-tuned Whisper large-v3-turbo (CT2 int8, pinned revision) ──
persian_stt_ok() {
  [ -f "$PERSIAN_STT_DIR/model.bin" ] \
    && [ -f "$PERSIAN_STT_DIR/config.json" ] \
    && [ -f "$PERSIAN_STT_DIR/preprocessor_config.json" ] \
    && [ -f "$PERSIAN_STT_DIR/tokenizer.json" ] \
    && [ -f "$PERSIAN_STT_DIR/vocabulary.json" ] || return 1
  local got
  got=$(sha256sum "$PERSIAN_STT_DIR/model.bin" | awk '{print $1}')
  [ "$got" = "$PERSIAN_MODEL_SHA256" ]
}

install_persian_stt() {
  if persian_stt_ok; then
    log "STT Persian: pinned model already verified ($(du -sh "$PERSIAN_STT_DIR" | cut -f1))"
    return 0
  fi
  local stage="$MODELS/.persian-stt-download-$$"
  local base="https://huggingface.co/MohammadBeigi/faster-whisper-large-v3-turbo-persian-int8/resolve/$PERSIAN_REV"
  rm -rf "$stage"; mkdir -p "$stage"
  log "STT Persian: downloading pinned int8 model revision $PERSIAN_REV (about 814 MB)…"
  local f expected actual
  for f in config.json preprocessor_config.json tokenizer.json vocabulary.json; do
    case "$f" in
      config.json) expected=2263 ;;
      preprocessor_config.json) expected=340 ;;
      tokenizer.json) expected=3931381 ;;
      vocabulary.json) expected=1068114 ;;
    esac
    if ! curl -fL --retry 3 --connect-timeout 10 --max-time 300 -o "$stage/$f" "$base/$f"; then
      log "STT Persian: download failed for $f"; rm -rf "$stage"; return 1
    fi
    actual=$(stat -c%s "$stage/$f" 2>/dev/null || echo 0)
    if [ "$actual" != "$expected" ]; then
      log "STT Persian: unexpected size for $f (got=$actual expected=$expected)"; rm -rf "$stage"; return 1
    fi
  done
  if ! curl -fL --retry 3 --connect-timeout 10 --max-time 1800 -o "$stage/model.bin" "$base/model.bin"; then
    log "STT Persian: model download failed"; rm -rf "$stage"; return 1
  fi
  local got
  got=$(sha256sum "$stage/model.bin" | awk '{print $1}')
  if [ "$got" != "$PERSIAN_MODEL_SHA256" ]; then
    log "STT Persian: model SHA-256 mismatch"; rm -rf "$stage"; return 1
  fi
  rm -rf "$PERSIAN_STT_DIR"
  mv "$stage" "$PERSIAN_STT_DIR"
  if stt_loads "$PERSIAN_STT_DIR"; then
    log "STT Persian: installed and load-tested ($(du -sh "$PERSIAN_STT_DIR" | cut -f1))"
    return 0
  fi
  log "STT Persian: load test failed; keep old model as active fallback"
  return 1
}

# ── 1b) multilingual Whisper small fallback ────────────────────────────────
stt_ok() {
  [ -f "$STT_DIR/model.bin" ] && [ -f "$STT_DIR/config.json" ] || return 1
  local sz; sz=$(stat -c%s "$STT_DIR/model.bin" 2>/dev/null || echo 0)
  # مدل سالم small ≥ 200MB؛ کوچک‌تر = ناقص/خراب
  [ "$sz" -ge 200000000 ]
}

stt_loads() {
  # معتبرترین آزمون: لود واقعی مدل (کوتاه، تک‌نخست)
  local pkgs="${ARMAN_PKGS_DIR:-$SHARED/arman-pkgs}"
  local model_dir="${1:-$STT_DIR}"
  PYTHONPATH="$pkgs" python3 - "$model_dir" <<'PY' 2>/dev/null
import sys
from faster_whisper import WhisperModel
WhisperModel(sys.argv[1], device="cpu", compute_type="int8", cpu_threads=1)
print("load-ok")
PY
}

stt_trusted() {
  # اگر sha از npm هست → باید بخورد؛ وگرنه فقط لود واقعی معتبر است
  local sha_file="$STT_DIR/.npm-sha256"
  if [ -f "$sha_file" ]; then
    local want got
    want=$(awk '{print $1}' "$sha_file" | head -1)
    got=$(sha256sum "$STT_DIR/model.bin" | awk '{print $1}')
    if [ "$want" = "$got" ]; then log "STT: sha256 تأیید شد"; return 0; fi
    log "STT: sha256 نادرست (want=$want got=$got) — پاک می‌شود"
    rm -f "$STT_DIR/model.bin"
    return 1
  fi
  if stt_loads; then log "STT: لود واقعی مدل تأیید شد"; return 0; fi
  log "STT: مدل بدون sha و لود نشد — نامعتبر است"
  return 1
}

install_stt() {
  if stt_ok && stt_trusted; then
    log "STT: از قبل موجود و معتبر است ($(du -sh "$STT_DIR" 2>/dev/null | cut -f1)) — رد می‌شوم"
    return 0
  fi
  rm -rf "$STT_DIR"; mkdir -p "$STT_DIR"

  # ── منبع A: قطعات npm (sha256 قابل‌تأیید؛ در sandbox اثبات شد) ──
  log "STT: تلاش A — قطعات npm registry…"
  local i tgz
  for i in 0 1 2 3; do
    tgz="/tmp/whisper-p$i.tgz"
    if ! curl -fL --retry 3 --connect-timeout 10 --max-time 900 -o "$tgz" \
        "https://registry.npmjs.org/@skillninja/shortmovie-telop-model-p$i/-/shortmovie-telop-model-p$i-1.0.0.tgz"; then
      log "STT: دانلود قطعه p$i ناموفق"; rm -f "$tgz"; break
    fi
    tar -xzf "$tgz" -C /tmp 2>/dev/null || { log "STT: باز کردن p$i ناموفق"; rm -f "$tgz"; break; }
    if [ -d /tmp/package ]; then
      if [ "$i" = 0 ]; then
        cp -f /tmp/package/model.sha256 "$STT_DIR/.npm-sha256" 2>/dev/null || true
        cp -f /tmp/package/*.json "$STT_DIR/" 2>/dev/null || true
      fi
      if [ -f /tmp/package/model.bin.part$i ]; then
        cat /tmp/package/model.bin.part$i >> "$STT_DIR/model.bin"
      fi
      rm -rf /tmp/package
    fi
    rm -f "$tgz"
  done
  if stt_ok && stt_trusted; then
    log "STT: نصب از npm + اعتبارسنجی شد ($(du -sh "$STT_DIR" | cut -f1))"
    return 0
  fi
  log "STT: منبع A ناموفق — تلاش B — HuggingFace (با کنترل content-length)…"
  rm -rf "$STT_DIR"; mkdir -p "$STT_DIR"

  # ── منبع B: HuggingFace ──
  local base="https://huggingface.co/Systran/faster-whisper-small/resolve/main"
  local f
  for f in config.json vocabulary.json tokenizer.json preprocessor_config.json; do
    curl -fL --retry 3 --connect-timeout 10 --max-time 300 -o "$STT_DIR/$f" "$base/$f" || { log "STT: $f نیامد"; return 1; }
  done
  local cl sz
  cl=$(curl -fsSI "$base/model.bin" | tr -d '\r' | awk 'tolower($1)=="content-length:"{print $2}' | tail -1)
  curl -fL -C - --retry 3 --connect-timeout 10 --max-time 1800 -o "$STT_DIR/model.bin" "$base/model.bin" || { log "STT: model.bin ناقص ماند"; return 1; }
  sz=$(stat -c%s "$STT_DIR/model.bin" 2>/dev/null || echo 0)
  if [ -n "$cl" ] && [ "$sz" != "$cl" ]; then
    log "STT: اندازه نادرست (got=$sz want=$cl) — رد می‌شود"
    return 1
  fi
  if stt_ok && stt_loads; then log "STT: نصب از HF + لود تأیید شد ($(du -sh "$STT_DIR" | cut -f1))"; return 0; fi
  log "STT: هیچ منبعی جواب نداد — متنی/espeak ادامه می‌دهد"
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
# Persian model is preferred; small remains installed for automatic memory/load fallback.
install_persian_stt || { log "STT Persian unavailable — using multilingual small fallback"; rc=1; }
install_stt || rc=1
install_tts || rc=1
if [ "$rc" -eq 0 ]; then
  log "همه چیز نصب شد. سرویس را ری‌استارت کن (با مجوز): systemctl restart aop-arman-speech"
else
  log "بعضی بخش‌ها نصب نشدند — سرویس با همان چیزی که هست ادامه می‌دهد (گزارش صادقانه در /info)."
fi
exit "$rc"
