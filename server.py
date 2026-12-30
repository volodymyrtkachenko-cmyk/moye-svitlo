#!/usr/bin/env python3
"""Локальний HTTP-сервер і проксі до публічного API YASNO для «Моє світло · Дніпро та область».

Запуск:
  python3 server.py --port 8080
"""
from __future__ import annotations

import argparse
import functools
import json
import mimetypes
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from scripts.fetch_dtek import OPERATORS, fetch_yasno_schedule  # noqa: E402

YASNO_BASE = "https://app.yasno.ua/api/blackout-service/public/shutdowns"
REMOTE_API_FALLBACK = "https://moye-svitlo.vercel.app"
REGION_ID = 3
DEFAULT_CITY_ID = 6
DEFAULT_CITY_NAME = "м. Дніпро"

LOOKALIKES = str.maketrans(
    "aceiopxkmhtbyACEIOPXKMHTBY",
    "асеіорхкмнтвуАСЕІОРХКМНТВУ",
)

STREET_PREFIX_RE = re.compile(
    r"(?:^|(?<=[\s,./-]))"
    r"(?:вулиця|вул\.?|проспект|просп\.?|пр-т|пр\.?|провулок|пров\.?|"
    r"набережна|наб\.?|бульвар|бул\.?|б-р|площа|пл\.?|тупик|туп\.?|"
    r"узвіз|шосе|ж/м|ж-м|житломасив|м-н|мікрорайон)"
    r"(?=$|[\s,./-])",
    re.IGNORECASE | re.UNICODE,
)

CITY_PREFIX_RE = re.compile(
    r"^(?:м\.|с\.|смт\.?|с-ще|тг|сільська\s+рада|селищна\s+рада|сщ/рада|міська\s+рада)\s+",
    re.IGNORECASE | re.UNICODE,
)

APOSTROPHES_RE = re.compile(r"[’ʼ`ʹ]")

mimetypes.add_type("application/javascript; charset=utf-8", ".js")
mimetypes.add_type("application/javascript; charset=utf-8", ".mjs")
mimetypes.add_type("application/manifest+json; charset=utf-8", ".webmanifest")
mimetypes.add_type("application/json; charset=utf-8", ".json")
mimetypes.add_type("image/svg+xml", ".svg")


