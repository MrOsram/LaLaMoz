"""شمارنده‌های سهمیهٔ پروکسی AI — بین همهٔ workerها مشترک (دیتابیس، بدون وابستگی جدید).

دو نوع ردیف با کلید یکتا:
  - «دقیقه» (`min:<ip>` / `gmin`): پنجرهٔ لغزان ۶۰ثانیه‌ای با لیست زمان‌ها در `hits`.
  - «روز» (`day:<ip>` / `gday`): پنجرهٔ ثابت روزانهٔ UTC با `count` و `window_start`.

کلیدها هرگز مقدار کامل نیستند؛ فقط IP یا برچسب سراسری.
"""
from django.db import models


class AiUsage(models.Model):
    key = models.CharField(max_length=160, unique=True)
    # پنجرهٔ روزانه (برای شمارنده‌های day)
    count = models.PositiveIntegerField(default=0)
    window_start = models.DateTimeField(null=True, blank=True)
    # پنجرهٔ لغزان دقیقه — زمان‌ها به‌صورت epoch ثانیه (float)
    hits = models.JSONField(default=list)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        indexes = [models.Index(fields=["updated_at"])]

    def __str__(self) -> str:  # فقط برچسب؛ IP در لاگ ادمین هم قابل مشاهده است
        return self.key


class AiCache(models.Model):
    """کشِ پاسخ‌های AI بین همهٔ workerها — بازی/محتوای تکراری بدون رفتن به بالادست.

    فعال‌سازی: کلاینت `cache_key` (رشتهٔ کوتاه) را در بدنهٔ chat/completions می‌فرستد؛
    توکن = hash(cache_key + مسیر + بدنه) پس هر تغییری در پیام‌ها یعنی «خوش‌نشینی» جدید.
    ذخیره فقط برای پاسخ‌های موفقِ غیرجریانی و کوچکتر از AI_CACHE_MAX_BODY؛
    عمر = AI_CACHE_TTL (پیش‌فرض ۴۸ ساعت) و سقف ردیف = AI_CACHE_MAX_ROWS.
    """

    hash = models.CharField(max_length=64, unique=True)
    label = models.CharField(max_length=80, blank=True, default="")  # برچسب کوتاه برای دیباگ/ادمین
    payload = models.TextField()
    hits = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["created_at"])]

    def __str__(self) -> str:
        return f"ai-cache {self.hash[:12]}… ({self.hits} hits)"
