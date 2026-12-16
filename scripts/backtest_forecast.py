"""Перевіряє точність прогнозу «як було цього дня тижня минулого тижня» на data/history.json.

Запуск: python3 scripts/backtest_forecast.py
Для кожної пари (день, черга) порівнює прогноз зі справжнім графіком по 48 півгодинних слотах.
"""
import json
from datetime import date, timedelta
from pathlib import Path

days = json.loads((Path(__file__).resolve().parent.parent / "data" / "history.json").read_text("utf-8"))["days"]
parse = lambda s: [int(c) for c in s]
methods = {
    "той самий день минулого тижня": lambda d, q: days.get(str(d - timedelta(days=7)), {}).get(q),
    "учора": lambda d, q: days.get(str(d - timedelta(days=1)), {}).get(q),
}
for name, fn in methods.items():
    hit = n = 0
    for key, queues in days.items():
        d = date.fromisoformat(key)
        for q, act in queues.items():
            p = fn(d, q)
            if p:
                hit += sum(a == b for a, b in zip(parse(p), parse(act))); n += 48
    print(f"{name}: {hit / n:.1%} слотів збіглось ({n // 48} пар день×черга)" if n else f"{name}: немає даних")


# Надійність: коли два минулі тижні збіглись, прогноз точніший, коли розійшлись, це майже підкидання монети
agree = split = [0, 0]
agree, split = [0, 0], [0, 0]
for key, queues in days.items():
    d = date.fromisoformat(key)
    for q, act in queues.items():
        w7, w14 = days.get(str(d - timedelta(days=7)), {}).get(q), days.get(str(d - timedelta(days=14)), {}).get(q)
        if not (w7 and w14):
            continue
        for a, x, y in zip(act, w7, w14):
            b = agree if x == y else split
            b[1] += 1
            b[0] += (x == a)
for name, b in (("тижні збіглись", agree), ("тижні розійшлись", split)):
    if b[1]:
        print(f"{name}: прогноз вгадує {b[0] / b[1]:.1%} ({b[1]} слотів)")
