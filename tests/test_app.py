import json
import sys
import threading
import unittest
import urllib.request
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import server  # noqa: E402
from scripts import fetch_dtek  # noqa: E402


class TestFetchDtek(unittest.TestCase):
    def test_slots_to_48_conversion(self):
        slots = [
            {"start": 0, "end": 90, "type": "Definite"},
            {"start": 90, "end": 360, "type": "NotPlanned"},
            {"start": 1320, "end": 1440, "type": "Definite"},
        ]
        res = fetch_dtek.slots_to_48(slots, outage_val=1)
        self.assertEqual(len(res), 48)
        self.assertEqual(res[:3], [1, 1, 1])
        self.assertEqual(res[3:44], [0] * 41)
        self.assertEqual(res[44:], [1, 1, 1, 1])

    def test_legacy_normalize(self):
        fact = {
            "update": "15.12.2026 22:19",
            "data": {
                "1765749600": {
                    "GPV1.1": {"1": "no", "2": "first", "3": "second", "4": "maybe"},
                    "GPV10.1": {"1": "yes"},
                }
            },
        }
        out = fetch_dtek.normalize(fact)
        self.assertEqual(out["dtek_updated"], "15.12.2026 22:19")
        self.assertIn("301", out["operators"])
        self.assertEqual(out["operators"]["301"]["queues"], ["1.1", "10.1"])
        day_slots = next(iter(out["days"].values()))["1.1"]
        self.assertEqual(day_slots[:8], [1, 1, 1, 0, 0, 1, 2, 2])

    def test_yasno_operator_normalizer(self):
        planned_raw = {
            "10.1": {
                "today": {
                    "date": "2026-12-15T00:00:00+02:00",
                    "status": "ScheduleApplies",
                    "slots": [{"start": 60, "end": 180, "type": "Definite"}],
                },
                "tomorrow": {
                    "date": "2026-12-16T00:00:00+02:00",
                    "status": "WaitingForSchedule",
                    "slots": [],
                },
                "updatedOn": "2026-12-15T20:30:02+00:00",
            },
            "2.1": {
                "today": {
                    "date": "2026-12-15T00:00:00+02:00",
                    "status": "ScheduleApplies",
                    "slots": [{"start": 0, "end": 60, "type": "Definite"}],
                },
                "updatedOn": "2026-12-15T20:10:00+00:00",
            },
        }
        probable_raw = {
            "3": {
                "dsos": {
                    "301": {
                        "groups": {
                            "2.1": {"slots": {"0": [{"start": 120, "end": 180, "type": "Definite"}]}},
                            "10.1": {"slots": {"0": []}},
                        }
                    }
                }
            }
        }
        res = fetch_dtek.normalize_yasno_operator(301, planned_raw, probable_raw)
        self.assertEqual(res["queues"], ["2.1", "10.1"])
        self.assertEqual(res["updated"], "15.12.2026 22:30")
        self.assertIn("2026-12-15", res["days"])
        self.assertNotIn("2026-12-16", res["days"])
        self.assertEqual(res["statuses"]["2026-12-16"], "WaitingForSchedule")
        self.assertEqual(res["probable"]["2.1"]["0"][4:6], [2, 2])


