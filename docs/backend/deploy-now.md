# نصب روی VPS — همین حالا (وضعیت: Ubuntu آماده، سایت هنوز بالا نیست)

این سند دقیقاً برای وضعیت شماست: Ubuntu 24.04 با Python/Git/PostgreSQL 16/Nginx نصب‌شده و
کد هنوز روی سرور نیست. همهٔ کارها با **یک فرمان** انجام می‌شود، چون `deploy/install.sh`
خودش نقش «تکمیل معماری Backend» را هم دارد: دیتابیس، `.env`، venv، migrate، Gunicorn،
Nginx و بکاپ زمان‌بندی‌شده را می‌سازد. نیازی نیست دستی دیتابیس یا سرویس بسازید.

---

## ۰) دو نکتهٔ مهم قبل از شروع

1. **مخزن خصوصی است.** روی سرور، `git clone` از مخزن خصوصی به توکن نیاز دارد. ساده‌ترین و
   امن‌ترین راه: از روی کامپیوتر خودتان آرشیو ریلیز بسازید و بفرستید (روش B). اگر روش A
   (clone) را می‌خواهید، از توکن GitHub با دسترسی فقط-خواندنی استفاده کنید و بعد پاکش کنید.
2. **کلید هوش مصنوعی در بک‌اند است، نه در فرانت‌اند.** بدون `AI_UPSTREAM_KEY` سایت کار
   می‌کند اما هستهٔ AI خاموش می‌ماند (`ai_proxy: false` در `/api/v1/health/`).

---

## ۱) روش B (پیشنهادی، بدون توکن): آرشیو ریلیز

از **کامپیوتر خودتان** (نه سرور):

```bash
cd /path/to/LaLaMoz
git fetch origin && git checkout main && git pull
git archive --format=tar.gz -o /tmp/lalamoz-release.tar.gz HEAD
scp /tmp/lalamoz-release.tar.gz root@SERVER_IP:/root/
```

روی **سرور**:

```bash
cd /root
mkdir -p /root/lalamoz-src && tar -xzf lalamoz-release.tar.gz -C /root/lalamoz-src
cd /root/lalamoz-src
sudo bash deploy/install.sh
```

`install.sh` این‌ها را انجام می‌دهد (idempotent؛ اجرای دوباره چیزی را پاک نمی‌کند):

| مرحله | چه می‌سازد |
|---|---|
| ۲ | کاربر سیستمی `aop`، مسیرهای `/opt/aop/{releases,shared,incoming}` |
| ۳ | کپی ریلیز به `/opt/aop/releases/<timestamp>` و symlink `current` |
| ۴ | venv در `/opt/aop/venv` + نصب `backend/requirements.txt` |
| ۵ | نقش و دیتابیس PostgreSQL با رمز تصادفی |
| ۶ | `/opt/aop/shared/.env` با `DJANGO_SECRET_KEY` تصادفی |
| ۷ | `migrate` + `collectstatic` |
| ۸ | سرویس `aop-gunicorn` (systemd) + تایمر بکاپ روزانه |
| ۹ | سایت Nginx (`/etc/nginx/sites-available/aop.conf`) روی پورت ۸۰ |
| ۱۰ | تیونینگ PostgreSQL برای ۴GB + باز کردن ۸۰/۴۴۳ در ufw (اگر فعال باشد) |
| ۱۱ | بررسی سلامت |

## ۱-الف) روش A: clone مستقیم از GitHub

```bash
sudo bash deploy/install.sh https://github.com/MrOsram/LaLaMoz.git
# شاخهٔ دیگر:
GIT_BRANCH=arena/dd4715fd-lalamoz sudo bash deploy/install.sh https://github.com/MrOsram/LaLaMoz.git
```

> اگر مخزن خصوصی است و توکن می‌گذارید، بعد از نصب `git` را از مسیر حذف کنید:
> `rm -rf /opt/aop/releases/*/.git` (ریلیزها با `git archive` هم ساخته می‌شوند و `.git` ندارند).

---

## ۲) تأیید اینکه سایت روی IP بالا آمده

روی سرور:

```bash
curl -s http://127.0.0.1/api/v1/health/
# {"status": "ok", "db": true, "version": "1.0.0", "auth": "required", "ai_proxy": false}

systemctl status aop-gunicorn --no-pager -l | head -12
systemctl is-active nginx postgresql
ss -lntp | grep -E ':80|:8001'      # Nginx روی 80، Gunicorn روی 8001
```

از گوشی/کامپیوتر: `http://SERVER_IP/` → صفحهٔ ورود/ثبت‌نام باید بیاید.
اگر نیامد:

```bash
tail -50 /var/log/nginx/aop.error.log
journalctl -u aop-gunicorn -n 80 --no-pager
```

خطاهای رایج:

| نشانه | علت | راه‌حل |
|---|---|---|
| `502 Bad Gateway` | Gunicorn بالا نیست | `journalctl -u aop-gunicorn -n 50` |
| `DisallowedHost` | `ALLOWED_HOSTS` بدون IP | در `.env` IP را اضافه کنید و `systemctl restart aop-gunicorn` |
| `CSRF verification failed` | `CSRF_TRUSTED_ORIGINS` خالی | `http://SERVER_IP` را اضافه کنید |
| صفحهٔ سفید/۴۰۴ | ریلیز ناقص | `ls /opt/aop/current` و دوباره `install.sh` |

