"""تریگر دیپلوی GitHub Actions از پنل مدیریت — «بروزرسانی از GitHub».

چرا GitHub Actions و نه `git pull` روی سرور؟
- زیرساخت فعلی همین است: merge به `main` → workflow `deploy-vps.yml` →
  آرشیو ریلیز با SSH به سرور → `update.sh` (بکاپ → migrate → restart →
  health → rollback در شکست). سرور عمداً به GitHub دسترسی ندارد.
- پس دکمهٔ پنل فقط همان workflow را با `workflow_dispatch` روشن می‌کند و
  بقیهٔ کار (تست، بکاپ، مهاجرت، ری‌استارت، rollback) همان مسیر اثبات‌شدهٔ
  موجود است؛ هیچ دستور shell‌ای از داخل وب اجرا نمی‌شود.

امنیت:
- فقط ابرکاربر (`is_superuser`) می‌تواند تریگر کند؛ این ماژول هیچ ورودی
  کاربر را به URL/هدر تبدیل نمی‌کند — repo/workflow/ref فقط از تنظیمات
  سرور (`.env`) می‌آیند و اعتبارسنجی می‌شوند.
- توکن هرگز لاگ/برگردانده نمی‌شود؛ فقط کد وضعیت GitHub در پیام فارسی
  گزارش می‌شود.
- قفل کش (۲ دقیقه) + بررسی «اجرای در جریان» از خود GitHub، از دیپلوی
  تکراری/انباشته جلوگیری می‌کند.
"""
from __future__ import annotations

import json
import logging
import re
import time
from dataclasses import dataclass
from pathlib import Path

import httpx
from django.conf import settings
from django.core.cache import cache

logger = logging.getLogger(__name__)

_DEFAULT_API = "https://api.github.com"
_LOCK_KEY = "deploy-trigger-lock"
_REQUEST_NAME = "update.request"
_LOCK_TTL_SECONDS = 120  # قفل ضد کلیکِ دوباره؛ پس از ۲ دقیقه خودکار آزاد می‌شود

_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_WORKFLOW_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
_REF_RE = re.compile(r"^[A-Za-z0-9_./-]+$")

# وضعیت‌هایی که یعنی «یک دیپلوی همین حالا در جریان است»
_RUNNING_STATUSES = {"queued", "in_progress"}


@dataclass(frozen=True)
class DeployResult:
    ok: bool
    message: str
    run_url: str | None = None


def _cfg() -> tuple[str, str, str, str]:
    """(token, repo, workflow, ref) از تنظیمات — بدون هیچ ورودی کاربر."""
    token = str(getattr(settings, "DEPLOY_GITHUB_TOKEN", "") or "").strip()
    repo = str(getattr(settings, "DEPLOY_GITHUB_REPO", "") or "").strip()
    workflow = str(getattr(settings, "DEPLOY_GITHUB_WORKFLOW", "") or "").strip() or "deploy-vps.yml"
    ref = str(getattr(settings, "DEPLOY_GITHUB_REF", "") or "").strip() or "main"
    return token, repo, workflow, ref


def deploy_mode() -> str:
    """"pull" (بدون توکن، پیش‌فرض) یا "dispatch" (روشن‌کردن GitHub Actions)."""
    mode = str(getattr(settings, "DEPLOY_MODE", "pull") or "pull").strip().lower()
    return mode if mode in {"pull", "dispatch"} else "pull"


def _request_dir() -> Path:
    return Path(str(getattr(settings, "DEPLOY_REQUEST_DIR", "/opt/aop/shared/requests")))


def _status_file() -> Path:
    return Path(str(getattr(settings, "DEPLOY_STATUS_FILE", "/opt/aop/shared/update-status.json")))


def is_configured() -> bool:
    """آیا دکمهٔ بروزرسانی روی این سرور فعال است؟"""
    if not bool(getattr(settings, "DEPLOY_ENABLED", True)):
        return False
    if deploy_mode() == "pull":
        # حالت بی‌توکن: کافی است قابلیت روشن باشد و پوشهٔ درخواست‌ها قابل نوشتن
        # (یا از قبل وجود داشته) باشد. اولین کلیک، خودش پوشه را می‌سازد.
        return bool(getattr(settings, "DEPLOY_AUTO_PULL", True))
    token, repo, workflow, ref = _cfg()
    return bool(token and _REPO_RE.match(repo) and _WORKFLOW_RE.match(workflow) and _REF_RE.match(ref) and ".." not in ref)


