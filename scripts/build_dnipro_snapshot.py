"""Формує компактний офлайн-довідник популярних вулиць і будинків Дніпропетровської області.

Використовується у статичному режимі (GitHub Pages / офлайн PWA), коли
локальний або хмарний проксі-сервер недоступний. Виконує не більше MAX_REQUESTS
запитів до публічного API YASNO.

  python3 scripts/build_dnipro_snapshot.py
"""
from __future__ import annotations

import datetime as dt
import json
import sys
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from zoneinfo import ZoneInfo

BASE_URL = "https://app.yasno.ua/api/blackout-service/public/shutdowns/addresses/v2"
REGION_ID = 3
MAX_REQUESTS = 150
KYIV = ZoneInfo("Europe/Kyiv")
OUT = Path(__file__).resolve().parent.parent / "data" / "dnipro-addresses.json"

# (cityId, dsoId, [street queries])
TARGETS = [
    (6, 301, [
        "Яворницького", "Слобожан", "Перемоги", "Калинова", "Тополя", "Робоча",
        "Науки", "Парус", "Поля", "Хмельницького", "Героїв", "Космічна",
        "Старокозацька", "Січеславська", "Незалежності", "Титова", "Запорізьке",
        "Донецьке", "Сонячн", "Червоний Камінь", "Велика Діївська", "Шевченка",
    ]),
    (6, 303, ["Робоча", "Перемоги", "Титова", "Кедріна"]),
    (19, 301, [
        "Центральна", "Шосейна", "Партизанська", "Кобзарська", "Шевченка",
        "Дніпровська", "Кільченська", "Базарна", "Абрикосова", "Миру",
        "Сонячна", "Молодіжна", "Садова", "Степова",
    ]),
    (10, 301, ["Університетський", "Металургів", "Поштовий", "Володимира Великого"]),
    (8, 301, ["Свободи", "Тараса Шевченка", "Ювілейний"]),
    (15, 301, ["Центральна", "Соборна", "Дніпровська"]),
    (843, 301, ["Теплична", "Слобожанська", "Будівельників"]),
    (836, 301, ["Центральна", "Некрасова", "Поштова"]),
]

DSO_LABELS = {301: "ДТЕК ДнЕМ", 303: "ЦЕК"}
CITY_LABELS = {
    6: "м. Дніпро",
    19: "м. Підгороднє",
    10: "м. Кривий Ріг",
    8: "м. Кам’янське",
    15: "м. Павлоград",
    843: "смт Слобожанське",
    836: "смт Обухівка",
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
    for attempt in range(3):
        try:
            req = urllib.request.Request(
                url,
                headers={"Accept": "application/json", "User-Agent": "MoyeSvitloSnapshot/2.0"},
            )
            with urllib.request.urlopen(req, timeout=12) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception:
            if attempt == 2:
                return None
            time.sleep(0.35 * (attempt + 1))
    return None


def street_priority(item: dict) -> tuple[int, int, int, str]:
    val = item["value"]
    is_corner = 1 if val.lower().startswith("ріг ") else 0
    city_rank = 0 if item["cityId"] in (6, 19) else 1
    is_cek = 1 if item["dsoId"] == 303 else 0
    return (is_corner, city_rank, is_cek, val)


def main() -> int:
    streets_map: dict[tuple[int, int, int], dict] = {}

    tasks = []
    with ThreadPoolExecutor(max_workers=6) as pool:
        for city_id, dso_id, queries in TARGETS:
            for q in queries:
                tasks.append((
                    city_id,
                    dso_id,
                    pool.submit(
                        fetch_api,
                        "streets",
                        {"regionId": REGION_ID, "cityId": city_id, "dsoId": dso_id, "query": q},
                    ),
                ))
        for city_id, dso_id, fut in tasks:
            res = fut.result()
            if not isinstance(res, list):
                continue
            for row in res:
                if not isinstance(row, dict) or "id" not in row or "value" not in row:
                    continue
                sid = int(row["id"])
                key = (city_id, dso_id, sid)
                if key not in streets_map:
                    streets_map[key] = {
                        "id": sid,
                        "cityId": city_id,
                        "cityName": CITY_LABELS.get(city_id, ""),
                        "value": str(row["value"]).strip(),
                        "dsoId": dso_id,
                        "dsoShort": DSO_LABELS.get(dso_id, str(dso_id)),
                        "houses": [],
                    }

    all_streets = sorted(streets_map.values(), key=street_priority)
    non_corner = [s for s in all_streets if not s["value"].lower().startswith("ріг ")]

    # Обираємо ключові вулиці з усіх міст, включаючи Дніпро та Підгороднє
    selected_for_houses: list[dict] = []
    for cid, limit in [(19, 14), (6, 16), (10, 4), (8, 3), (15, 3), (843, 3), (836, 3)]:
        selected_for_houses.extend([s for s in non_corner if s["cityId"] == cid][:limit])

    with ThreadPoolExecutor(max_workers=6) as pool:
        house_futures = {
            pool.submit(
                fetch_api,
                "houses",
                {
                    "regionId": REGION_ID,
                    "cityId": s["cityId"],
                    "dsoId": s["dsoId"],
                    "streetId": s["id"],
                    "query": "",
                },
            ): s
            for s in selected_for_houses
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

    group_targets = []
    for s in selected_for_houses:
        if s["houses"]:
            group_targets.append((s, s["houses"][0]))
            if s["cityId"] in (19, 6) and len(s["houses"]) > 1:
                group_targets.append((s, s["houses"][1]))

    remaining = max(0, MAX_REQUESTS - _req_count)
    group_targets = group_targets[:remaining]

    with ThreadPoolExecutor(max_workers=6) as pool:
        grp_futures = {
            pool.submit(
                fetch_api,
                "group",
                {
                    "regionId": REGION_ID,
                    "cityId": s["cityId"],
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

    snapshot = {
        "regionId": REGION_ID,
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
