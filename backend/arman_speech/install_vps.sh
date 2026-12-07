#!/usr/bin/env bash
# install_vps.sh — نصب مدل‌های گفتار آرمان روی VPS (شبکه VPS باز است؛ sandbox نه).
# فقط و فقط با اجرای اپراتور (دستور Command1: بدون تغییر سرویس/شبکه بدون مجوز).
# خروجی صادقانه: چه چیزی نصب شد، چه چیزی نشد؛ شکست = خطای غیرصفر + پیام،
# ولی سایت/سرویس صوت با espeak فعال می‌ماند (gunicorn به این اسکریپت وابسته نیست).
set -u

SHARED="${ARMAN_SHARED_DIR:-/opt/aop/shared}"
MODELS="$SHARED/arman-models"
STT_DIR="$MODELS/faster-whisper-small"
mkdir -p "$MODELS"

log() { printf '[arman-install] %s\n' "$*"; }

# ── 1) مدل STT (faster-whisper-small CT2) ────────────────────────────────
install_stt() {
  if [ -f "$STT_DIR/model.bin" ] && [ -f "$STT_DIR/config.json" ]; then
    log "STT: از قبل موجود است ($STT_DIR) — رد می‌شوم"
    return 0
  fi
  log "STT: در حال دانلود Systran/faster-whisper-small از HuggingFace…"
  MAIN_PY="${ARMAN_MAIN_PYTHON:-$SHARED/../venv/bin/python}"
  if command -v python3 >/dev/null 2>&1 && "$MAIN_PY" -c "import huggingface_hub" >/dev/null 2>&1; then
    "$MAIN_PY" - <<'PY' || return 1
from huggingface_hub import snapshot_download
p = snapshot_download(
    repo_id="Systran/faster-whisper-small",
    local_dir="/opt/aop/shared/arman-models/faster-whisper-small",
    allow_patterns=["*.json", "*.bin", "*.txt"],
)
print("STT:", p)
PY
  elif command -v curl >/dev/null 2>&1; then
    base="https://huggingface.co/Systran/faster-whisper-small/resolve/main"
    mkdir -p "$STT_DIR"
    for f in config.json model.bin vocabulary.json tokenizer.json merges.txt special_tokens_map.json; do
      curl -fL --retry 3 -o "$STT_DIR/$f" "$base/$f" || { log "STT: شکست در $f"; return 1; }
    done
  else
    log "STT: نه python-venv و نه curl — رد می‌شوم"
    return 1
  fi
  log "STT: نصب شد ($(du -sh "$STT_DIR" | cut -f1))"
}

# ── 2) صدای piper فارسی (P2) ────────────────────────────────────────────
install_tts() {
  local out="$MODELS/fa_IR-gyro-medium.onnx"
  if ls "$MODELS"/fa_*.onnx >/dev/null 2>&1; then
    log "TTS: صدای fa از قبل موجود است — رد می‌شوم"
    return 0
  fi
  # منابع شناخته‌شده فارسی (به ترتیب تلاش)
  local urls=(
    "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/fa/fa_IR/gyro/medium/fa_IR-gyro-medium.onnx"
    "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/fa/fa_IR/gyro/medium/fa_IR-gyro-medium.onnx.json"
  )
  log "TTS: تلاش برای دانلود صدای piper فارسی…"
  command -v curl >/dev/null 2>&1 || { log "TTS: curl نیست — رد می‌شوم (espeak فعال می‌ماند)"; return 1; }
  curl -fL --retry 3 -o "$out" "${urls[0]}" || { log "TTS: دانلود onnx شکست (espeak فعال می‌ماند)"; return 1; }
  curl -fL --retry 3 -o "$out.json" "${urls[1]}" || log "TTS: json نیامد — piper خودش می‌سازد"
  log "TTS: صدای piper نصب شد ($(du -sh "$out" | cut -f1))"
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
