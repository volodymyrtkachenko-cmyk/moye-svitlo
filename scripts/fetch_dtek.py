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
DTEK_MIRROR_URLS = [
    ("https://raw.githubusercontent.com/uapowerguardkit/outage-data-ua/main/data/dnipro.json", "uapowerguardkit/outage-data-ua"),
    ("https://raw.githubusercontent.com/cr1ma/dnipro-outages/main/data/dnipro.json", "cr1ma/dnipro-outages"),
]
DTEK_NOTICE_URL = "https://raw.githubusercontent.com/mrkaktuz/outages-data/data/dtek-dnem.json"
REMOTE_SCHEDULE_FALLBACK = "https://moye-svitlo.vercel.app/api/schedule"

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
ROOT_DIR = Path(__file__).resolve().parent.parent
OUT = ROOT_DIR / "data" / "schedule.json"
HIST = ROOT_DIR / "data" / "history.json"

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

# Для фактів із дзеркал трактуємо невизначені слоти як 0, щоб не показувати фальшиве відключення
MIRROR_CELL = {
    "yes": (0, 0),
    "no": (1, 1),
    "first": (1, 0),
    "second": (0, 1),
    "maybe": (0, 0),
    "mfirst": (0, 0),
    "msecond": (0, 0),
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


def has_any_outage(day_queues: dict[str, list[int]] | None) -> bool:
    if not isinstance(day_queues, dict):
        return False
    return any(isinstance(arr, list) and any(v == 1 for v in arr) for arr in day_queues.values())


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
    day_meta: dict[str, str] = {}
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
                has_definite = isinstance(slots, list) and any(
                    isinstance(s, dict) and s.get("type") == "Definite" for s in slots
                )
                # Під час EmergencyShutdowns або WaitingForSchedule порожні слоти НЕ означають "світло є 24/7"
                if status in ("ScheduleApplies", "NoOutages") or has_definite:
                    days.setdefault(date_str, {})[q] = slots_to_48(slots, outage_val=1)
                    day_meta[date_str] = "yasno"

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
        "dayMeta": {k: day_meta[k] for k in sorted(day_meta.keys())},
        "statuses": {k: statuses[k] for k in sorted(statuses.keys())},
        "probable": ordered_probable,
    }


def parse_mirror_dnipro(raw: dict, source_name: str) -> dict | None:
    """Розбирає DisconSchedule.fact і attention із публічного JSON-дзеркала Дніпра."""
    if not isinstance(raw, dict):
        return None
    days: dict[str, dict[str, list[int]]] = {}
    fact = raw.get("fact") if isinstance(raw.get("fact"), dict) else {}
    fact_data = fact.get("data") if isinstance(fact.get("data"), dict) else {}
    for ts, groups in sorted(fact_data.items(), key=lambda x: int(x[0])):
        try:
            date_str = dt.datetime.fromtimestamp(int(ts), KYIV).date().isoformat()
        except (TypeError, ValueError):
            continue
        out: dict[str, list[int]] = {}
        for group_key, cells in (groups or {}).items():
            if not isinstance(cells, dict):
                continue
            slots: list[int] = []
            for h in range(1, 25):
                slots.extend(MIRROR_CELL.get(cells.get(str(h), "yes"), (0, 0)))
            out[str(group_key).replace("GPV", "").strip()] = slots
        if out and has_any_outage(out):
            days[date_str] = {q: out[q] for q in sort_queues(out.keys())}

    updated_dt = _parse_iso_kyiv(raw.get("lastUpdated"))
    updated_str = updated_dt.strftime("%d.%m.%Y %H:%M") if updated_dt else str(fact.get("update") or "")
    att = raw.get("attention") if isinstance(raw.get("attention"), dict) else {}
    att_text = str(att.get("text") or "").strip()
    notice = None
    if att_text:
        notice = {
            "text": att_text,
            "fetchedAt": str(raw.get("lastUpdated") or ""),
            "sourceUpdatedAt": updated_str,
            "sourceUrl": URL,
            "attribution": source_name,
        }
    return {"days": days, "notice": notice, "updated": updated_str, "source_name": source_name}