---

## ۳) ساخت ادمین و اولین ورود

```bash
sudo -u aop bash -c 'set -a; source /opt/aop/shared/.env; set +a; \
  cd /opt/aop/current/backend && /opt/aop/venv/bin/python manage.py createsuperuser'
```

- `/admin/` برای مدیریت، صفحهٔ اصلی سایت برای ثبت‌نام کاربر عادی.

---

## ۴) دامنه + HTTPS (وقتی دامنه آماده شد)

رکورد `A` دامنه را به IP سرور بدهید، سپس:

```bash
sudo bash /opt/aop/current/deploy/setup-domain.sh example.com you@example.com
# یا بدون www:
sudo bash /opt/aop/current/deploy/setup-domain.sh example.com you@example.com --no-www
# اگر فعلاً فقط IP دارید (HTTP):
sudo bash /opt/aop/current/deploy/setup-domain.sh --ip-only
```

این اسکریپت `ALLOWED_HOSTS`/`CSRF_TRUSTED_ORIGINS`/SSL را ست می‌کند، `server_name` را در
Nginx می‌نویسد، گواهی Let's Encrypt می‌گیرد و HTTP→HTTPS را فعال می‌کند.

---

## ۵) کلید AI (اختیاری، سمت سرور)

```bash
sudo nano /opt/aop/shared/.env
#   AI_PROXY_ENABLED=1
#   AI_UPSTREAM_KEY=...کلید واقعی...
sudo systemctl restart aop-gunicorn
curl -s https://example.com/api/v1/health/    # انتظار: "ai_proxy": true
```

---

## ۶) به‌روزرسانی بعدی

**دستی (امن، با بکاپ و rollback خودکار):**

```bash
# روی کامپیوتر خودتان
git archive --format=tar.gz -o /tmp/lalamoz.tar.gz HEAD
scp /tmp/lalamoz.tar.gz root@SERVER_IP:/opt/aop/incoming/
# روی سرور
sudo bash /opt/aop/current/deploy/update.sh /opt/aop/incoming/lalamoz.tar.gz
```

**خودکار (merge در GitHub = انتشار روی VPS):** یک‌بار روی سرور
`sudo bash /opt/aop/current/deploy/setup-ci-deploy.sh <deploy_key.pub>` و بعد در GitHub
Variable `VPS_DEPLOY_ENABLED=true` + Secretهای `VPS_HOST`, `VPS_USER=aopdeploy`,
`VPS_SSH_KEY`. راهنما: [ci-cd.md](ci-cd.md).

---

## ۷) بکاپ

```bash
sudo bash /opt/aop/current/deploy/backup.sh --tag manual   # فایل در /var/lib/aop/backups
sudo bash /opt/aop/current/deploy/restore.sh <file>       # بازیابی
systemctl list-timers | grep aop-backup                    # تایمر روزانه
```
بکاپ را روی همان دیسک تنها نگذارید؛ یک نسخه با `rsync`/ابری بیرون ببرید.

---

## ۸) ترتیب کاری که «باقی‌مانده»های گزارش شما را می‌بندد

| مورد گزارش شما | با این کار بسته می‌شود |
|---|---|
| دریافت نسخه جدید پروژه از GitHub | مرحلهٔ ۱ (B یا A) |
| ایجاد و پیکربندی دیتابیس | `install.sh` مرحلهٔ ۵ |
| تکمیل معماری Backend / راه‌اندازی APIها | `install.sh` مراحل ۴، ۷، ۸ (بک‌اند کامل است) |
| اتصال Frontend به Backend | خودکار: همان origin، `/api/v1/...` |
| تنظیم Nginx | `install.sh` مرحلهٔ ۹ |
| اتصال دامنه + HTTPS | مرحلهٔ ۴ (`setup-domain.sh`) |
| راه‌اندازی خودکار سرویس‌ها | systemd در مرحلهٔ ۸ (`enable --now`) |
| سیستم بکاپ | تایمر بکاپ مرحلهٔ ۸ + مرحلهٔ ۷ این سند |
| تست امنیت/عملکرد/پایداری | `python3 scripts/audit_security.py` و چک‌لیست [vps-quickstart.md](vps-quickstart.md) بخش ۷ |

---

## ۹) اگر `install.sh` جایی خطا داد

خطا را همین‌جا بفرستید (بدون کلیدها و رمزها). سه خطای رایج و پیش‌گیری‌شده:

- **`Permission denied` در نصب pip** → در نسخهٔ فعلی venv با مالک `aop` ساخته می‌شود
  (باگ قبلی که تست و اصلاح شد).
- **`permission denied for schema public`** → با PostgreSQL 15+ مالکیت schema را بدهید:
  `sudo -u postgres psql -d aop -c 'ALTER SCHEMA public OWNER TO aop;'`
- **`nginx: duplicate default server`** → اگر سایتی از قبل `default_server` دارد:
  `sudo rm -f /etc/nginx/sites-enabled/default` و `sudo nginx -t && sudo systemctl reload nginx`
