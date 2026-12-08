#!/usr/bin/env python3
"""Interactively set Django admin question-answer hashes in the VPS env file.

Run with the project's Python as root:
  sudo /opt/aop/venv/bin/python /opt/aop/current/deploy/set-admin-answers.py
Raw answers are hidden while typing and are never written to disk; only salted
Django password hashes are stored in /opt/aop/shared/.env.
"""
from __future__ import annotations

import getpass
import os
import stat
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "backend"))
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings.base")
from django import setup  # noqa: E402
setup()
from django.contrib.auth.hashers import make_password  # noqa: E402

ENV_FILE = Path(os.environ.get("AOP_ENV_FILE", "/opt/aop/shared/.env"))
KEYS = [f"ADMIN_QUESTION_{n}_ANSWER_HASH" for n in range(1, 4)]
QUESTIONS = ["اسمت چیه؟", "موز اسم سگت چیه؟", "موز رمز؟ موز ویژه"]


def main() -> int:
    if os.geteuid() != 0:
        print("Run as root so the protected environment file can be updated.", file=sys.stderr)
        return 2
    if not ENV_FILE.is_file():
        print(f"Environment file not found: {ENV_FILE}", file=sys.stderr)
        return 2

    answers: list[str] = []
    print("Use three DIFFERENT random answers (at least 20 characters each). Do not use real personal facts.")
    for question in QUESTIONS:
        while True:
            first = getpass.getpass(f"{question} — secret answer: ").strip()
            confirm = getpass.getpass("Repeat answer: ").strip()
            if first != confirm:
                print("Answers did not match; try again.")
            elif len(first) < 20:
                print("Use at least 20 characters.")
            elif first in answers:
                print("Each answer must be different.")
            else:
                answers.append(first)
                break

    new_values = {key: make_password(value) for key, value in zip(KEYS, answers)}
    st = ENV_FILE.stat()
    lines = ENV_FILE.read_text(encoding="utf-8").splitlines()
    lines = [line for line in lines if not any(line.startswith(key + "=") for key in KEYS)]
    lines.extend(f"{key}={value}" for key, value in new_values.items())
    payload = "\n".join(lines) + "\n"

    fd, tmp_name = tempfile.mkstemp(prefix=".env.admin.", dir=ENV_FILE.parent, text=True)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as tmp:
            tmp.write(payload)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.chmod(tmp_name, stat.S_IMODE(st.st_mode))
        os.chown(tmp_name, st.st_uid, st.st_gid)
        os.replace(tmp_name, ENV_FILE)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
    print(f"Updated {ENV_FILE}; only salted hashes were saved. Restart aop-gunicorn to apply.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
