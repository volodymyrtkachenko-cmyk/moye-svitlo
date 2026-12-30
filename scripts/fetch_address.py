"""Забирає з сайту ДТЕК ДнЕМ інформацію «за вашою адресою» (жовтий блок на сторінці відключень).

Адреса береться зі змінних середовища DTEK_CITY, DTEK_STREET, DTEK_HOUSE
(у GitHub Actions це секрети репозиторію) і НЕ записується у вихідний файл.

Сайт ДТЕК захищений від ботів, тому сторінка відкривається справжнім браузером
(Playwright), а запит адреси виконується зсередини цієї сторінки.

Результат: data/address.json
  {"active": bool, "reason": "...", "start": "04:19 16.12.2026", "end": "10:30 16.12.2026",
   "queue": "3.1", "dtek_updated": "...", "fetched": "..."}
"""
from __future__ import annotations

import asyncio
import datetime as dt
import json
import os
import sys
from pathlib import Path
from zoneinfo import ZoneInfo

URL = "https://www.dtek-dnem.com.ua/ua/shutdowns"
KYIV = ZoneInfo("Europe/Kyiv")
OUT = Path(__file__).resolve().parent.parent / "data" / "address.json"

LATIN_TO_CYR = str.maketrans("ABCEHIKMOPTXaceiopxy", "АВСЕНІКМОРТХасеіорху")

JS_HOME = """
async ({city, street}) => {
  const csrf = document.querySelector('meta[name="csrf-token"]')?.content || '';
  const ajax = document.querySelector('meta[name="ajaxUrl"]')?.content || '/ua/ajax';
  const now = new Date();
  const p = n => String(n).padStart(2, '0');
  const upd = `${p(now.getDate())}.${p(now.getMonth()+1)}.${now.getFullYear()} ${p(now.getHours())}:${p(now.getMinutes())}`;
  const body = new URLSearchParams();
  body.append('method', 'getHomeNum');
  body.append('data[0][name]', 'city');   body.append('data[0][value]', city);
  body.append('data[1][name]', 'street'); body.append('data[1][value]', street);
  body.append('data[2][name]', 'updateFact'); body.append('data[2][value]', upd);
  try {
    const r = await fetch(ajax, {method: 'POST', body,
      headers: {'X-CSRF-Token': csrf, 'X-Requested-With': 'XMLHttpRequest'}});
    const text = await r.text();
    try { return {home: JSON.parse(text), err: null}; }
    catch (e) { return {home: null, err: 'HTTP ' + r.status + ': ' + text.slice(0, 200)}; }
  } catch (e) { return {home: null, err: String(e)}; }
}
"""


def norm_house(h: str) -> str:
    return h.strip().translate(LATIN_TO_CYR).replace(" ", "").upper()


def extract(html: str, name: str):
    marker = f"DisconSchedule.{name} = "
    i = html.find(marker)
    if i < 0:
        return None
    obj, _ = json.JSONDecoder().raw_decode(html[i + len(marker):])
    return obj


async def fetch(city: str, street: str) -> tuple[dict | None, str, bool]:
    from playwright.async_api import async_playwright

    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--no-sandbox"])
        ctx = await browser.new_context(locale="uk-UA", timezone_id="Europe/Kyiv", user_agent=(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"))
        page = await ctx.new_page()
        try:
            await page.goto(URL, wait_until="domcontentloaded", timeout=45_000)
            await page.wait_for_timeout(2_000)
            initial_html = await page.content()
            if "_Incapsula_Resource" in initial_html or "Error 15" in initial_html or "Request unsuccessful" in initial_html:
                return None, "WAF/геоблок (Incapsula Error 15)", True
            try:
                await page.wait_for_selector('meta[name="csrf-token"]', state="attached", timeout=15_000)
            except Exception:  # noqa: BLE001
                return None, "сторінка без csrf-токена (WAF/геоблок)", True
            html = await page.content()
            res = await page.evaluate(JS_HOME, {"city": city, "street": street})
            if res.get("home"):
                fact = extract(html, "fact") or {}
                return res["home"], fact.get("update", ""), False
            raise RuntimeError(res.get("err") or "порожня відповідь")
        finally:
            await browser.close()


def skip_while_blocked(now: dt.datetime) -> bool:
    """Поки сайт нас не пускає, не стукаємо щочверть години: одна спроба на початку години."""
    try:
        blocked = bool(json.loads(OUT.read_text("utf-8")).get("blocked"))
    except (OSError, ValueError, AttributeError):
        return False
    return blocked and now.minute >= 15


def main() -> int:
    city, street, house = (os.environ.get(k, "").strip() for k in ("DTEK_CITY", "DTEK_STREET", "DTEK_HOUSE"))
    if not (city and street and house):
        print("Задай DTEK_CITY, DTEK_STREET, DTEK_HOUSE", file=sys.stderr)
        return 2
    if skip_while_blocked(dt.datetime.now(KYIV)):
        print("::notice::ДТЕК блокує запити з GitHub: перевіряємо раз на годину, цей запуск пропущено.")
        return 0
    try:
        home, updated, blocked = asyncio.run(fetch(city, street))
    except Exception as e:  # noqa: BLE001
        print(f"::warning::Не вдалося отримати дані ДТЕК: {e}", file=sys.stderr)
        return 0
    if blocked or home is None:
        print("::warning::Сайт ДТЕК тимчасово блокує запити з IP GitHub Actions (WAF/геоблок). Залишаємо попередні дані.")
        if OUT.exists():
            try:
                old = json.loads(OUT.read_text("utf-8"))
                if not old.get("blocked"):
                    old["blocked"] = True
                    old["blocked_at"] = dt.datetime.now(KYIV).isoformat(timespec="minutes")
                    OUT.write_text(json.dumps(old, ensure_ascii=False, indent=1) + "\n", "utf-8")
            except Exception:  # noqa: BLE001
                pass
        return 0

    houses = (home.get("data") or {})
    want = norm_house(house)
    key = next((k for k in houses if norm_house(k) == want), None)
    if key is None:
        print(f"Будинок не знайдено серед {len(houses)} будинків вулиці", file=sys.stderr)
        return 1
    h = houses[key] or {}
    groups = h.get("sub_type_reason") or []
    reason = (h.get("sub_type") or "").strip()
    start = (h.get("start_date") or "").strip()
    end = (h.get("end_date") or "").strip()
    data = {
        "active": bool(start or reason),
        "reason": reason,
        "start": start,
        "end": end,
        "queue": groups[0].replace("GPV", "") if groups else "",
        "dtek_updated": updated,
    }

    old = json.loads(OUT.read_text("utf-8")) if OUT.exists() else {}
    same = {k: v for k, v in old.items() if k != "fetched"} == data
    try:
        age = (dt.datetime.now(KYIV) - dt.datetime.fromisoformat(old["fetched"])).total_seconds() / 60
    except Exception:  # noqa: BLE001
        age = 1e9
    # Дані не змінились і перевірка свіжа (до години): не створюємо зайвий коміт
    if same and age < 55:
        print("Без змін:", "відключення" if data["active"] else "світло є")
        return 0
    data["fetched"] = dt.datetime.now(KYIV).isoformat(timespec="minutes")
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", "utf-8")
    print("Оновлено:", "відключення" if data["active"] else "світло є", "· черга", data["queue"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
