"""Забирає графік погодинних відключень усіх черг зі сторінки ДТЕК ДнЕМ.

Запускається в GitHub Actions за розкладом і пише data/schedule.json,
який читає застосунок. Адреса не потрібна: графік черг на сторінці публічний.

Чому браузер, а не requests: сайт ДТЕК захищений від ботів, а справжній
Chromium (Playwright) проходить перевірку сам.

  python scripts/fetch_dtek.py                  # забрати з ДТЕК
  python scripts/fetch_dtek.py --from raw.json  # перетворити збережені сирі дані
"""
from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import json
import sys
from pathlib import Path
from zoneinfo import ZoneInfo

URL = "https://www.dtek-dnem.com.ua/ua/shutdowns"
KYIV = ZoneInfo("Europe/Kyiv")
OUT = Path(__file__).resolve().parent.parent / "data" / "schedule.json"

# Клітинка години ДТЕК -> стан двох півгодин: 0 світло, 1 відключення, 2 можливе
CELL = {
    "yes": (0, 0), "no": (1, 1), "first": (1, 0), "second": (0, 1),
    "maybe": (2, 2), "mfirst": (2, 0), "msecond": (0, 2),
}


def extract(html: str, name: str):
    marker = f"DisconSchedule.{name} = "
    i = html.find(marker)
    if i < 0:
        return None
    obj, _ = json.JSONDecoder().raw_decode(html[i + len(marker):])
    return obj


async def fetch_fact() -> dict | None:
    from playwright.async_api import async_playwright

    async with async_playwright() as p:
        browser = await p.chromium.launch()
        page = await browser.new_page(locale="uk-UA", timezone_id="Europe/Kyiv", user_agent=(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"))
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
            days[date] = out
    return {"source": URL, "dtek_updated": fact.get("update", ""), "days": days}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--from", dest="src", help="сирий JSON із полем fact замість звернення до ДТЕК")
    args = ap.parse_args()

    if args.src:
        raw = json.loads(Path(args.src).read_text("utf-8"))
        fact = raw.get("fact", raw)
    else:
        fact = asyncio.run(fetch_fact())
    if not fact:
        print("Не вдалося отримати графік; data/schedule.json не змінено", file=sys.stderr)
        return 1

    data = normalize(fact)
    if not data["days"]:
        print("Графік порожній; data/schedule.json не змінено", file=sys.stderr)
        return 1

    OUT.parent.mkdir(exist_ok=True)
    old = json.loads(OUT.read_text("utf-8")) if OUT.exists() else {}
    if {k: v for k, v in old.items() if k != "fetched"} == data:
        print("Без змін:", data["dtek_updated"])
        return 0
    data["fetched"] = dt.datetime.now(KYIV).isoformat(timespec="minutes")
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", "utf-8")
    print("Оновлено:", data["dtek_updated"], "днів:", len(data["days"]),
          "черг:", len(next(iter(data["days"].values()))))
    return 0


if __name__ == "__main__":
    sys.exit(main())
