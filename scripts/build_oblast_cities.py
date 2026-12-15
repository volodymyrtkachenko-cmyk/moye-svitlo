"""Формує повний каталог населених пунктів Дніпропетровської області у data/oblast-cities.json.

Об'єднує довідники міст, смт, сіл та ТГ для ДТЕК ДнЕМ (dsoId=301) та ЦЕК (dsoId=303),
зливає дублікати написання (напр., «м. Підгороднє» / «м. Підгородне» / «тг Підгородненська»,
«м. Кам’янське» / «м. Кам'янське») та зберігає крос-ОСР ідентифікатори для кожного населеного пункту.

  python3 scripts/build_oblast_cities.py
"""
from __future__ import annotations

import datetime as dt
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

CITIES_URL = "https://app.yasno.ua/api/blackout-service/public/shutdowns/addresses/v2/cities"
REGION_ID = 3
KYIV = ZoneInfo("Europe/Kyiv")
OUT = Path(__file__).resolve().parent.parent / "data" / "oblast-cities.json"

QUERIES_301 = ["а", "о", "е", "и", "і", "у", "я", "ю", "є", "ї", "м.", "с.", "смт", "тг"]
QUERIES_303 = ["а", "о", "е", "и", "і", "у", "м.", "с."]

PRIORITY_CORES = [
    "дніпро",
    "підгороднє",
    "кривий ріг",
    "кам'янське",
    "павлоград",
    "нікополь",
    "самар",
    "новомосковськ",
    "марганець",
    "жовті води",
    "синельникове",
    "слобожанське",
    "обухівка",
    "новоолександрівка",
    "покров",
    "тернівка",
    "першотравенськ",
    "шахтарське",
    "вільногірськ",
    "п'ятихатки",
    "верхньодніпровськ",
    "апостолове",
    "зеленодольськ",
    "перещепине",
]

PREFIX_RE = re.compile(
    r"^(?:м\.|с\.|смт\.?|с-ще|тг|сільська\s+рада|селищна\s+рада|сщ/рада|міська\s+рада)\s+",
    re.IGNORECASE | re.UNICODE,
)
SUFFIX_RE = re.compile(
    r"\s+(?:сільська\s+рада|селищна\s+рада|міська\s+рада|тг)$",
    re.IGNORECASE | re.UNICODE,
)


def fetch_cities(dso_id: int, query: str) -> list[dict]:
    qs = urllib.parse.urlencode({"regionId": REGION_ID, "dsoId": dso_id, "query": query})
    url = f"{CITIES_URL}?{qs}"
    for attempt in range(3):
        try:
            req = urllib.request.Request(
                url,
                headers={"Accept": "application/json", "User-Agent": "MoyeSvitloOblastBuilder/1.0"},
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                return data if isinstance(data, list) else []
        except Exception:
            if attempt == 2:
                return []
            time.sleep(0.4 * (attempt + 1))
    return []


def type_rank(value: str) -> int:
    low = value.strip().casefold()
    if low.startswith("м."):
        return 0
    if low.startswith("смт"):
        return 1
    if low.startswith("с-ще"):
        return 2
    if low.startswith("с."):
        return 3
    if low.startswith("тг") or "рада" in low:
        return 5
    return 4


def canonical_core(value: str) -> str:
    s = value.strip().replace('"', "").replace("«", "").replace("»", "")
    s = re.sub(r"[’ʼ`ʹ]", "'", s)
    s = " ".join(s.split())
    for _ in range(2):
        s = PREFIX_RE.sub("", s).strip()
        s = SUFFIX_RE.sub("", s).strip()
    low = s.casefold()
    if low in ("підгородне", "підгороднє", "підгородненська"):
        return "підгороднє"
    return low


def main() -> int:
    raw_301: dict[int, str] = {}
    raw_303: dict[int, str] = {}

    for q in QUERIES_301:
        for row in fetch_cities(301, q):
            if isinstance(row, dict) and "id" in row and "value" in row:
                raw_301[int(row["id"])] = " ".join(str(row["value"]).strip().split())

    for q in QUERIES_303:
        for row in fetch_cities(303, q):
            if isinstance(row, dict) and "id" in row and "value" in row:
                raw_303[int(row["id"])] = " ".join(str(row["value"]).strip().split())

    if not raw_301:
        print("Не вдалося завантажити міста області з YASNO API", file=sys.stderr)
        return 1

    merged: dict[str, dict] = {}

    def ingest(cid: int, value: str, dso_id: int) -> None:
        core = canonical_core(value)
        if not core:
            return
        entry = merged.get(core)
        if not entry:
            entry = {
                "core": core,
                "candidates": [],
                "dso301Ids": [],
                "dso303Ids": [],
                "aliases": [],
            }
            merged[core] = entry
        entry["candidates"].append((type_rank(value), 0 if "’" in value or "є" in value.casefold() else 1, -cid if core == "підгороднє" else cid, value, cid))
        target_list = entry["dso301Ids"] if dso_id == 301 else entry["dso303Ids"]
        if cid not in target_list:
            target_list.append(cid)
        if value not in entry["aliases"]:
            entry["aliases"].append(value)

    for cid, val in raw_301.items():
        ingest(cid, val, 301)
    for cid, val in raw_303.items():
        ingest(cid, val, 303)

    cities_out: list[dict] = []
    for entry in merged.values():
        # Для Підгороднього обираємо м. Підгороднє (id=19) головним
        cands = sorted(entry["candidates"], key=lambda x: (x[0], x[1], x[2]))
        best_val = cands[0][3]
        best_id = entry["dso301Ids"][0] if entry["dso301Ids"] else entry["dso303Ids"][0]
        if entry["core"] == "підгороднє" and 19 in entry["dso301Ids"]:
            best_id = 19
            best_val = "м. Підгороднє"
            entry["dso301Ids"] = [19] + [x for x in entry["dso301Ids"] if x != 19]

        # Залишаємо лише ті aliases, що відрізняються від канонічної назви
        aliases = [a for a in entry["aliases"] if a != best_val]
        cities_out.append({
            "id": best_id,
            "value": best_val,
            "dso301Ids": entry["dso301Ids"][:4],
            "dso303Ids": entry["dso303Ids"][:3],
            "aliases": aliases[:6],
            "_core": entry["core"],
        })

    priority_index = {name: idx for idx, name in enumerate(PRIORITY_CORES)}

    def sort_key(item: dict) -> tuple:
        p = priority_index.get(item["_core"], 999)
        return (p, type_rank(item["value"]), item["_core"])

    cities_out.sort(key=sort_key)
    for item in cities_out:
        item.pop("_core", None)

    payload = {
        "regionId": REGION_ID,
        "generated": dt.datetime.now(KYIV).isoformat(timespec="minutes"),
        "count": len(cities_out),
        "cities": cities_out,
    }
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", "utf-8")
    print(f"Збережено {OUT.name}: {len(cities_out)} населених пунктів області (301: {len(raw_301)}, 303: {len(raw_303)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
