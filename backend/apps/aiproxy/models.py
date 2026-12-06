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
