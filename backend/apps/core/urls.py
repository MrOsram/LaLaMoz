from django.urls import path

from . import views

urlpatterns = [
    path("health/", views.health, name="health"),
    # بروزرسانی خودکار VPS از GitHub (pull-based)
    path("deploy/trigger/", views.deploy_trigger, name="deploy-trigger"),
    path("deploy/status/", views.deploy_status, name="deploy-status"),
]
