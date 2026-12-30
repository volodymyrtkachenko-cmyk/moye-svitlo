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


# Поріг надійності, як у застосунку (fcScore/FC_MIN в app.js): метод показуємо, лише якщо за останні 4 дні
# він у середньому вгадував щонайменше 70% годин «без світла» і «зі світлом» (50% = монетка)
def vote(d, q):
    a = [days.get(str(d - timedelta(days=n)), {}).get(q) for n in (7, 14, 21)]
    return "".join("1" if sum(x[i] == "1" for x in a) >= 2 else "0" for i in range(48)) if all(a) else None


gated = {"week": methods["той самий день минулого тижня"], "vote": vote}


def balanced(fn, d):
    c = {"0": [0, 0], "1": [0, 0]}
    for k in range(1, 5):
        prev = d - timedelta(days=k)
        for q, act in days.get(str(prev), {}).items():
            p = fn(prev, q)
            for a, b in zip(act, p or ""):
                c[a][1] += 1; c[a][0] += a == b
    return sum(h / n for h, n in c.values()) / 2 if min(c["0"][1], c["1"][1]) >= 50 else None


shown, hidden = [0, 0, 0], [0, 0, 0]
for key, queues in days.items():
    d = date.fromisoformat(key)
    scores = {m: s for m, fn in gated.items() if (s := balanced(fn, d)) is not None}
    if not scores:
        continue
    best = max(scores, key=scores.get)
    b = shown if scores[best] >= 0.7 else hidden
    b[2] += 1
    for q, act in queues.items():
        p = gated[best](d, q)
        if p:
            b[0] += sum(x == y for x, y in zip(act, p)); b[1] += 48
for name, b in (("прогноз показано", shown), ("прогноз приховано", hidden)):
    if b[1]:
        print(f"{name}: {b[2]} дн., збіг {b[0] / b[1]:.1%}")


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
