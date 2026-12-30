"""Дописує в data/history.json фактичні графіки ДТЕК ДнЕМ (оператор 301) за вже наявні дні.

Історія потрібна для прогнозу на завтра: графіки ДТЕК повторюються з тижневим циклом.
Формат: {"days": {"2026-12-15": {"18.1": "0011...", ...}}}; рядок із 48 символів, 1 = світла немає.
Зберігаємо 60 днів. Сьогоднішній день перезаписується, доки не завершиться.
"""
from __future__ import annotations

import datetime as dt
import json
import sys
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
SCHED, HIST = ROOT / "data" / "schedule.json", ROOT / "data" / "history.json"
KEEP_DAYS = 60


def main() -> int:
    if not SCHED.exists():
        print("Немає data/schedule.json", file=sys.stderr)
        return 1
    sched = json.loads(SCHED.read_text("utf-8"))
    op = (sched.get("operators") or {}).get("301") or {}
    days = op.get("days") or {}
    statuses = op.get("statuses") or {}
    today = dt.datetime.now(ZoneInfo("Europe/Kyiv")).date()
    hist = json.loads(HIST.read_text("utf-8")) if HIST.exists() else {"queues_operator": 301, "days": {}}
    changed = False
    for key, queues in days.items():
        if dt.date.fromisoformat(key) > today:
            continue  # майбутні дні можуть ще змінитися
        status = statuses.get(key)
        if statuses and status not in (None, "ScheduleApplies", "EmergencyShutdowns"):
            continue
        packed = {q: "".join(str(int(x)) for x in slots) for q, slots in queues.items()
                  if isinstance(slots, list) and len(slots) == 48}
        if not packed:
            continue
        has_outage = any("1" in bits for bits in packed.values())
        existing = hist["days"].get(key) or {}
        existing_has_outage = any("1" in bits for bits in existing.values()) if isinstance(existing, dict) else False
        # Ніколи не перезаписуємо непорожній день порожніми нулями під час аварійних обмежень
        if not has_outage and (status == "EmergencyShutdowns" or existing_has_outage):
            continue
        if hist["days"].get(key) != packed:
            hist["days"][key] = packed
            changed = True
    cut = (today - dt.timedelta(days=KEEP_DAYS)).isoformat()
    for key in [k for k in hist["days"] if k < cut]:
        del hist["days"][key]
        changed = True
    if changed:
        hist["days"] = dict(sorted(hist["days"].items()))
        HIST.write_text(json.dumps(hist, ensure_ascii=False, separators=(",", ":")) + "\n", "utf-8")
    print("Історія:", len(hist["days"]), "днів", "(оновлено)" if changed else "(без змін)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