def _api_base() -> str:
    """آدرس API گیت‌هاب — پیش‌فرض api.github.com، فقط https.

    اگر شبکهٔ سرور api.github.com را نمی‌بیند، یک پروکسی سازگار با GitHub API
    در `DEPLOY_GITHUB_API` بگذارید. http پذیرفته نمی‌شود تا توکن هرگز روی
    اتصال بدون TLS نرود.
    """
    raw = str(getattr(settings, "DEPLOY_GITHUB_API", "") or "").strip().rstrip("/")
    if raw.startswith("https://"):
        return raw
    return _DEFAULT_API


def _headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "LaLaMoz-Admin-Deploy",
    }


class GithubAuthError(Exception):
    """توکن GitHub پذیرفته نشد (401/403) — فقط داخلی، پیامش فارسی است."""


def _latest_run(repo: str, workflow: str, ref: str, token: str) -> dict | None:
    """آخرین اجرای workflow روی شاخهٔ ref (یا None اگر هیچ اجرایی نیست).

    GitHub برای `workflow_dispatch` فیلتر `branch` را پشتیبانی می‌کند؛
    برای اطمینان، چند اجرای اخیر را می‌گیریم و اولینِ روی همان شاخه را
    برمی‌داریم، وگرنه جدیدترین را.
    """
    url = f"{_api_base()}/repos/{repo}/actions/workflows/{workflow}/runs"
    resp = httpx.get(url, headers=_headers(token), params={"per_page": 10}, timeout=15)
    if resp.status_code in (401, 403):
        raise GithubAuthError
    if resp.status_code != 200:
        logger.warning("deploy: list runs failed status=%s", resp.status_code)
        return None
    runs = (resp.json() or {}).get("workflow_runs") or []
    if not runs:
        return None
    for run in runs:
        if str(run.get("head_branch") or "") == ref:
            return run
    return runs[0]


def _actions_url(repo: str, workflow: str) -> str:
    return f"https://github.com/{repo}/actions/workflows/{workflow}"


