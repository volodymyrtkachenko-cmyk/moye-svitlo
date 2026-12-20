"""Забирає графік погодинних відключень усіх черг для м. Дніпро (ДТЕК ДнЕМ та ЦЕК).

Основне джерело — публічний REST API YASNO (`app.yasno.ua`), який віддає
актуальні підтверджені графіки (`planned-outages`) і тижневі прогнози
(`probable-outages`) для ДТЕК ДнЕМ (dsoId=301) та ЦЕК (dsoId=303).

Резервний варіант — читання `DisconSchedule.fact` зі сторінки ДТЕК (або `--from`).

  python scripts/fetch_dtek.py                  # забрати з публічного API YASNO (із резервом Playwright)
  python scripts/fetch_dtek.py --from raw.json  # перетворити збережені сирі дані ДТЕК
"""
from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

URL = "https://www.dtek-dnem.com.ua/ua/shutdowns"
YASNO_SOURCE = "https://app.yasno.ua/api/blackout-service/public/shutdowns"
YASNO_PLANNED_URL = (
    "https://app.yasno.ua/api/blackout-service/public/shutdowns"
    "/regions/{region_id}/dsos/{dso_id}/planned-outages"
)
YASNO_PROBABLE_URL = (
    "https://app.yasno.ua/api/blackout-service/public/shutdowns"
    "/probable-outages?regionId={region_id}&dsoId={dso_id}"
)
DTEK_NOTICE_URL = "https://raw.githubusercontent.com/mrkaktuz/outages-data/data/dtek-dnem.json"

REGION_ID = 3  # Дніпропетровська область / м. Дніпро
OPERATORS = {
    301: {
        "id": 301,
        "name": "АТ «ДТЕК Дніпровські електромережі»",
        "short": "ДТЕК ДнЕМ",
    },
    303: {
        "id": 303,
        "name": "ПрАТ «ПЕЕМ «ЦЕК»",
        "short": "ЦЕК",
    },
}

KYIV = ZoneInfo("Europe/Kyiv")
OUT = Path(__file__).resolve().parent.parent / "data" / "schedule.json"

# Клітинка години ДТЕК -> стан двох півгодин: 0 світло, 1 відключення, 2 можливе
CELL = {
    "yes": (0, 0),
    "no": (1, 1),
    "first": (1, 0),
    "second": (0, 1),
    "maybe": (2, 2),
    "mfirst": (2, 0),
    "msecond": (0, 2),
}

STATUS_PRIORITY = {
    "EmergencyShutdowns": 4,
    "ScheduleApplies": 3,
    "NoOutages": 2,
    "WaitingForSchedule": 1,
}


def queue_sort_key(queue: str) -> tuple[int, int, str]:
    parts = str(queue).split(".", 1)
    try:
        major = int(parts[0])
        minor = int(parts[1]) if len(parts) > 1 else 0
        return (major, minor, queue)
    except ValueError:
        return (999, 999, queue)


def sort_queues(queues: list[str] | set[str]) -> list[str]:
    return sorted(set(queues), key=queue_sort_key)


def slots_to_48(slots: list[dict] | None, outage_val: int = 1) -> list[int]:
    """Перетворює інтервали {start, end, type} у масив із 48 півгодинних слотів."""
    arr = [0] * 48
    if not isinstance(slots, list):
        return arr
    for slot in slots:
        if not isinstance(slot, dict) or slot.get("type") != "Definite":
            continue
        try:
            start = max(0, min(1440, int(slot.get("start", 0))))
            end = max(0, min(1440, int(slot.get("end", 0))))
        except (TypeError, ValueError):
            continue
        if end <= start:
            continue
        for i in range(48):
            slot_start = i * 30
            slot_end = slot_start + 30
            if start < slot_end and end > slot_start:
                arr[i] = outage_val
    return arr


def _parse_iso_kyiv(ts_str: str | None) -> dt.datetime | None:
    if not ts_str or not isinstance(ts_str, str):
        return None
    try:
        cleaned = ts_str.replace("Z", "+00:00")
        parsed = dt.datetime.fromisoformat(cleaned)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=KYIV)
        return parsed.astimezone(KYIV)
    except ValueError:
        return None


def _pick_status(current: str | None, candidate: str | None) -> str | None:
    if not candidate:
        return current
    if not current:
        return candidate
    if STATUS_PRIORITY.get(candidate, 0) >= STATUS_PRIORITY.get(current, 0):
        return candidate
    return current