class TestOblastCatalogAndServer(unittest.TestCase):
    def setUp(self):
        server.CACHE = server.TTLCache()
        server.reload_oblast_cities()

    def test_oblast_catalog_merging(self):
        self.assertGreaterEqual(len(server.OBLAST_CITIES), 900)
        pid = server.CITY_BY_ID.get(19)
        self.assertIsNotNone(pid)
        self.assertEqual(pid["value"], "м. Підгороднє")
        self.assertIn(19, pid["dso301Ids"])
        self.assertIn(18, pid["dso301Ids"])

        pav = server.CITY_BY_ID.get(15)
        self.assertIsNotNone(pav)
        self.assertIn(15, pav["dso301Ids"])
        self.assertIn(7, pav["dso303Ids"])

    def test_extract_street_queries(self):
        self.assertEqual(
            server.extract_street_queries("просп. Дмитра Яворницького"),
            ["Яворницького", "Дмитра"],
        )
        self.assertEqual(
            server.extract_street_queries("вул. Робоча"),
            ["Робоча"],
        )
        self.assertEqual(
            server.extract_street_queries("ж/м Тополя 3"),
            ["Тополя"],
        )

    def test_normalize_house_query_lookalikes(self):
        self.assertEqual(server.normalize_house_query("6/a"), "6/а")
        self.assertEqual(server.normalize_house_query("10B"), "10В")
        self.assertEqual(server.normalize_house_query("  24  а "), "24 а")

    def test_http_endpoints_integration(self):
        mock_schedule = {
            "source": "https://app.yasno.ua",
            "dtek_updated": "15.12.2026 22:30",
            "dtek_notice": {
                "text": "За наказом НЕК Укренерго сьогодні діють стабілізаційні відключення.",
                "fetchedAt": "2026-12-16T00:23:15+02:00",
                "sourceUpdatedAt": "15.12.2026 22:19",
            },
            "days": {"2026-12-15": {"1.1": [0] * 48}},
            "statuses": {"2026-12-15": "ScheduleApplies"},
            "probable": {},
            "operators": {"301": {"id": 301, "short": "ДТЕК ДнЕМ", "queues": ["1.1"], "days": {"2026-12-15": {"1.1": [0] * 48}}}},
        }

        def fake_yasno_get(path, params=None, timeout=10.0):
            if path.endswith("/streets"):
                cid = int(params.get("cityId", 0))
                dso = int(params.get("dsoId", 0))
                if cid == 19 and dso == 301:
                    return 200, [{"id": 5935, "value": "вул. Центральна"}]
                if cid == 18 and dso == 301:
                    return 200, [{"id": 7001, "value": "вул. Партизанська"}]
                if cid == 6 and dso == 301:
                    return 200, [
                        {"id": 1662, "value": "просп. Дмитра Яворницького"},
                        {"id": 2184, "value": "просп. Яворницького Дмитра"},
                        {"id": 9001, "value": "ріг вул. Короленка/пр. Дмитра Яворницького"},
                    ]
                return 200, []
            if path.endswith("/houses"):
                return 200, [{"id": 500, "value": "10/А"}, {"id": 501, "value": "2"}]
            if path.endswith("/group"):
                if params.get("houseId") == 999:
                    return 404, None
                return 200, {"group": 18, "subgroup": 1}
            return 404, None

        srv = server.create_server("127.0.0.1", 0, directory=str(ROOT))
        port = srv.server_address[1]
        thread = threading.Thread(target=srv.serve_forever, daemon=True)
        thread.start()

        try:
            with (
                patch("server.fetch_yasno_schedule", return_value=mock_schedule),
                patch("server.yasno_get_json", side_effect=fake_yasno_get),
            ):
                def get_json(path):
                    with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=5) as r:
                        return r.status, json.loads(r.read().decode("utf-8"))

                st, health = get_json("/api/health")
                self.assertEqual(st, 200)
                self.assertTrue(health["ok"])
                self.assertGreaterEqual(health["oblastCitiesCount"], 900)

                st, sched = get_json("/api/schedule")
                self.assertEqual(st, 200)
                self.assertEqual(sched["mode"], "live")
                self.assertIn("dtek_notice", sched)
                self.assertIn("Укренерго", sched["dtek_notice"]["text"])

                st, cities = get_json("/api/cities?q=" + urllib.request.quote("Підгород"))
                self.assertEqual(st, 200)
                self.assertEqual(cities["items"][0]["value"], "м. Підгороднє")
                self.assertIn(19, cities["items"][0]["dso301Ids"])
                self.assertIn(18, cities["items"][0]["dso301Ids"])

                # Перевірка крос-ID пошуку вулиць у Підгородньому (19 + 18) та точності cityId
                st, pid_streets = get_json("/api/streets?cityId=19&q=" + urllib.request.quote("Партизанська"))
                self.assertEqual(st, 200)
                self.assertEqual(len(pid_streets["items"]), 1)
                self.assertEqual(pid_streets["items"][0]["cityId"], 18)

                st, streets = get_json("/api/streets?cityId=6&q=" + urllib.request.quote("просп. Дмитра Яворницького"))
                self.assertEqual(st, 200)
                vals = [x["value"] for x in streets["items"]]
                self.assertIn("просп. Дмитра Яворницького", vals)
                self.assertIn("просп. Яворницького Дмитра", vals)
                self.assertTrue(vals.index("просп. Дмитра Яворницького") < vals.index("ріг вул. Короленка/пр. Дмитра Яворницького"))

                st, houses = get_json("/api/houses?cityId=19&dsoId=301&streetId=5935&q=10")
                self.assertEqual(st, 200)
                self.assertEqual([h["value"] for h in houses["items"]], ["2", "10/А"])

                st, grp = get_json("/api/group?cityId=19&dsoId=301&streetId=5935&houseId=500")
                self.assertEqual(st, 200)
                self.assertEqual(grp["queue"], "18.1")
                self.assertFalse(grp["notFound"])

                st, missing = get_json("/api/group?cityId=19&dsoId=301&streetId=5935&houseId=999")
                self.assertEqual(st, 200)
                self.assertIsNone(missing["queue"])
                self.assertTrue(missing["notFound"])
        finally:
            srv.shutdown()
            srv.server_close()