def trigger_deploy() -> DeployResult:
    if deploy_mode() == "pull":
        return trigger_pull_deploy()
    """روشن‌کردن workflow دیپلوی روی شاخهٔ تنظیم‌شده.

    خروجی همیشه فارسی و بدون توکن است؛ فراخواننده (ویو) فقط همین را
    به مدیر نشان می‌دهد.
    """
    if not is_configured():
        return DeployResult(
            False,
            "دکمهٔ بروزرسانی روی این سرور تنظیم نشده است "
            "(DEPLOY_GITHUB_TOKEN و DEPLOY_GITHUB_REPO در .env لازم است).",
        )

    token, repo, workflow, ref = _cfg()

    # ۱) قفل ضد کلیکِ دوباره (اتمی با cache.add)
    if not cache.add(_LOCK_KEY, "1", timeout=_LOCK_TTL_SECONDS):
        return DeployResult(
            False,
            "یک درخواست بروزرسانی همین چند لحظه پیش ثبت شده است؛ "
            "چند دقیقه دیگر دوباره تلاش کنید.",
        )

    try:
        # ۲) اگر روی GitHub همین حالا اجرایی در جریان است، دیپلوی تازه نساز
        try:
            running = _latest_run(repo, workflow, ref, token)
        except GithubAuthError:
            running = None  # dispatch خودش خطای فارسی دقیق می‌دهد
        except httpx.HTTPError as exc:
            logger.warning("deploy: pre-check failed (%s)", type(exc).__name__)
            running = None
        if running and str(running.get("status") or "") in _RUNNING_STATUSES:
            return DeployResult(
                False,
                "یک بروزرسانی همین حالا در GitHub در جریان است؛ "
                "تا تمام‌شدن آن صبر کنید.",
                str(running.get("html_url") or _actions_url(repo, workflow)),
            )

        # ۳) dispatch — ref فقط از تنظیمات سرور می‌آید، نه از فرم
        url = f"{_api_base()}/repos/{repo}/actions/workflows/{workflow}/dispatches"
        resp = httpx.post(url, headers=_headers(token), json={"ref": ref}, timeout=20)
        if resp.status_code == 204:
            logger.info("deploy: dispatched repo=%s workflow=%s ref=%s", repo, workflow, ref)
            # dispatch بدنه برنمی‌گرداند؛ لینک اجرای تازه را از فهرست می‌گیریم
            run_url = _actions_url(repo, workflow)
            try:
                latest = _latest_run(repo, workflow, ref, token)
                if latest and latest.get("html_url"):
                    run_url = str(latest["html_url"])
            except (httpx.HTTPError, GithubAuthError):
                pass
            return DeployResult(
                True,
                "بروزرسانی شروع شد؛ آخرین تغییرات GitHub در حال انتشار روی VPS است.",
                run_url,
            )

        logger.warning("deploy: dispatch failed status=%s", resp.status_code)
        if resp.status_code in (401, 403, 404):
            return DeployResult(
                False,
                "GitHub درخواست را رد کرد (توکن نامعتبر/ناقص است یا workflow پیدا نشد). "
                "توکن را در .env بررسی کنید.",
            )
        if resp.status_code == 422:
            return DeployResult(
                False,
                "GitHub شاخهٔ تنظیم‌شده را پیدا نکرد؛ مقدار DEPLOY_GITHUB_REF را بررسی کنید.",
            )
        return DeployResult(
            False,
            f"GitHub با خطای {resp.status_code} پاسخ داد؛ چند دقیقه دیگر دوباره تلاش کنید.",
        )
    except httpx.HTTPError as exc:
        logger.warning("deploy: network error (%s)", type(exc).__name__)
        return DeployResult(
            False,
            "ارتباط با GitHub برقرار نشد (شبکه/مهلت). چند دقیقه دیگر دوباره تلاش کنید.",
        )
    finally:
        cache.delete(_LOCK_KEY)


def latest_run_status() -> dict:
    """وضعیت آخرین اجرا برای نمایش زنده در پنل (بدون توکن در خروجی)."""
    if deploy_mode() == "pull":
        return pull_status()
    if not is_configured():
        return {"configured": False}
    token, repo, workflow, ref = _cfg()
    try:
        run = _latest_run(repo, workflow, ref, token)
    except GithubAuthError:
        return {
            "configured": True,
            "status": "auth_error",
            "message": "توکن GitHub پذیرفته نشد؛ مقدار DEPLOY_GITHUB_TOKEN را روی سرور بررسی کنید.",
        }
    except httpx.HTTPError:
        return {"configured": True, "status": "unknown", "message": "ارتباط با GitHub برقرار نشد."}
    if not run:
        return {"configured": True, "status": "no_runs", "message": "هنوز هیچ اجرایی ثبت نشده است."}
    sha = str(run.get("head_sha") or "")
    return {
        "configured": True,
        "status": str(run.get("status") or "unknown"),
        "conclusion": run.get("conclusion"),
        "html_url": str(run.get("html_url") or _actions_url(repo, workflow)),
        "head_sha": sha[:8] if sha else "",
        "head_branch": str(run.get("head_branch") or ""),
        "event": str(run.get("event") or ""),
        "created_at": str(run.get("created_at") or ""),
    }


# ───────────────────────── حالت pull (بدون توکن) ─────────────────────────