class TTLCache:
    """Потокобезпечний кеш у пам'яті з TTL."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._store: dict[str, tuple[float, object]] = {}

    def get(self, key: str):
        now = time.monotonic()
        with self._lock:
            entry = self._store.get(key)
            if not entry:
                return None
            expires_at, value = entry
            if now >= expires_at:
                self._store.pop(key, None)
                return None
            return value

    def set(self, key: str, value: object, ttl: float) -> None:
        with self._lock:
            self._store[key] = (time.monotonic() + ttl, value)


CACHE = TTLCache()
TTL_SCHEDULE = 120.0
TTL_LOOKUP = 900.0
TTL_GROUP = 3600.0

OBLAST_CITIES: list[dict] = []
CITY_BY_ID: dict[int, dict] = {}


def reload_oblast_cities() -> None:
    global OBLAST_CITIES, CITY_BY_ID
    path = ROOT_DIR / "data" / "oblast-cities.json"
    if not path.exists():
        OBLAST_CITIES = []
        CITY_BY_ID = {}
        return
    try:
        raw = json.loads(path.read_text("utf-8"))
        cities = raw.get("cities") if isinstance(raw, dict) else []
        OBLAST_CITIES = [c for c in cities if isinstance(c, dict) and "id" in c and "value" in c]
        by_id: dict[int, dict] = {}
        for c in OBLAST_CITIES:
            by_id[int(c["id"])] = c
            for sid in c.get("dso301Ids") or []:
                by_id.setdefault(int(sid), c)
            for sid in c.get("dso303Ids") or []:
                by_id.setdefault(int(sid), c)
        CITY_BY_ID = by_id
    except Exception:
        OBLAST_CITIES = []
        CITY_BY_ID = {}


reload_oblast_cities()


def normalize_text(text: str) -> str:
    cleaned = APOSTROPHES_RE.sub("'", str(text or ""))
    return " ".join(cleaned.strip().split())


def normalize_city_search(text: str) -> str:
    s = normalize_text(text).translate(LOOKALIKES).casefold()
    s = s.replace('"', "").replace("«", "").replace("»", "")
    s = CITY_PREFIX_RE.sub("", s).strip()
    s = s.replace("підгородне", "підгороднє").replace("подгороднее", "підгороднє").replace("подгородное", "підгороднє")
    return s


def normalize_house_query(query: str) -> str:
    return normalize_text(query).translate(LOOKALIKES)


def strip_street_prefixes(raw_query: str) -> str:
    cleaned = normalize_text(raw_query)
    stripped = STREET_PREFIX_RE.sub(" ", cleaned)
    return " ".join(stripped.replace(",", " ").split())


def extract_street_queries(raw_query: str) -> list[str]:
    """Виділяє ключові пошукові токени (>= 3 символів, найдовший перший)."""
    stripped = strip_street_prefixes(raw_query)
    raw_tokens = re.split(r"[\s,./]+", stripped)
    tokens: list[str] = []
    for tok in raw_tokens:
        t = tok.strip("-'\"")
        if len(t) >= 3 and t.casefold() not in {x.casefold() for x in tokens}:
            tokens.append(t)

    if tokens:
        tokens.sort(key=len, reverse=True)
        return tokens[:2]

    fallback = stripped.strip(" -'\"")
    if len(fallback) >= 2:
        return [fallback]
    raw_clean = normalize_text(raw_query)
    return [raw_clean] if len(raw_clean) >= 2 else []


def _street_matches_tokens(street_value: str, raw_query: str) -> bool:
    stripped = strip_street_prefixes(raw_query)
    if not stripped:
        return True
    haystack = normalize_text(street_value).translate(LOOKALIKES).casefold()
    tokens = [t.strip("-'\"").translate(LOOKALIKES).casefold() for t in re.split(r"[\s,./]+", stripped)]
    significant = [t for t in tokens if len(t) >= 2]
    if not significant:
        return True
    return all(tok in haystack for tok in significant)


def natural_house_key(item: dict) -> tuple:
    val = str(item.get("value") or "").strip()
    m = re.match(r"^(\d+)\s*(.*)$", val)
    if m:
        return (0, int(m.group(1)), m.group(2).casefold(), val.casefold())
    return (1, 0, val.casefold(), val.casefold())


def yasno_get_json(path: str, params: dict | None = None, timeout: float = 10.0) -> tuple[int, object]:
    url = f"{YASNO_BASE}{path}"
    if params:
        qs = urllib.parse.urlencode(params)
        url = f"{url}?{qs}"
    for attempt in range(2):
        req = urllib.request.Request(
            url,
            headers={
                "Accept": "application/json",
                "User-Agent": "MoyeSvitloDniproServer/2.1",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = resp.read().decode("utf-8")
                return resp.status, json.loads(body)
        except urllib.error.HTTPError as err:
            if err.code >= 500 and attempt == 0:
                time.sleep(0.3)
                continue
            return err.code, None
        except Exception:
            if attempt == 0:
                time.sleep(0.3)
                continue
            raise
    return 502, None


def remote_api_get_json(api_path: str, params: dict | None = None, timeout: float = 10.0) -> tuple[int, object]:
    url = f"{REMOTE_API_FALLBACK}{api_path}"
    if params:
        qs = urllib.parse.urlencode(params)
        url = f"{url}?{qs}"
    req = urllib.request.Request(
        url,
        headers={"Accept": "application/json", "User-Agent": "MoyeSvitloLocalFallback/2.1"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        return err.code, None
    except Exception:
        return 502, None


def get_schedule_data() -> dict:
    cached = CACHE.get("schedule")
    if cached is not None:
        return cached
    fresh = fetch_yasno_schedule(timeout=12)
    if fresh:
        fresh["mode"] = "live"
        CACHE.set("schedule", fresh, TTL_SCHEDULE)
        return fresh
    fallback_path = ROOT_DIR / "data" / "schedule.json"
    if fallback_path.exists():
        data = json.loads(fallback_path.read_text("utf-8"))
        data["mode"] = "fallback"
        CACHE.set("schedule", data, 30.0)
        return data
    raise RuntimeError("Schedule unavailable")


def get_cities_data(query: str) -> list[dict]:
    if OBLAST_CITIES:
        q_norm = normalize_city_search(query)
        if not q_norm:
            return OBLAST_CITIES[:30]

        scored: list[tuple[int, int, dict]] = []
        for idx, c in enumerate(OBLAST_CITIES):
            candidates = [c["value"], *(c.get("aliases") or [])]
            best_rank = None
            for cand in candidates:
                c_norm = normalize_city_search(cand)
                if c_norm == q_norm:
                    best_rank = 0
                    break
                if c_norm.startswith(q_norm):
                    best_rank = 1 if best_rank is None else min(best_rank, 1)
                elif q_norm in c_norm or q_norm in normalize_text(cand).translate(LOOKALIKES).casefold():
                    best_rank = 2 if best_rank is None else min(best_rank, 2)
            if best_rank is not None:
                scored.append((best_rank, idx, c))
        scored.sort(key=lambda x: (x[0], x[1]))
        return [x[2] for x in scored[:30]]

    # Резерв на живий YASNO пошук, якщо довідник області ще не згенерований
    q = normalize_text(query) or "Дніп"
    cache_key = f"cities:{q.casefold()}"
    cached = CACHE.get(cache_key)
    if cached is not None:
        return cached
    status, data = yasno_get_json(
        "/addresses/v2/cities",
        {"regionId": REGION_ID, "dsoId": 301, "query": q},
    )
    items = data if status == 200 and isinstance(data, list) else []
    dnipro_entry = {"id": DEFAULT_CITY_ID, "value": DEFAULT_CITY_NAME, "dso301Ids": [6], "dso303Ids": [6]}
    has_dnipro = any(int(item.get("id", 0)) == DEFAULT_CITY_ID for item in items if isinstance(item, dict))
    if not has_dnipro and ("дніп" in q.casefold() or not query.strip()):
        items = [dnipro_entry, *items]
    CACHE.set(cache_key, items, TTL_LOOKUP)
    return items


def _parse_csv_ints(raw: str | None, limit: int) -> list[int]:
    if not raw:
        return []
    out: list[int] = []
    for part in str(raw).split(","):
        p = part.strip()
        if not p:
            continue
        try:
            v = int(p)
            if v not in out:
                out.append(v)
        except ValueError:
            continue
        if len(out) >= limit:
            break
    return out


def get_streets_data(
    city_id: int,
    raw_query: str,
    dso_filter: str = "all",
    city_ids_301: list[int] | None = None,
    city_ids_303: list[int] | None = None,
) -> list[dict]:
    queries = extract_street_queries(raw_query)
    if not queries:
        return []

    city_entry = CITY_BY_ID.get(city_id)
    ids301 = (city_ids_301 or [])[:3]
    ids303 = (city_ids_303 or [])[:2]

    if not ids301 and not ids303:
        if city_entry:
            ids301 = [int(x) for x in (city_entry.get("dso301Ids") or [])[:3]]
            ids303 = [int(x) for x in (city_entry.get("dso303Ids") or [])[:2]]
        else:
            ids301 = [city_id]
            ids303 = [city_id]

    if dso_filter == "301":
        ids303 = []
    elif dso_filter == "303":
        ids301 = []

    cache_key = (
        f"streets:{city_id}:{ids301}:{ids303}:{dso_filter}:"
        f"{normalize_text(raw_query).casefold()}"
    )
    cached = CACHE.get(cache_key)
    if cached is not None:
        return cached

    primary_query = queries[0]
    alt_query = primary_query.translate(LOOKALIKES)
    query_variants = [primary_query] + ([alt_query] if alt_query != primary_query else [])

    targets: list[tuple[int, int, str]] = []
    for cid in ids301:
        for qv in query_variants:
            targets.append((301, cid, qv))
    for cid in ids303:
        for qv in query_variants:
            targets.append((303, cid, qv))

    dedup: dict[tuple[int, int], dict] = {}
    saw_403 = False
    if targets:
        with ThreadPoolExecutor(max_workers=min(6, len(targets))) as pool:
            tasks = [
                (
                    dso_id,
                    cid,
                    pool.submit(
                        yasno_get_json,
                        "/addresses/v2/streets",
                        {"regionId": REGION_ID, "cityId": cid, "dsoId": dso_id, "query": qv},
                    ),
                )
                for dso_id, cid, qv in targets
            ]
            for dso_id, cid, fut in tasks:
                try:
                    status, rows = fut.result()
                except Exception:
                    continue
                if status == 403:
                    saw_403 = True
                    continue
                if status != 200 or not isinstance(rows, list):
                    continue
                meta = OPERATORS.get(dso_id, {"id": dso_id, "short": f"DSO {dso_id}", "name": f"ОСР {dso_id}"})
                for row in rows:
                    if not isinstance(row, dict) or "id" not in row or "value" not in row:
                        continue
                    val = str(row["value"]).strip()
                    if not _street_matches_tokens(val, raw_query):
                        continue
                    sid = int(row["id"])
                    key = (dso_id, sid)
                    if key not in dedup:
                        dedup[key] = {
                            "id": sid,
                            "cityId": cid,
                            "value": val,
                            "dsoId": dso_id,
                            "dsoShort": meta["short"],
                            "dsoName": meta["name"],
                        }

    if not dedup and saw_403:
        st, payload = remote_api_get_json(
            "/api/streets",
            {
                "cityId": city_id,
                "q": raw_query,
                "dso": dso_filter,
                "cityIds301": ",".join(str(x) for x in ids301),
                "cityIds303": ",".join(str(x) for x in ids303),
            },
        )
        if st == 200 and isinstance(payload, dict) and isinstance(payload.get("items"), list):
            items = payload["items"]
            CACHE.set(cache_key, items, TTL_LOOKUP)
            return items

    stripped_cf = strip_street_prefixes(raw_query).translate(LOOKALIKES).casefold()

    def sort_key(item: dict) -> tuple:
        val_cf = item["value"].casefold()
        is_corner = 1 if val_cf.startswith("ріг ") else 0
        exact_prefix = 0 if stripped_cf and strip_street_prefixes(item["value"]).casefold().startswith(stripped_cf) else 1
        dso_rank = 0 if item["dsoId"] == 301 else 1
        return (is_corner, exact_prefix, dso_rank, len(val_cf), val_cf)

    items = sorted(dedup.values(), key=sort_key)
    CACHE.set(cache_key, items, TTL_LOOKUP)
    return items


def get_houses_data(city_id: int, dso_id: int, street_id: int, raw_query: str) -> list[dict]:
    norm_q = normalize_house_query(raw_query)
    cache_key = f"houses:{city_id}:{dso_id}:{street_id}:{norm_q.casefold()}"
    cached = CACHE.get(cache_key)
    if cached is not None:
        return cached

    candidates = [norm_q]
    compact_q = re.sub(r"[\s/]+", "", norm_q)
    if compact_q and compact_q not in candidates:
        candidates.append(compact_q)
    if "/" in norm_q:
        head_q = norm_q.split("/", 1)[0].strip()
        if head_q and head_q not in candidates:
            candidates.append(head_q)

    items: list[dict] = []
    saw_403 = False
    for q in candidates:
        status, rows = yasno_get_json(
            "/addresses/v2/houses",
            {
                "regionId": REGION_ID,
                "cityId": city_id,
                "dsoId": dso_id,
                "streetId": street_id,
                "query": q,
            },
        )
        if status == 403:
            saw_403 = True
            break
        if status == 200 and isinstance(rows, list) and rows:
            items = [
                {"id": int(r["id"]), "value": str(r["value"]).strip()}
                for r in rows
                if isinstance(r, dict) and "id" in r and "value" in r
            ]
            break

    if not items and saw_403:
        st, payload = remote_api_get_json(
            "/api/houses",
            {"cityId": city_id, "dsoId": dso_id, "streetId": street_id, "q": raw_query},
        )
        if st == 200 and isinstance(payload, dict) and isinstance(payload.get("items"), list):
            items = payload["items"]

    items.sort(key=natural_house_key)
    CACHE.set(cache_key, items, TTL_LOOKUP)
    return items


def get_group_data(city_id: int, dso_id: int, street_id: int, house_id: int) -> dict:
    cache_key = f"group:{city_id}:{dso_id}:{street_id}:{house_id}"
    cached = CACHE.get(cache_key)
    if cached is not None:
        return cached

    status, data = yasno_get_json(
        "/addresses/v2/group",
        {
            "regionId": REGION_ID,
            "cityId": city_id,
            "dsoId": dso_id,
            "streetId": street_id,
            "houseId": house_id,
        },
    )
    if status == 403:
        st, payload = remote_api_get_json(
            "/api/group",
            {"cityId": city_id, "dsoId": dso_id, "streetId": street_id, "houseId": house_id},
        )
        if st == 200 and isinstance(payload, dict):
            CACHE.set(cache_key, payload, TTL_GROUP)
            return payload

    meta = OPERATORS.get(dso_id, {"id": dso_id, "short": f"DSO {dso_id}", "name": f"ОСР {dso_id}"})
    if status == 404 or not isinstance(data, dict) or data.get("group") is None or data.get("subgroup") is None:
        res = {
            "queue": None,
            "notFound": True,
            "dsoId": dso_id,
            "dsoShort": meta["short"],
            "dsoName": meta["name"],
        }
        CACHE.set(cache_key, res, 300.0)
        return res

    g = data["group"]
    sg = data["subgroup"]
    res = {
        "group": g,
        "subgroup": sg,
        "queue": f"{g}.{sg}",
        "notFound": False,
        "dsoId": dso_id,
        "dsoShort": meta["short"],
        "dsoName": meta["name"],
    }
    CACHE.set(cache_key, res, TTL_GROUP)
    return res


class SvitloHandler(SimpleHTTPRequestHandler):
    """Обслуговує статичний PWA-фронтенд та REST-ендпоінти `/api/*`."""

    def __init__(self, *args, directory: str | None = None, **kwargs) -> None:
        super().__init__(*args, directory=directory or str(ROOT_DIR), **kwargs)

    def end_headers(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        if path.startswith("/api/"):
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
        if path.startswith("/api/") or path.endswith((".html", ".js", ".css", ".json", ".webmanifest")) or path == "/":
            self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()

    def log_message(self, format: str, *args) -> None:
        if args and len(args) >= 2 and str(args[1]).startswith(("4", "5")):
            super().log_message(format, *args)

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self.end_headers()

    def _send_json(self, payload: object, status: int = HTTPStatus.OK) -> None:
        raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _int_param(self, qs: dict[str, list[str]], name: str, default: int | None = None) -> int | None:
        val = (qs.get(name) or [None])[0]
        if val is None or val == "":
            return default
        try:
            return int(val)
        except ValueError:
            return default

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if not path.startswith("/api/"):
            super().do_GET()
            return

        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)

        try:
            if path == "/api/health":
                self._send_json({
                    "ok": True,
                    "mode": "live",
                    "regionId": REGION_ID,
                    "oblastCitiesCount": len(OBLAST_CITIES),
                    "defaultCity": {"id": DEFAULT_CITY_ID, "value": DEFAULT_CITY_NAME},
                })
                return

            if path == "/api/schedule":
                self._send_json(get_schedule_data())
                return

            if path == "/api/cities":
                q = (qs.get("q") or [""])[0]
                self._send_json({"items": get_cities_data(q)})
                return

            if path == "/api/streets":
                city_id = self._int_param(qs, "cityId", DEFAULT_CITY_ID) or DEFAULT_CITY_ID
                ids_301 = _parse_csv_ints((qs.get("cityIds301") or [None])[0], 3)
                ids_303 = _parse_csv_ints((qs.get("cityIds303") or [None])[0], 2)
                q = (qs.get("q") or [""])[0]
                dso = (qs.get("dso") or ["all"])[0]
                if dso not in ("all", "301", "303"):
                    dso = "all"
                self._send_json({
                    "items": get_streets_data(
                        city_id,
                        q,
                        dso,
                        city_ids_301=ids_301 or None,
                        city_ids_303=ids_303 or None,
                    )
                })
                return

            if path == "/api/houses":
                city_id = self._int_param(qs, "cityId", DEFAULT_CITY_ID)
                dso_id = self._int_param(qs, "dsoId", 301)
                street_id = self._int_param(qs, "streetId", None)
                q = (qs.get("q") or [""])[0]
                if street_id is None:
                    self._send_json({"error": "Missing streetId"}, HTTPStatus.BAD_REQUEST)
                    return
                self._send_json({"items": get_houses_data(city_id or DEFAULT_CITY_ID, dso_id or 301, street_id, q)})
                return

            if path == "/api/group":
                city_id = self._int_param(qs, "cityId", DEFAULT_CITY_ID)
                dso_id = self._int_param(qs, "dsoId", 301)
                street_id = self._int_param(qs, "streetId", None)
                house_id = self._int_param(qs, "houseId", None)
                if street_id is None or house_id is None:
                    self._send_json({"error": "Missing streetId or houseId"}, HTTPStatus.BAD_REQUEST)
                    return
                self._send_json(get_group_data(city_id or DEFAULT_CITY_ID, dso_id or 301, street_id, house_id))
                return

            self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)
        except Exception as err:
            self._send_json({"error": str(err)}, HTTPStatus.BAD_GATEWAY)


def create_server(host: str = "0.0.0.0", port: int = 8080, directory: str | None = None) -> ThreadingHTTPServer:
    handler = functools.partial(SvitloHandler, directory=directory or str(ROOT_DIR))
    ThreadingHTTPServer.allow_reuse_address = True
    return ThreadingHTTPServer((host, port), handler)


def main() -> int:
    ap = argparse.ArgumentParser(description="Моє світло · Дніпро та область — локальний сервер і API-проксі")
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8080)
    args = ap.parse_args()

    srv = create_server(args.host, args.port)
    print(f"Моє світло · Дніпропетровщина запущено на http://localhost:{srv.server_address[1]}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