def _fetch_json(url: str, timeout: int = 15) -> dict:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "MoyeSvitloDnipro/2.0 (+https://github.com/volodymyrtkachenko-cmyk/moye-svitlo)",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def normalize_yasno_operator(
    dso_id: int,
    planned_raw: dict,
    probable_raw: dict | None = None,
) -> dict:
    """Нормалізує відповіді planned-outages і probable-outages для одного ОСР."""
    meta = OPERATORS.get(
        dso_id,
        {"id": dso_id, "name": f"ОСР {dso_id}", "short": f"DSO {dso_id}"},
    )
    days: dict[str, dict[str, list[int]]] = {}
    statuses: dict[str, str] = {}
    latest_dt: dt.datetime | None = None
    all_queues: set[str] = set()

    if isinstance(planned_raw, dict):
        for queue, payload in planned_raw.items():
            if not isinstance(payload, dict):
                continue
            q = str(queue).strip()
            all_queues.add(q)

            upd = _parse_iso_kyiv(payload.get("updatedOn"))
            if upd and (latest_dt is None or upd > latest_dt):
                latest_dt = upd

            for day_key in ("today", "tomorrow"):
                block = payload.get(day_key)
                if not isinstance(block, dict):
                    continue
                date_str = str(block.get("date") or "")[:10]
                if not date_str:
                    continue
                status = str(block.get("status") or "")
                if status:
                    statuses[date_str] = _pick_status(statuses.get(date_str), status) or status
                slots = block.get("slots") or []
                if status != "WaitingForSchedule" or len(slots) > 0:
                    days.setdefault(date_str, {})[q] = slots_to_48(slots, outage_val=1)

    probable: dict[str, dict[str, list[int]]] = {}
    groups_map = (
        (probable_raw or {})
        .get(str(REGION_ID), {})
        .get("dsos", {})
        .get(str(dso_id), {})
        .get("groups", {})
    )
    if isinstance(groups_map, dict):
        for queue, gdata in groups_map.items():
            if not isinstance(gdata, dict):
                continue
            q = str(queue).strip()
            all_queues.add(q)
            raw_slots = gdata.get("slots") or {}
            if not isinstance(raw_slots, dict):
                continue
            week_out: dict[str, list[int]] = {}
            for wd in range(7):
                wd_key = str(wd)
                week_out[wd_key] = slots_to_48(raw_slots.get(wd_key), outage_val=2)
            probable[q] = week_out

    ordered_days: dict[str, dict[str, list[int]]] = {}
    for dkey in sorted(days.keys()):
        ordered_days[dkey] = {q: days[dkey][q] for q in sort_queues(days[dkey].keys())}

    ordered_probable = {q: probable[q] for q in sort_queues(probable.keys())}
    updated_str = latest_dt.strftime("%d.%m.%Y %H:%M") if latest_dt else ""

    return {
        "id": meta["id"],
        "name": meta["name"],
        "short": meta["short"],
        "queues": sort_queues(all_queues),
        "updated": updated_str,
        "days": ordered_days,
        "statuses": {k: statuses[k] for k in sorted(statuses.keys())},
        "probable": ordered_probable,
    }


def fetch_dtek_notice(timeout: int = 10) -> dict | None:
    """Забирає актуальний банер «Увага» зі сторінки ДТЕК ДнЕМ (CC BY 4.0 фід)."""
    try:
        raw = _fetch_json(DTEK_NOTICE_URL, timeout=timeout)
    except Exception:
        return None
    if not isinstance(raw, dict):
        return None
    notice = raw.get("notice")
    if not isinstance(notice, dict) or not str(notice.get("text") or "").strip():
        return None
    status_obj = raw.get("status") if isinstance(raw.get("status"), dict) else {}
    return {
        "text": str(notice.get("text") or "").strip(),
        "fetchedAt": str(notice.get("fetchedAt") or ""),
        "sourceUpdatedAt": str(status_obj.get("sourceUpdatedAt") or ""),
        "sourceUrl": URL,
        "attribution": "mrkaktuz/outages-data (CC BY 4.0)",
    }


def fetch_yasno_schedule(timeout: int = 15) -> dict | None:
    """Забирає та нормалізує графіки ДТЕК ДнЕМ (301) та ЦЕК (303) з API YASNO."""
    operators_out: dict[str, dict] = {}
    for dso_id in (301, 303):
        planned_url = YASNO_PLANNED_URL.format(region_id=REGION_ID, dso_id=dso_id)
        probable_url = YASNO_PROBABLE_URL.format(region_id=REGION_ID, dso_id=dso_id)
        try:
            planned_raw = _fetch_json(planned_url, timeout=timeout)
        except Exception as err:
            print(f"YASNO planned-outages для dsoId={dso_id} недоступний: {err}", file=sys.stderr)
            if dso_id == 301:
                return None
            continue

        probable_raw = None
        try:
            probable_raw = _fetch_json(probable_url, timeout=timeout)
        except Exception as err:
            print(f"YASNO probable-outages для dsoId={dso_id} недоступний: {err}", file=sys.stderr)

        operators_out[str(dso_id)] = normalize_yasno_operator(dso_id, planned_raw, probable_raw)

    primary = operators_out.get("301")
    if not primary or (not primary["days"] and not primary["probable"]):
        return None

    notice = fetch_dtek_notice(timeout=10)

    return {
        "source": YASNO_SOURCE,
        "dtek_updated": primary["updated"],
        "dtek_notice": notice,
        "days": primary["days"],
        "statuses": primary["statuses"],
        "probable": primary["probable"],
        "operators": operators_out,
    }