def fetch_mirror_dnipro(timeout: int = 10) -> dict | None:
    """Забирає резервні дані фактів ГПВ та банер уваги з публічних GitHub-дзеркал."""
    best_days: dict[str, dict[str, list[int]]] = {}
    best_notice: dict | None = None
    best_updated = ""
    best_source = ""
    for url, name in DTEK_MIRROR_URLS:
        try:
            raw = _fetch_json(url, timeout=timeout)
        except Exception as err:
            print(f"Дзеркало {name} недоступне: {err}", file=sys.stderr)
            continue
        parsed = parse_mirror_dnipro(raw, name)
        if not parsed:
            continue
        if not best_days and parsed["days"]:
            best_days = parsed["days"]
            best_updated = parsed["updated"]
            best_source = parsed["source_name"]
        if not best_notice and parsed["notice"]:
            best_notice = parsed["notice"]
        if best_days and best_notice:
            break
    if not best_days and not best_notice:
        return None
    return {"days": best_days, "notice": best_notice, "updated": best_updated, "source_name": best_source}


def _notice_is_fresh(fetched_at: str, source_updated_at: str, max_age_hours: int = 36) -> bool:
    now = dt.datetime.now(KYIV)
    for cand in (fetched_at,):
        parsed = _parse_iso_kyiv(cand)
        if parsed and (now - parsed).total_seconds() <= max_age_hours * 3600:
            return True
    if source_updated_at:
        try:
            parsed = dt.datetime.strptime(source_updated_at, "%d.%m.%Y %H:%M").replace(tzinfo=KYIV)
            if (now - parsed).total_seconds() <= max_age_hours * 3600:
                return True
        except ValueError:
            pass
    return False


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
    fetched_at = str(notice.get("fetchedAt") or "")
    source_updated_at = str(status_obj.get("sourceUpdatedAt") or "")
    if not _notice_is_fresh(fetched_at, source_updated_at, max_age_hours=36):
        return None
    return {
        "text": str(notice.get("text") or "").strip(),
        "fetchedAt": fetched_at,
        "sourceUpdatedAt": source_updated_at,
        "sourceUrl": URL,
        "attribution": "mrkaktuz/outages-data (CC BY 4.0)",
    }


def load_preserved_day(date_key: str) -> dict[str, list[int]] | None:
    """Повертає збережений непорожній графік дня з schedule.json або history.json."""
    for path, is_history in ((OUT, False), (HIST, True)):
        if not path.exists():
            continue
        try:
            raw = json.loads(path.read_text("utf-8"))
        except Exception:
            continue
        raw_day = (raw.get("days") or {}).get(date_key) if is_history else (
            ((raw.get("operators") or {}).get("301") or {}).get("days") or raw.get("days") or {}
        ).get(date_key)
        if not isinstance(raw_day, dict):
            continue
        out: dict[str, list[int]] = {}
        for q, val in raw_day.items():
            if isinstance(val, str) and len(val) == 48:
                out[q] = [1 if ch == "1" else 0 for ch in val]
            elif isinstance(val, list) and len(val) == 48:
                out[q] = [1 if v == 1 else 0 for v in val]
        if has_any_outage(out):
            return {q: out[q] for q in sort_queues(out.keys())}
    return None


def merge_mirror_and_preserve(op301: dict, mirror: dict | None, today_key: str | None = None) -> dict:
    """Об'єднує фактичні графіки з дзеркала та зберігає останній непорожній графік під час екстрених відключень."""
    days = op301.setdefault("days", {})
    day_meta = op301.setdefault("dayMeta", {})
    statuses = op301.setdefault("statuses", {})
    queues = set(op301.get("queues") or [])

    if mirror and mirror.get("days"):
        for dkey, dqueues in mirror["days"].items():
            if not days.get(dkey):
                days[dkey] = dqueues
                day_meta[dkey] = "reference_gpv" if statuses.get(dkey) == "EmergencyShutdowns" else "mirror_fact"
                queues.update(dqueues.keys())
        if not op301.get("updated") and mirror.get("updated"):
            op301["updated"] = mirror["updated"]

    tkey = today_key or dt.datetime.now(KYIV).date().isoformat()
    if not days.get(tkey):
        preserved = load_preserved_day(tkey)
        if preserved:
            days[tkey] = preserved
            day_meta[tkey] = "reference_gpv"
            queues.update(preserved.keys())

    op301["days"] = {k: days[k] for k in sorted(days.keys())}
    op301["dayMeta"] = {k: day_meta[k] for k in sorted(day_meta.keys())}
    op301["queues"] = sort_queues(list(queues))
    return op301


