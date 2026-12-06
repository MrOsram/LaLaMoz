#!/usr/bin/env python3
"""CLI یکپارچهٔ تیم محلی LaLaMoz.

    python3 multi-agent/scripts/cli.py doctor            # محیط + providerها + تست واقعی کم‌هزینه
    python3 multi-agent/scripts/cli.py plan              # ثبت طرح وظایف در Task Board
    python3 multi-agent/scripts/cli.py run [--roll 1]    # اجرای Orchestrator با ایجنت‌های واقعی
    python3 multi-agent/scripts/cli.py status            # وضعیت Task Board و پیام‌ها
    python3 multi-agent/scripts/cli.py inbox <agent>     # صندوق پیام یک ایجنت
    python3 multi-agent/scripts/cli.py add-task --json '{...}'
    python3 multi-agent/scripts/cli.py report            # چاپ گزارش آخر
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

MA_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(MA_ROOT))

from ai_gateway.gateway import AIGateway  # noqa: E402
from shared.bus import Bus  # noqa: E402

ROOT = MA_ROOT.parent
RUN_DIR = MA_ROOT / ".run"


def cmd_doctor(args) -> int:
    info = {}
    info["os"] = subprocess.run(["uname", "-a"], capture_output=True, text=True).stdout.strip()
    info["python"] = sys.version.split()[0]
    info["node"] = subprocess.run(["node", "--version"], capture_output=True, text=True).stdout.strip()
    info["git"] = subprocess.run(["git", "--version"], capture_output=True, text=True).stdout.strip()
    info["cpus"] = __import__("os").cpu_count()
    gateway = AIGateway(log_path=str(RUN_DIR / "ai-usage.jsonl"))
    info["providers"] = gateway.describe()
    info["gateway_ready"] = gateway.ready
    probe = None
    if gateway.ready:
        probe = gateway.probe(timeout_s=30)
        info["probe"] = probe
    print(json.dumps(info, ensure_ascii=False, indent=2))
    return 0 if gateway.ready and (probe or {}).get("ok") else 3


def cmd_plan(args) -> int:
    from orchestrator.scheduler import Orchestrator  # noqa: PLC0415

    orch = Orchestrator(plan_path=Path(args.plan) if args.plan else None, run_dir=RUN_DIR)
    tasks = orch.load_plan()
    print(json.dumps({"plan": str(orch.plan_path), "tasks": len(tasks),
                      "by_agent": {t["agent"]: sum(1 for x in tasks if x["agent"] == t["agent"])
                                   for t in tasks}}, ensure_ascii=False, indent=2))
    return 0


def cmd_run(args) -> int:
    cmd = [sys.executable, str(MA_ROOT / "orchestrator" / "scheduler.py"),
           "--run-dir", str(RUN_DIR), "--time-budget", str(args.time_budget)]
    if args.plan:
        cmd += ["--plan", args.plan]
    if args.mock:
        cmd.append("--mock")
    if args.dry_run:
        cmd.append("--dry-run")
    if args.roll:
        cmd += ["--max-rolls", str(args.roll)]
    if args.report:
        cmd += ["--report", args.report]
    return subprocess.call(cmd, cwd=str(ROOT))


def cmd_status(args) -> int:
    bus = Bus(str(RUN_DIR / "bus.sqlite3"))
    print(json.dumps(bus.summary(), ensure_ascii=False, indent=2))
    rows = []
    for task in bus.tasks():
        rows.append(f"{task['task_id']:<10} {task['status']:<10} {task['agent']:<13} "
                    f"{task['priority']:<8} {task['test_result'] or '—':<24} {task['title'][:52]}")
    print("\n".join(rows))
    if bus.events(5):
        print("\nآخرین رویدادها:")
        for event in bus.events(5):
            print(f"  {event['agent']}: {event['kind']} {event['detail'][:90]}")
    return 0


def cmd_inbox(args) -> int:
    bus = Bus(str(RUN_DIR / "bus.sqlite3"))
    for message in bus.inbox(args.agent, unread_only=not args.all, limit=args.limit):
        print(f"[{message['ts']}] {message['sender']} → {message['recipient']} "
              f"({message['type']}, {message['priority']}) {message['task_id']}\n  {message['body'][:600]}")
    return 0


def cmd_add_task(args) -> int:
    bus = Bus(str(RUN_DIR / "bus.sqlite3"))
    payload = json.loads(args.json)
    bus.add_task(payload)
    print(f"task {payload['task_id']} ثبت شد")
    return 0


def cmd_report(args) -> int:
    path = Path(args.path) if args.path else RUN_DIR / "report.json"
    if not path.is_file():
        print(f"گزارشی نیست: {path}")
        return 1
    print(path.read_text(encoding="utf-8"))
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="تیم چندایجنتی محلی LaLaMoz")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("doctor").set_defaults(func=cmd_doctor)

    plan = sub.add_parser("plan")
    plan.add_argument("--plan", default="")
    plan.set_defaults(func=cmd_plan)

    run = sub.add_parser("run")
    run.add_argument("--plan", default="")
    run.add_argument("--roll", type=int, default=0)
    run.add_argument("--mock", action="store_true")
    run.add_argument("--dry-run", action="store_true")
    run.add_argument("--time-budget", type=int, default=3600)
    run.add_argument("--report", default="")
    run.set_defaults(func=cmd_run)

    sub.add_parser("status").set_defaults(func=cmd_status)

    inbox = sub.add_parser("inbox")
    inbox.add_argument("agent")
    inbox.add_argument("--all", action="store_true")
    inbox.add_argument("--limit", type=int, default=20)
    inbox.set_defaults(func=cmd_inbox)

    add = sub.add_parser("add-task")
    add.add_argument("--json", required=True)
    add.set_defaults(func=cmd_add_task)

    report = sub.add_parser("report")
    report.add_argument("--path", default="")
    report.set_defaults(func=cmd_report)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