def _read_status_file() -> dict:
    """خواندن وضعیت نوشته‌شده توسط pull-latest.sh (بدون تماس شبکه)."""
    path = _status_file()
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {"configured": True, "status": "no_runs",
                "message": "هنوز هیچ بروزرسانی‌ای از پنل اجرا نشده است."}
    except OSError:
        return {"configured": True, "status": "unknown",
                "message": "وضعیت خوانده نشد (دسترسی فایل)."}
    try:
        data = json.loads(raw)
    except ValueError:
        return {"configured": True, "status": "unknown", "message": "وضعیت قابل خواندن نیست."}

    finished = bool(data.get("finished"))
    state = str(data.get("state") or "unknown")
    updated = str(data.get("updated_at") or "")
    stale_after = int(getattr(settings, "DEPLOY_STALE_SECONDS", 45 * 60))

    # اجرایی که تمام نشده و خیلی وقت است بی‌خبر است = گیرکرده (سرویس کرش/ری‌استارت)
    if not finished and updated:
        try:
            from datetime import datetime, timezone
            stamp = datetime.strptime(updated, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
            if (datetime.now(timezone.utc) - stamp).total_seconds() > stale_after:
                state = "stale"
        except (ValueError, TypeError):
            pass

    return {
        "configured": True,
        "status": "completed" if finished else ("in_progress" if state == "running" else state),
        "conclusion": "success" if (finished and state == "done") else ("failure" if state == "failed" else None),
        "message": str(data.get("message") or ""),
        "head_sha": str(data.get("sha") or ""),
        "head_branch": str(data.get("branch") or ""),
        "repo": str(data.get("repo") or ""),
        "started_at": str(data.get("started_at") or ""),
        "updated_at": updated,
        "log": str(data.get("log") or ""),
        "mode": "pull",
    }


def _request_running() -> bool:
    """درخواست ثبت‌شده اما هنوز پردازش‌نشده = اجرا در شرف شروع."""
    return (_request_dir() / _REQUEST_NAME).exists()


def trigger_pull_deploy() -> DeployResult:
    """ثبت درخواست بروزرسانی برای systemd — بدون هیچ توکنی.

    وب فقط یک فایل نشانه می‌سازد؛ اجرای واقعی با root و توسط
    `aop-pull-latest.service` انجام می‌شود. امنیت: نام فایل ثابت است و
    هیچ ورودی کاربر در آن نمی‌نشیند.
    """
    if not is_configured():
        return DeployResult(False, "دکمهٔ بروزرسانی روی این سرور غیرفعال است.")

    status = _read_status_file()
    if status.get("status") == "in_progress":
        return DeployResult(False, "یک بروزرسانی همین حالا در جریان است؛ تا تمام‌شدن آن صبر کنید.")
    if _request_running():
        return DeployResult(False, "درخواست بروزرسانی ثبت شده و در صف اجرا است.")

    directory = _request_dir()
    request = directory / _REQUEST_NAME
    try:
        directory.mkdir(parents=True, exist_ok=True)
        try:
            directory.chmod(0o1777)   # نوشتن برای کاربر aop، بدون امکان پاک‌کردن فایل دیگران
        except OSError:
            pass
        # محتوا فقط یک برچسب زمانی است؛ هیچ ورودی کاربر در آن نیست.
        request.write_text(f"requested_at={int(time.time())}\n", encoding="utf-8")
        try:
            request.chmod(0o666)
        except OSError:
            pass
    except OSError as exc:
        logger.warning("deploy: request write failed (%s)", type(exc).__name__)
        return DeployResult(
            False,
            "ثبت درخواست ممکن نشد (دسترسی نوشتن در پوشهٔ درخواست‌ها). "
            "روی سرور یک‌بار `sudo bash /opt/aop/current/deploy/setup-auto-pull.sh` را اجرا کنید.",
        )

    logger.info("deploy: pull request queued (mode=pull)")
    return DeployResult(
        True,
        "بروزرسانی در صف اجرا قرار گرفت؛ وضعیت چند ثانیه بعد تازه می‌شود.",
        None,
    )


def pull_status() -> dict:
    """وضعیت حالت pull برای نمایش در پنل."""
    if not bool(getattr(settings, "DEPLOY_ENABLED", True)):
        return {"configured": False}
    if not bool(getattr(settings, "DEPLOY_AUTO_PULL", True)):
        return {"configured": False}
    data = _read_status_file()
    # درخواست تازه‌تر از وضعیت قبلی است: تا systemd شروع نکرده، «در صف» نشان بده.
    if _request_running() and data.get("status") != "in_progress":
        data = dict(data)
        data.update({
            "status": "queued",
            "conclusion": None,
            "message": "درخواست ثبت شد؛ در انتظار شروع توسط systemd…",
        })
    return data