def fetch_yasno_schedule(timeout: int = 15, allow_remote_fallback: bool = True) -> dict | None:
    """Забирає та нормалізує графіки ДТЕК ДнЕМ (301) та ЦЕК (303) з API YASNO та дзеркал."""
    operators_out: dict[str, dict] = {}
    yasno_ok = True
    for dso_id in (301, 303):
        planned_url = YASNO_PLANNED_URL.format(region_id=REGION_ID, dso_id=dso_id)
        probable_url = YASNO_PROBABLE_URL.format(region_id=REGION_ID, dso_id=dso_id)
        try:
            planned_raw = _fetch_json(planned_url, timeout=timeout)
        except Exception as err:
            print(f"YASNO planned-outages для dsoId={dso_id} недоступний: {err}", file=sys.stderr)
            if dso_id == 301:
                yasno_ok = False
                break
            continue

        probable_raw = None
        try:
            probable_raw = _fetch_json(probable_url, timeout=timeout)
        except Exception as err:
            print(f"YASNO probable-outages для dsoId={dso_id} недоступний: {err}", file=sys.stderr)

        operators_out[str(dso_id)] = normalize_yasno_operator(dso_id, planned_raw, probable_raw)

    mirror = fetch_mirror_dnipro(timeout=10)

    if not yasno_ok and allow_remote_fallback:
        try:
            remote = _fetch_json(REMOTE_SCHEDULE_FALLBACK, timeout=timeout)
            if isinstance(remote, dict) and (remote.get("operators") or remote.get("days")):
                ops = remote.get("operators") or {}
                for op in ops.values():
                    if not isinstance(op, dict):
                        continue
                    op_days = op.get("days") or {}
                    op_statuses = op.get("statuses") or {}
                    for dk in list(op_days.keys()):
                        if op_statuses.get(dk) in ("EmergencyShutdowns", "WaitingForSchedule") and not has_any_outage(op_days[dk]):
                            op_days.pop(dk, None)
                    op["days"] = op_days
                if "301" in ops:
                    merge_mirror_and_preserve(ops["301"], mirror)
                    remote["days"] = ops["301"]["days"]
                    remote["dayMeta"] = ops["301"]["dayMeta"]
                    remote["statuses"] = ops["301"]["statuses"]
                    remote["dtek_updated"] = ops["301"].get("updated") or remote.get("dtek_updated") or ""
                if mirror and mirror.get("notice"):
                    remote["dtek_notice"] = mirror["notice"]
                print("Отримано графік через резервний Vercel API", file=sys.stderr)
                return remote
        except Exception as err:
            print(f"Резервний Vercel API недоступний: {err}", file=sys.stderr)

    if "301" not in operators_out:
        if not mirror or not mirror.get("days"):
            return None
        operators_out["301"] = {
            "id": 301,
            "name": OPERATORS[301]["name"],
            "short": OPERATORS[301]["short"],
            "queues": [],
            "updated": mirror.get("updated") or "",
            "days": {},
            "dayMeta": {},
            "statuses": {},
            "probable": {},
        }

    primary = merge_mirror_and_preserve(operators_out["301"], mirror)
    if not primary.get("days") and not primary.get("probable") and not primary.get("statuses"):
        return None

    notice = (mirror.get("notice") if mirror else None) or fetch_dtek_notice(timeout=10)
    return {
        "source": YASNO_SOURCE if yasno_ok else (mirror.get("source_name") if mirror else YASNO_SOURCE),
        "dtek_updated": primary["updated"],
        "dtek_notice": notice,
        "days": primary["days"],
        "dayMeta": primary["dayMeta"],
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
