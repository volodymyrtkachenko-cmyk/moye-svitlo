"""Наповнює data/history.json минулими графіками ДТЕК ДнЕМ із публічної історії відкритих даних.

Джерело: репозиторій mrkaktuz/outages-data (гілка data, файл dtek-dnem.json), де кожна зміна
графіка збережена комітом. Для кожної доби беремо останню версію (фактичний графік).
Структура черг ДТЕК ДнЕМ змінилась 26.11.2026 (було 12 черг, стало 18), тому старіші дані не беремо.

Запуск: python3 scripts/backfill_history.py [YYYY-MM-DD]   (за замовчуванням з 2026-11-25)
Необов'язково: GITHUB_TOKEN у середовищі, щоб не впиратись у ліміт запитів GitHub API.
"""
from __future__ import annotations

import concurrent.futures as cf
import datetime as dt
import json
import os
import sys
import urllib.request
from pathlib import Path

REPO, BRANCH, FILE = "mrkaktuz/outages-data", "data", "dtek-dnem.json"
HIST = Path(__file__).resolve().parent.parent / "data" / "history.json"
SLOT = {"yes": "00", "no": "11", "first": "10", "second": "01", "maybe": "00", "mfirst": "00", "msecond": "00"}


def get(url: str):
    req = urllib.request.Request(url, headers={"User-Agent": "moye-svitlo-backfill"})
    tok = os.environ.get("GITHUB_TOKEN")
    if tok and "api.github.com" in url:
        req.add_header("Authorization", f"Bearer {tok}")
    for _ in range(4):
        try:
            with urllib.request.urlopen(req, timeout=40) as r:
                return json.load(r)
        except Exception as e:  # noqa: BLE001
            err = e
    raise err


def commits(since: str) -> list[tuple[str, str]]:
    out, page = [], 1
    while True:
        batch = get(f"https://api.github.com/repos/{REPO}/commits?sha={BRANCH}&path={FILE}&since={since}T00:00:00Z&per_page=100&page={page}")
        if not batch:
            return out
        out += [(c["sha"], c["commit"]["committer"]["date"]) for c in batch]
        page += 1


def version(item):
    sha, t = item
    try:
        fact = (get(f"https://raw.githubusercontent.com/{REPO}/{sha}/{FILE}").get("raw") or {}).get("fact") or {}
    except Exception:  # noqa: BLE001
        return t, {}
    data = fact.get("data")
    if not isinstance(data, dict):
        return t, {}
    days = {}
    for ts, queues in data.items():
        day = (dt.datetime.fromtimestamp(int(ts), dt.timezone.utc) + dt.timedelta(hours=2)).date().isoformat()
        packed = {q.replace("GPV", ""): "".join(SLOT.get(h.get(str(i), "yes"), "00") for i in range(1, 25))
                  for q, h in queues.items() if not q.startswith("GPV100")}
        if len(packed) >= 18:
            days[day] = packed
    return t, days


def main() -> int:
    since = sys.argv[1] if len(sys.argv) > 1 else "2026-11-25"
    items = commits(since)
    print(len(items), "комітів")
    final: dict[str, tuple[str, dict]] = {}
    with cf.ThreadPoolExecutor(12) as ex:
        for t, days in ex.map(version, items):
            for day, packed in days.items():
                if day not in final or t > final[day][0]:
                    final[day] = (t, packed)
    hist = json.loads(HIST.read_text("utf-8")) if HIST.exists() else {"queues_operator": 301, "days": {}}
    today = dt.datetime.now(dt.timezone.utc).date().isoformat()
    added = 0
    for day, (_, packed) in final.items():
        if day < today and hist["days"].get(day) != packed:
            hist["days"][day] = packed
            added += 1
    hist["days"] = dict(sorted(hist["days"].items()))
    HIST.write_text(json.dumps(hist, ensure_ascii=False, separators=(",", ":")) + "\n", "utf-8")
    print(f"Історія: {len(hist['days'])} днів (оновлено {added}), {min(hist['days'])}…{max(hist['days'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