class TestEmergencyAndMirror(unittest.TestCase):
    def test_emergency_shutdowns_does_not_emit_fake_zeros(self):
        planned_raw = {
            "18.1": {
                "today": {
                    "date": "2026-12-30T00:00:00+02:00",
                    "status": "EmergencyShutdowns",
                    "slots": [{"start": 0, "end": 1440, "type": "NotPlanned"}],
                },
                "tomorrow": {
                    "date": "2026-12-31T00:00:00+02:00",
                    "status": "EmergencyShutdowns",
                    "slots": [{"start": 0, "end": 1440, "type": "NotPlanned"}],
                },
                "updatedOn": "2026-12-30T05:57:00+00:00",
            }
        }
        res = fetch_dtek.normalize_yasno_operator(301, planned_raw, None)
        self.assertEqual(res["statuses"]["2026-12-30"], "EmergencyShutdowns")
        self.assertEqual(res["statuses"]["2026-12-31"], "EmergencyShutdowns")
        self.assertNotIn("2026-12-30", res["days"])
        self.assertNotIn("2026-12-31", res["days"])

    def test_mirror_fact_merge_marks_reference_gpv(self):
        raw_mirror = {
            "lastUpdated": "2026-12-30T13:31:25.477Z",
            "attention": {"text": "Екстрені відключення. Плановий графік не діє."},
            "fact": {
                "data": {
                    "1798581600": {
                        "GPV18.1": {
                            **{str(h): "yes" for h in range(1, 25)},
                            "11": "second",
                            "12": "no", "13": "no", "14": "no", "15": "no", "16": "no",
                            "20": "no", "21": "no", "22": "no", "23": "no",
                        }
                    }
                }
            },
        }
        mirror = fetch_dtek.parse_mirror_dnipro(raw_mirror, "uapowerguardkit/outage-data-ua")
        self.assertIsNotNone(mirror)
        self.assertIn("2026-12-30", mirror["days"])
        self.assertEqual(mirror["days"]["2026-12-30"]["18.1"][21:32], [1] * 11)
        self.assertEqual(mirror["days"]["2026-12-30"]["18.1"][38:46], [1] * 8)
        self.assertIn("Екстрені відключення", mirror["notice"]["text"])

        op = {
            "id": 301,
            "queues": ["18.1"],
            "updated": "30.12.2026 07:57",
            "days": {},
            "dayMeta": {},
            "statuses": {"2026-12-30": "EmergencyShutdowns", "2026-12-31": "EmergencyShutdowns"},
            "probable": {},
        }
        merged = fetch_dtek.merge_mirror_and_preserve(op, mirror, today_key="2026-12-30")
        self.assertEqual(merged["dayMeta"]["2026-12-30"], "reference_gpv")
        self.assertNotIn("2026-12-31", merged["days"])

    def test_fetch_address_backs_off_while_blocked(self):
        import datetime as dt
        import tempfile
        from scripts import fetch_address

        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "address.json"
            with patch.object(fetch_address, "OUT", out):
                late, early = dt.datetime(2026, 12, 30, 21, 16), dt.datetime(2026, 12, 30, 21, 2)
                self.assertFalse(fetch_address.skip_while_blocked(late))
                out.write_text('{"active": false}', "utf-8")
                self.assertFalse(fetch_address.skip_while_blocked(late))
                out.write_text('{"active": false, "blocked": true}', "utf-8")
                self.assertTrue(fetch_address.skip_while_blocked(late))
                self.assertFalse(fetch_address.skip_while_blocked(early))

    def test_fetch_address_exits_zero_on_waf_block(self):
        from scripts import fetch_address

        async def fake_blocked(_c, _s):
            return None, "WAF/геоблок (Incapsula Error 15)", True

        with (
            patch.dict("os.environ", {"DTEK_CITY": "a", "DTEK_STREET": "b", "DTEK_HOUSE": "1"}),
            patch.object(fetch_address, "fetch", side_effect=fake_blocked),
            patch.object(fetch_address, "OUT", ROOT / "tests" / "_nonexistent_addr.json"),
        ):
            rc = fetch_address.main()
        self.assertEqual(rc, 0)


if __name__ == "__main__":
    unittest.main()