def extract(html: str, name: str):
    marker = f"DisconSchedule.{name} = "
    i = html.find(marker)
    if i < 0:
        return None
    obj, _ = json.JSONDecoder().raw_decode(html[i + len(marker) :])
    return obj


async def fetch_fact() -> dict | None:
    from playwright.async_api import async_playwright

    async with async_playwright() as p:
        browser = await p.chromium.launch()
        page = await browser.new_page(
            locale="uk-UA",
            timezone_id="Europe/Kyiv",
            user_agent=(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
            ),
        )
        try:
            for attempt in range(3):
                await page.goto(URL, wait_until="networkidle", timeout=60_000)
                html = await page.content()
                fact = extract(html, "fact")
                if fact:
                    return fact
                print(f"спроба {attempt + 1}: DisconSchedule.fact не знайдено", file=sys.stderr)
                await page.wait_for_timeout(5_000)
            return None
        finally:
            await browser.close()


def normalize(fact: dict) -> dict:
    days = {}
    for ts, groups in sorted((fact.get("data") or {}).items(), key=lambda x: int(x[0])):
        date = dt.datetime.fromtimestamp(int(ts), KYIV).date().isoformat()
        out = {}
        for group, cells in (groups or {}).items():
            slots = []
            for h in range(1, 25):  # ДТЕК нумерує години 1..24
                slots.extend(CELL.get((cells or {}).get(str(h), "yes"), (0, 0)))
            out[group.replace("GPV", "")] = slots
        if out:
            days[date] = {q: out[q] for q in sort_queues(out.keys())}
    statuses = {d: "ScheduleApplies" for d in days}
    queues = sort_queues(next(iter(days.values())).keys()) if days else []
    updated = fact.get("update", "")
    return {
        "source": URL,
        "dtek_updated": updated,
        "days": days,
        "statuses": statuses,
        "probable": {},
        "operators": {
            "301": {
                "id": 301,
                "name": OPERATORS[301]["name"],
                "short": OPERATORS[301]["short"],
                "queues": queues,
                "updated": updated,
                "days": days,
                "statuses": statuses,
                "probable": {},
            }
        },
    }


def meaningful(data: dict) -> dict:
    """Дані без позначок часу перевірки: якщо змінились лише вони, новий коміт (і викладка на Vercel) не потрібен."""
    out = {k: v for k, v in data.items() if k != "fetched"}
    if isinstance(out.get("dtek_notice"), dict):
        out["dtek_notice"] = {k: v for k, v in out["dtek_notice"].items() if k != "fetchedAt"}
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--from", dest="src", help="сирий JSON із полем fact замість запиту до API")
    ap.add_argument(
        "--playwright-fallback",
        action="store_true",
        help="використати Playwright-парсер ДТЕК, якщо API YASNO недоступне",
    )
    args = ap.parse_args()

    data: dict | None = None
    if args.src:
        raw = json.loads(Path(args.src).read_text("utf-8"))
        fact = raw.get("fact", raw)
        if fact:
            data = normalize(fact)
    else:
        data = fetch_yasno_schedule()
        if not data and args.playwright_fallback:
            print("Перехід на резервне завантаження через Playwright…", file=sys.stderr)
            fact = asyncio.run(fetch_fact())
            if fact:
                data = normalize(fact)

    if not data or (not data.get("days") and not data.get("probable")):
        print("Не вдалося отримати графік; data/schedule.json не змінено", file=sys.stderr)
        return 1

    OUT.parent.mkdir(exist_ok=True)
    old = json.loads(OUT.read_text("utf-8")) if OUT.exists() else {}
    if meaningful(old) == meaningful(data):
        print("Без змін:", data.get("dtek_updated", ""))
        return 0
    data["fetched"] = dt.datetime.now(KYIV).isoformat(timespec="minutes")
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", "utf-8")
    day_count = len(data.get("days") or {})
    first_day = next(iter((data.get("days") or {}).values()), {})
    print(
        "Оновлено:",
        data.get("dtek_updated", ""),
        "днів:",
        day_count,
        "черг ДТЕК:",
        len(first_day),
        "операторів:",
        len(data.get("operators") or {}),
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
