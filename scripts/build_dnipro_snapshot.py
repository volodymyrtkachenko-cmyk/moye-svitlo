"""Формує компактний офлайн-довідник популярних вулиць і будинків м. Дніпро.

Використовується у статичному режимі (GitHub Pages / офлайн PWA), коли
локальний проксі-сервер `server.py` недоступний. Виконує не більше MAX_REQUESTS
запитів до публічного API YASNO.

  python3 scripts/build_dnipro_snapshot.py
"""
from __future__ import annotations

import datetime as dt
import json
import sys
import threading
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from zoneinfo import ZoneInfo

BASE_URL = "https://app.yasno.ua/api/blackout-service/public/shutdowns/addresses/v2"
REGION_ID = 3
CITY_ID = 6  # м. Дніпро
MAX_REQUESTS = 140
KYIV = ZoneInfo("Europe/Kyiv")
OUT = Path(__file__).resolve().parent.parent / "data" / "dnipro-addresses.json"

STREET_QUERIES = [
    "Яворницького",
    "Слобожан",
    "Перемоги",
    "Калинова",
    "Тополя",
    "Робоча",
    "Науки",
    "Парус",
    "Поля",
    "Хмельницького",
    "Героїв",
    "Космічна",
    "Старокозацька",
    "Січеславська",
    "Незалежності",
    "Титова",
    "Запорізьке",
    "Донецьке",
    "Покровськ",
    "Сонячн",
    "Лівобережн",
    "Червоний Камінь",
    "Велика Діївська",
    "Шевченка",
    "Гоголя",
    "Вернадського",
    "Грушевського",
    "Мазепи",
    "Калнишевського",
    "Мануйлівськ",
]

DSO_LABELS = {
    301: "ДТЕК ДнЕМ",
    303: "ЦЕК",
}

_lock = threading.Lock()
_req_count = 0


def fetch_api(endpoint: str, params: dict) -> dict | list | None:
    global _req_count
    with _lock:
        if _req_count >= MAX_REQUESTS:
            return None
        _req_count += 1
    qs = urllib.parse.urlencode(params)
    url = f"{BASE_URL}/{endpoint}?{qs}"
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "MoyeSvitloDniproSnapshot/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None


def street_priority(item: dict) -> tuple[int, int, str]:
    val = item["value"]
    is_corner = 1 if val.lower().startswith("ріг ") else 0
    is_cek = 1 if item["dsoId"] == 303 else 0
    return (is_corner, is_cek, val)


def main() -> int:
    streets_map: dict[tuple[int, int], dict] = {}

    # 1. Збір популярних вулиць для ДТЕК (301) та ЦЕК (303) — 60 запитів макс.
    tasks = []
    with ThreadPoolExecutor(max_workers=6) as pool:
        for dso_id in (301, 303):
            for q in STREET_QUERIES:
                tasks.append((dso_id, q, pool.submit(
                    fetch_api,
                    "streets",
                    {"regionId": REGION_ID, "cityId": CITY_ID, "dsoId": dso_id, "query": q},
                )))
        for dso_id, _, fut in tasks:
            res = fut.result()
            if not isinstance(res, list):
                continue
            for row in res:
                if not isinstance(row, dict) or "id" not in row or "value" not in row:
                    continue
                key = (dso_id, int(row["id"]))
                if key not in streets_map:
                    streets_map[key] = {
                        "id": int(row["id"]),
                        "value": str(row["value"]).strip(),
                        "dsoId": dso_id,
                        "dsoShort": DSO_LABELS.get(dso_id, str(dso_id)),
                        "houses": [],
                    }

    all_streets = sorted(streets_map.values(), key=street_priority)
    # Обираємо топ-40 основних вулиць (включаючи представників ЦЕК і ДТЕК)
    primary_301 = [s for s in all_streets if s["dsoId"] == 301 and not s["value"].lower().startswith("ріг ")][:32]
    primary_303 = [s for s in all_streets if s["dsoId"] == 303 and not s["value"].lower().startswith("ріг ")][:8]
    top_streets = primary_301 + primary_303

    # 2. Будинки для топ-40 вулиць (до 40 запитів)
    with ThreadPoolExecutor(max_workers=6) as pool:
        house_futures = {
            pool.submit(
                fetch_api,
                "houses",
                {
                    "regionId": REGION_ID,
                    "cityId": CITY_ID,
                    "dsoId": s["dsoId"],
                    "streetId": s["id"],
                    "query": "",
                },
            ): s
            for s in top_streets
        }
        for fut in as_completed(house_futures):
            s = house_futures[fut]
            res = fut.result()
            if isinstance(res, list):
                s["houses"] = [
                    {"id": int(h["id"]), "value": str(h["value"]).strip()}
                    for h in res[:20]
                    if isinstance(h, dict) and "id" in h and "value" in h
                ]

    # 3. Черга для репрезентативних будинків у межах залишку бюджету запитів (<= 140 всього)
    group_targets = []
    for s in top_streets:
        if not s["houses"]:
            continue
        # Беремо 1 будинок для кожної вулиці + ще до 2 для перших 10 флагманських вулиць
        group_targets.append((s, s["houses"][0]))
    for s in top_streets[:10]:
        for h in s["houses"][1:3]:
            group_targets.append((s, h))

    remaining = max(0, MAX_REQUESTS - _req_count)
    group_targets = group_targets[:remaining]

    with ThreadPoolExecutor(max_workers=6) as pool:
        grp_futures = {
            pool.submit(
                fetch_api,
                "group",
                {
                    "regionId": REGION_ID,
                    "cityId": CITY_ID,
                    "dsoId": s["dsoId"],
                    "streetId": s["id"],
                    "houseId": h["id"],
                },
            ): h
            for s, h in group_targets
        }
        for fut in as_completed(grp_futures):
            h = grp_futures[fut]
            res = fut.result()
            if isinstance(res, dict) and res.get("group") is not None and res.get("subgroup") is not None:
                h["queue"] = f"{res['group']}.{res['subgroup']}"

    # Зберігаємо всі знайдені вулиці (разом із тими, де houses завантажені, і тими, що без houses)
    snapshot = {
        "city": {"id": CITY_ID, "value": "м. Дніпро", "regionId": REGION_ID},
        "generated": dt.datetime.now(KYIV).isoformat(timespec="minutes"),
        "requestsUsed": _req_count,
        "streets": all_streets,
    }
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n", "utf-8")
    with_houses = sum(1 for s in all_streets if s["houses"])
    with_queues = sum(1 for s in all_streets for h in s["houses"] if "queue" in h)
    print(
        f"Збережено {OUT.name}: {len(all_streets)} вулиць ({with_houses} із будинками, "
        f"{with_queues} з визначеною чергою), використано запитів: {_req_count}/{MAX_REQUESTS}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
