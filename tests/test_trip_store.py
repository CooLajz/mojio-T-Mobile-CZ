"""Archiv jízd, pokračování importu a přesnost vážených průměrů."""

import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from zoneinfo import ZoneInfo

from custom_components.chytre_auto.api import MojioError
from custom_components.chytre_auto.trip_store import (
    HEAD,
    PAGE,
    ArchiveError,
    TripStore,
    period_bounds,
)

NOW = datetime(2026, 3, 30, 12, tzinfo=ZoneInfo("Europe/Prague"))


def row(n, km=10, average=5, start=None):
    stamp = start or NOW - timedelta(minutes=n)
    return {
        "Id": str(n),
        "StartTimestamp": stamp.isoformat(),
        "EndTimestamp": (stamp + timedelta(seconds=30)).isoformat(),
        "Distance": {"Value": km, "Unit": "Kilometers"},
        "FuelEfficiency": {"Value": average, "Unit": "LitersPer100Kilometers"},
        "Completed": True,
        "StartLocation": {"Address": {"FormattedAddress": "test"}},
        "Polyline": "coded",
    }


class TripStoreTest(TestCase):
    def setUp(self):
        path = Path(self.enterContext(TemporaryDirectory())) / "local.sqlite3"
        self.store = TripStore(path, "test")
        self.store.prepare()

    def test_journey_uses_only_visible_legs_and_weighted_known_fuel(self):
        store = self.store
        records = [row(1, 30, 8), row(2, 20, None), row(3, 10, 4)]
        store.save_page("a", records)
        store.save_page("b", [row(4)])
        with self.assertRaises(ValueError):
            store.edit_book("a", "join", None, ["3", "4"], "Jiný vůz")
        result, changed = store.edit_book("a", "join", None, ["1", "3", "2"], "Dovolená")
        journey = result["id"]
        self.assertFalse(changed)

        def query():
            return store.trips("a", 10, 0, False, False)["trips"]

        (item,) = query()
        self.assertEqual(item["parts"], ["3", "2", "1"])
        self.assertEqual(item["trip_distance"], 60)
        self.assertEqual(item["trip_fuel_used"], 2.8)
        self.assertEqual(item["trip_consumption"], 7)
        self.assertEqual((item["visible_parts"], item["fuel_parts"]), (3, 2))
        self.assertEqual((item["trip_duration"], item["elapsed_duration"]), (90, 150))
        consumption = store.consumption("a", NOW, "day", 1, 0, 0)["periods"][0]
        self.assertEqual((consumption["count"], consumption["average"]), (1, 7))
        self.assertEqual(consumption["distance"], 40)
        self.assertEqual(store.distance("a", NOW, "day", 1, 0)["periods"][0]["distance"], 60)

        tag, _ = store.edit_book("a", "save_tag", None, (), "Služební", "#aabbcc")
        store.edit_book("a", "set_tags", "2", tags=[tag["id"]])
        self.assertEqual(store.distance("a", NOW, "day", 1, 0, tag["id"])["periods"][0]["count"], 1)
        self.assertTrue(store.edit_book("a", "hide", "2")[1])
        store.save_page("a", records)
        (item,) = query()
        self.assertEqual(item["trip_distance"], 40)
        self.assertEqual(item["tag_ids"], [])
        self.assertEqual(store.distance("a", NOW, "day", 1, 0, tag["id"])["periods"][0]["count"], 0)
        self.assertEqual(
            store.trips("a", 10, 0, False, False, view="hidden")["trips"][0]["trip_id"], "2"
        )
        store.edit_book("a", "hide", journey)
        self.assertEqual(query(), [])
        self.assertEqual(store.excluded("a"), {"1", "2", "3", journey})
        store.edit_book("a", "restore", journey)
        self.assertEqual(store.excluded("a"), {"2"})
        store.edit_book("a", "restore", "2")
        store.edit_book("a", "edit_journey", journey, ["3", "1"], "Návrat")
        self.assertEqual(len(query()), 2)
        store.edit_book("a", "unjoin", journey)
        self.assertEqual({trip["trip_id"] for trip in query()}, {"1", "2", "3"})
        store.prepare()
        self.assertEqual(query()[1]["tag_ids"], [tag["id"]])

    def test_chapters_keep_measured_idle_and_real_stops_between_visible_legs(self):
        first, second, third = row(3), row(2), row(1)
        start = NOW - timedelta(minutes=3)
        first["EndLocation"] = {"Lat": 49.2, "Lng": 16.6}
        first["IdleEvents"] = [
            {
                "IdleState": {
                    "StartTime": (start + timedelta(seconds=2)).isoformat(),
                    "Duration": {"Unit": "Seconds", "Value": 8},
                },
                "Location": {"Lat": 49.1, "Lng": 16.5},
            }
        ]
        self.store.save_page("a", [third, second, first])
        self.store.save_page("a", [{**first, "IdleEvents": None}])
        result, _ = self.store.edit_book("a", "join", None, ["1", "3", "2"], "Cesta")
        key = result["id"]
        self.store.edit_book("a", "name_pause", key, name="Oběd", after="3")
        data = self.store.history("a", start, trip_id=key, include_chapters=True)
        self.assertEqual([p["trip_id"] for p in data["parts"]], ["3", "2", "1"])
        idle, pause, last_pause = data["chapters"]
        self.assertEqual((idle["kind"], idle["duration"], idle["latitude"]), ("idle", 8, 49.1))
        self.assertEqual((pause["kind"], pause["name"], pause["duration"]), ("pause", "Oběd", 30))
        self.assertEqual(last_pause["after"], "2")
        self.assertNotIn("chapters", self.store.trips("a", 3, 0, True, True)["trips"][0])
        self.store.edit_book("a", "hide", "2")
        self.assertEqual(
            self.store.history("a", start, trip_id=key, include_chapters=True)["chapters"], [idle]
        )

    def test_upgrade_v5_preserves_source_data(self):
        self.store.save_page("a", [row(1)])
        with sqlite3.connect(self.store.path) as db:
            for kind, name in db.execute(
                "SELECT type,name FROM sqlite_master WHERE name LIKE 'book_%' AND type IN ('view','table') ORDER BY type DESC"
            ).fetchall():
                db.execute(f"DROP {kind} {name}")
            db.execute("ALTER TABLE heat_state DROP COLUMN visibility")
            db.execute("PRAGMA user_version=5")
        self.store.prepare()
        self.assertEqual(self.store.trips("a", 10, 0, False, True)["trips"][0]["polyline"], "coded")
        self.store.edit_book("a", "hide", "1")
        self.assertEqual(self.store.trips("a", 10, 0, False, False)["trips"], [])

    def test_distance_weighting_and_missing(self):
        s = self.store
        records = [
            row(1, 20, 10),
            row(2, 80, 5),
            row(3, 1, 100),
            row(4, 5, None),
            row(5, 0.5, 50),
            {**row(6), "Completed": False},
            {**row(7), "Deleted": True},
        ]
        s.save_page("a", records)
        s.save_page("a", records)
        s.save_page("b", [row(1, 100, 20)])
        days = s.consumption("a", NOW, "day", 2, 0, 1)["periods"]
        self.assertIsNone(days[0]["average"])
        self.assertEqual(
            days[1],
            {
                "start": "2026-03-30",
                "count": 2,
                "missing": 1,
                "distance": 100,
                "litres": 6,
                "average": 6,
            },
        )
        self.assertEqual(s.consumption("a", NOW, "month", 1, 0, 1)["periods"][0]["average"], 6)
        self.assertEqual(s.consumption("b", NOW, "month", 1, 0, 1)["periods"][0]["average"], 20)
        s.save_page("a", [{**row(1), "Deleted": True}, row(2, 90, 4)])
        self.assertEqual(s.consumption("a", NOW, "day", 1, 0, 1)["periods"][0]["average"], 4)

    def test_distance_sums_all_known_completed_trips(self):
        store = self.store
        records = [
            row(1, 20, None),
            row(2, 0.6),
            row(3, None),
            {**row(4, 25), "Completed": False},
            {**row(5, 50), "Deleted": True},
            row(6, None, start=NOW - timedelta(days=2)),
            row(7, 10, start=NOW - timedelta(days=31)),
        ]
        store.save_page("a", records)
        store.save_page("a", records)
        store.save_page("b", [row(1, 100)])
        days = store.distance("a", NOW, "day", 3, 0)
        self.assertTrue(days["more"])
        self.assertEqual(
            days["periods"],
            [
                {"start": "2026-03-28", "count": 0, "missing": 1, "distance": None},
                {"start": "2026-03-29", "count": 0, "missing": 0, "distance": 0},
                {"start": "2026-03-30", "count": 2, "missing": 1, "distance": 20.6},
            ],
        )
        self.assertEqual(
            store.distance("a", NOW, "month", 1, 1)["periods"][0],
            {"start": "2026-02-01", "count": 1, "missing": 0, "distance": 10},
        )
        self.assertEqual(store.distance("b", NOW, "day", 1, 0)["periods"][0]["distance"], 100)

    def test_midnight_and_dst(self):
        times = [
            "2026-03-29T22:00:00Z",
            "2026-03-29T21:59:50Z",
            "2026-03-28T23:00:00Z",
            "2026-03-28T22:59:59Z",
            "2026-01-31T23:01:00Z",
        ]
        self.store.save_page(
            "a", [row(i, start=datetime.fromisoformat(t)) for i, t in enumerate(times)]
        )
        days = self.store.consumption("a", NOW, "day", 3, 0, 0)["periods"]
        self.assertEqual([x["count"] for x in days], [1, 2, 1])
        prev = self.store.consumption("a", NOW, "month", 3, 1, 0)["periods"]
        self.assertEqual([x["start"] for x in prev], ["2025-12-01", "2026-01-01", "2026-02-01"])
        self.assertEqual([x["count"] for x in prev], [0, 0, 1])

        bounds = period_bounds("2026-03-29", NOW.tzinfo)
        self.assertEqual(bounds[1] - bounds[0], 23 * 3600)
        filtered = self.store.trips("a", 10, 0, False, False, bounds)
        self.assertEqual(filtered["total"], days[1]["count"])
        self.assertEqual(
            [x["trip_start"] for x in filtered["trips"]],
            [datetime.fromisoformat(t).isoformat() for t in times[1:3]],
        )
        begin, end = period_bounds("2026-10-25", NOW.tzinfo)
        self.assertEqual(end - begin, 25 * 3600)
        self.assertEqual(
            period_bounds("2025-12", NOW.tzinfo)[1], period_bounds("2026-01-01", NOW.tzinfo)[0]
        )
        for bad in ("2026", "2026-13", "2026-02-29", "2026-3", "2026-03-01T10:00"):
            with self.assertRaises(ValueError):
                period_bounds(bad, NOW.tzinfo)

    def test_bulk_labels_preserve_unrelated_labels_and_reject_other_vehicle(self):
        self.store.save_page("a", [row(1), row(2)])
        self.store.save_page("b", [row(3)])
        label, _ = self.store.edit_book("a", "save_tag", name="Dovolená", color="#aabbcc")
        other, _ = self.store.edit_book("a", "save_tag", name="Práce", color="#ddbbcc")
        first, second = label["id"], other["id"]
        self.store.edit_book("a", "set_tags", "1", tags=[second])
        with self.assertRaises(ValueError):
            self.store.edit_book("a", "apply_tags", trips=["1", "3"], tags=[first])
        records = self.store.trips("a", 10, 0, False, False)["trips"]
        self.assertEqual(records[0]["tag_ids"], [second])
        self.assertNotIn("tag_ids", records[1])

        result, visibility = self.store.edit_book(
            "a",
            "apply_tags",
            trips=["1", "2"],
            tags=[first],
        )
        self.assertEqual(result["count"], 2)
        self.assertFalse(visibility)
        records = self.store.trips("a", 10, 0, False, False)["trips"]
        self.assertEqual(set(records[0]["tag_ids"]), {first, second})
        self.assertEqual(records[1]["tag_ids"], [first])
        self.store.edit_book("a", "apply_tags", trips=["1", "2"], remove_tags=[first])
        records = self.store.trips("a", 10, 0, False, False)["trips"]
        self.assertEqual(records[0]["tag_ids"], [second])
        self.assertNotIn("tag_ids", records[1])

    def test_renaming_and_deleting_a_label_across_vehicles(self):
        store = self.store
        store.save_page("a", [row(1)])
        store.save_page("b", [row(2)])
        label, _ = store.edit_book("a", "save_tag", name="Výlet", color="#aabbcc")
        other, _ = store.edit_book("a", "save_tag", name="Práce", color="#bbccee")
        tag = label["id"]
        store.edit_book("a", "apply_tags", trips=["1"], tags=[tag])
        store.edit_book("b", "apply_tags", trips=["2"], tags=[other["id"], tag])
        renamed, _ = store.edit_book("a", "save_tag", tag, name="Dovolená", color="#112233")
        self.assertIn({"id": tag, "name": "Dovolená", "color": "#112233"}, renamed["tags"])
        self.assertEqual(
            store.trips("a", 5, 0, False, False, tag=tag)["trips"][0]["tag_ids"], [tag]
        )
        self.assertEqual(len(store.trips("b", 5, 0, False, False, tag=tag)["trips"]), 1)

        deleted, visibility = store.edit_book("a", "delete_tag", tag)
        self.assertEqual([row["id"] for row in deleted["tags"]], [other["id"]])
        self.assertFalse(visibility)
        self.assertNotIn("tag_ids", store.trips("a", 5, 0, False, False)["trips"][0])
        self.assertEqual(store.trips("b", 5, 0, False, False)["trips"][0]["tag_ids"], [other["id"]])
        self.assertEqual(store.trips("b", 5, 0, False, False, tag=tag)["trips"], [])

    def test_batch_hide_removes_selected_parts_and_can_restore_individually(self):
        store = self.store
        store.save_page("a", [row(n) for n in range(1, 5)])
        store.save_page("b", [row(5)])
        group, _ = store.edit_book("a", "join", None, ["3", "4"], "Cesta")

        with self.assertRaises(ValueError):
            store.edit_book("a", "hide", trips=["2", "5"])
        self.assertEqual(store.excluded("a"), set())
        result, visibility = store.edit_book("a", "hide", trips=["2", "4"])
        self.assertTrue(visibility)
        self.assertEqual(result["count"], 2)
        self.assertEqual(store.excluded("a"), {"2", "4"})
        self.assertFalse(store.edit_book("a", "hide", trips=["2", "4"])[1])

        parts = store.trips("a", 10, 0, False, False, view="parts")["trips"]
        self.assertEqual({row["trip_id"] for row in parts}, {"1", "3"})
        hidden = store.trips("a", 10, 0, False, False, view="hidden")["trips"]
        self.assertEqual({row["trip_id"] for row in hidden}, {"2", "4"})
        (journey,) = [
            row
            for row in store.trips("a", 10, 0, False, False)["trips"]
            if row["trip_id"] == group["id"]
        ]
        self.assertEqual(journey["parts"], ["4", "3"])
        self.assertEqual(journey["visible_part_ids"], ["3"])

        store.edit_book("a", "restore", "4")
        self.assertEqual(store.excluded("a"), {"2"})
        self.assertEqual(store.excluded("b"), set())

    def test_filtered_edit_list_matches_visible_trips_and_group_labels(self):
        store = self.store
        store.save_page("a", [row(n) for n in range(1, 7)])
        label, _ = store.edit_book("a", "save_tag", name="Dovolená", color="#aabbcc")
        tag = label["id"]
        group, _ = store.edit_book("a", "join", None, ["2", "3"], "Cesta")
        store.edit_book("a", "join", None, ["4", "5"], "Další cesta")
        store.edit_book("a", "apply_tags", trips=["1", group["id"], "5"], tags=[tag])

        def filtered_parts(limit, focus=None):
            return store.trips("a", limit, 0, False, False, view="parts", tag=tag, focus_trip=focus)

        self.assertEqual(
            [trip["trip_id"] for trip in filtered_parts(10)["trips"]], ["1", "2", "3", "4", "5"]
        )
        store.edit_book("a", "hide", "5")
        page = filtered_parts(2, "3")
        self.assertEqual([trip["trip_id"] for trip in page["trips"]], ["3"])
        self.assertEqual(page["offset"], 2)
        store.edit_book("a", "hide", "1")
        self.assertEqual([trip["trip_id"] for trip in filtered_parts(10)["trips"]], ["2", "3"])

    def test_trip_date_jump_starts_at_a_matching_trip_in_local_archive(self):
        store = self.store
        records = [
            row(n, km=0.1 if n == 4 else 10, start=NOW - timedelta(days=n)) for n in range(1, 8)
        ]
        store.save_page("a", records)
        tag, _ = store.edit_book("a", "save_tag", name="Výlet", color="#aabbcc")
        store.edit_book("a", "apply_tags", trips=["2", "3", "4", "5", "7"], tags=[tag["id"]])
        store.edit_book("a", "hide", "3")

        def jump(day):
            _, before = period_bounds(day, NOW.tzinfo)
            return store.trips("a", 2, 0, False, False, min_km=1, tag=tag["id"], before=before)

        page = jump("2026-03-27")
        self.assertEqual(page["offset"], 1)
        self.assertEqual([trip["trip_id"] for trip in page["trips"]], ["5", "7"])
        self.assertEqual(jump("2026-03-25")["trips"][0]["trip_id"], "5")
        oldest = jump("2026-03-01")
        self.assertEqual(oldest["offset"], 2)
        self.assertEqual([trip["trip_id"] for trip in oldest["trips"]], ["7"])

    def test_parts_page_opens_at_selected_trip(self):
        self.store.save_page("a", [row(n) for n in range(1, 38)])
        self.store.save_page("b", [row(30)])
        page = self.store.trips("a", 20, 0, False, False, view="parts", focus_trip="30")
        self.assertEqual(page["offset"], 20)
        self.assertEqual(page["trips"][0]["trip_id"], "21")
        self.assertEqual(page["trips"][9]["trip_id"], "30")
        self.assertFalse(page["more"])
        missing = self.store.trips("b", 20, 0, False, False, view="parts", focus_trip="25")
        self.assertEqual(missing["offset"], 0)

    def test_filter_before_pagination_and_match_average(self):
        stamp = NOW.replace(month=2, day=15)
        trips = [row(i, start=stamp - timedelta(minutes=i)) for i in range(63)]
        trips.extend(
            [
                row(63, km=1, start=stamp - timedelta(hours=2)),
                row(64, average=None, start=stamp - timedelta(hours=3)),
            ]
        )
        self.store.save_page("a", [row(100 + i) for i in range(60)] + trips)
        self.store.save_page("b", [row(1, start=stamp)])
        bounds = period_bounds("2026-02", NOW.tzinfo)
        first = self.store.trips("a", 50, 0, False, True, bounds)
        last = self.store.trips("a", 50, 50, False, True, bounds)
        self.assertTrue(first["more"])
        self.assertFalse(last["more"])
        self.assertEqual(first["total"], 65)
        self.assertEqual(last["total"], 65)
        self.assertEqual(
            [t["trip_start"] for t in first["trips"] + last["trips"]],
            [
                datetime.fromisoformat(t["StartTimestamp"]).astimezone(UTC).isoformat()
                for t in trips
            ],
        )
        self.assertNotIn("start", first["trips"][0])
        self.assertEqual(first["trips"][0]["polyline"], "coded")
        summary = self.store.consumption("a", NOW, "month", 1, 1, 1)["periods"][0]
        included = self.store.trips("a", 50, 50, False, False, bounds, 1)
        self.assertEqual(included["total"], summary["count"])
        self.assertEqual(len(included["trips"]), 13)
        self.assertEqual(summary["missing"], 1)

    def test_minimum_distance_before_pagination_with_or_without_fuel(self):
        store = self.store
        records = [row(i, km=0.1) for i in range(60)]
        records += [row(60, km=0.15, average=None), row(61, km=0.3), row(62, km=None)]
        store.save_page("a", records)
        bounds = period_bounds("2026-03-30", NOW.tzinfo)
        first = store.trips("a", 1, 0, False, False, bounds, min_km=0.1)
        second = store.trips("a", 1, 1, False, False, bounds, min_km=0.1)
        self.assertEqual(first["total"], 2)
        self.assertEqual(first["trips"][0]["trip_distance"], 0.15)
        self.assertTrue(first["more"])
        self.assertEqual(second["trips"][0]["trip_distance"], 0.3)
        self.assertFalse(second["more"])
        filtered = store.trips("a", 10, 0, False, False, bounds, 0.2, 0.1)
        self.assertEqual([t["trip_distance"] for t in filtered["trips"]], [0.3])
        filtered = store.trips("a", 10, 0, False, False, bounds, 0.1, 0.3)
        self.assertEqual(filtered["total"], 0)

    def test_resume_and_catch_up_after_long_outage(self):
        s = self.store
        s.save_page("a", [row(i) for i in range(HEAD)])
        self.assertFalse(s.trips("a", 10, 0, False, False)["complete"])
        cursor = s.cursor("a")
        self.assertEqual(cursor[2], 1)
        s = TripStore(s.path, "test")
        s.prepare()
        self.assertEqual(s.cursor("a"), cursor)
        with self.assertRaises(MojioError):
            s.save_page("a", [row(i) for i in range(PAGE)], cursor)
        self.assertEqual(s.cursor("a"), cursor)
        s.save_page("a", [row(i) for i in range(HEAD, HEAD + PAGE)], cursor)
        s.save_page("a", [row(HEAD + PAGE)], s.cursor("a"))
        self.assertIsNotNone(s.cursor("a"))
        s.save_page("a", [], s.cursor("a"))
        self.assertIsNone(s.cursor("a"))
        s.save_page("a", [row(i) for i in range(-20, -20 + HEAD)])
        self.assertIsNotNone(s.cursor("a"))
        s.save_page("a", [row(i) for i in range(-20 + HEAD, 5)], s.cursor("a"))
        self.assertIsNone(s.cursor("a"))
        self.assertEqual(
            s.consumption("a", NOW, "day", 1, 0, 0)["periods"][0]["count"], HEAD + PAGE + 21
        )
        page = s.trips("a", 10, 50, False, False)
        self.assertTrue(page["complete"])
        self.assertTrue(page["more"])
        self.assertEqual(
            page["trips"][0]["trip_start"],
            (NOW - timedelta(minutes=30)).astimezone(UTC).isoformat(),
        )

    def test_route_privacy_and_sample_isolation(self):
        self.store.save_page("a", [row(0)])
        stamp = NOW.timestamp()
        self.store.save_samples(
            "a",
            [
                (stamp, 23, None, None, None, None, None, None),
                (stamp, None, 50, 14, 2, None, None, None),
                (stamp + 40, 30, None, None, None, None, None, None),
            ],
        )
        self.store.save_samples("b", [(stamp, 45, None, None, None, None, None, None)])
        self.assertEqual(self.store.history("a", NOW)["samples"], [[stamp * 1000, 23, 50, 14, 2]])
        self.assertEqual(self.store.history("b", NOW)["samples"], [])
        plain = self.store.trips("a", 1, 0, False, False)["trips"][0]
        self.assertFalse(plain.keys() & {"start", "end", "polyline"})
        line = self.store.trips("a", 1, 0, False, True)["trips"][0]
        self.assertEqual(line["polyline"], "coded")
        self.assertNotIn("start", line)
        self.assertEqual(
            self.store.trips("a", 1, 0, True, False)["trips"][0]["start"]["address"], "test"
        )

    def test_live_counters_before_departure(self):
        t = datetime.now(UTC) - timedelta(seconds=60)
        stamp = t.timestamp()
        self.store.save_samples(
            "a",
            [
                (stamp - 10, 15, 50, 14, 2, 50, None, None),
                (stamp - 5, None, None, None, None, None, 300, None),
                (stamp + 5, 35, 50, 14, 4, 50.2, 302, None),
            ],
        )
        rows = self.store.history("a", t, True)["samples"]
        self.assertEqual(len(rows), 3)
        self.assertIsNone(rows[0][1])
        self.assertEqual(rows[0][5], 50)
        self.assertEqual(rows[1][6], 300)
        self.assertEqual(rows[2][1], 35)

    def test_migrate_version_one_and_keep_sample_shape(self):
        path = self.store.path
        car = "a"
        stamp = NOW.timestamp()
        self.store.save_page(car, [row(0)])
        self.store.save_samples(car, [(stamp, 23, 50, 14, 2, None, None, None)])
        with sqlite3.connect(path) as db:
            for kind, name in db.execute(
                "SELECT type,name FROM sqlite_master WHERE name LIKE 'book_%' AND type IN ('view','table') ORDER BY type DESC"
            ).fetchall():
                db.execute(f"DROP {kind} {name}")
            db.execute("ALTER TABLE heat_state DROP COLUMN visibility")
            db.execute("ALTER TABLE samples DROP COLUMN heading")
            for name in ("insert", "update", "delete"):
                db.execute(f"DROP TRIGGER heat_trip_{name}")
            for name in ("dirty", "trips", "cells", "state", "edges"):
                db.execute(f"DROP TABLE heat_{name}")
            db.execute("PRAGMA user_version=1")
        with self.assertRaises(ArchiveError):
            TripStore(path, "other").prepare()
        self.store.prepare()
        self.store.prepare()
        self.store.save_samples(car, [(stamp, None, None, None, None, None, None, 0)])
        self.store.save_samples(car, [(stamp + 0.1, None, None, None, None, None, None, 52)])
        result = self.store.history(car, NOW)
        self.assertEqual(result["samples"], [[stamp * 1000, 23, 50, 14, 2]])
        self.assertEqual(result["headings"], [[stamp * 1000, 0], [stamp * 1000 + 100, 52]])
        self.assertEqual(self.store.history("b", NOW)["samples"], [])

    def test_unknown_format_and_other_account(self):
        path = self.store.path
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        with self.assertRaises(ArchiveError):
            TripStore(path, "other").prepare()
        with self.store.connect() as db:
            db.execute("PRAGMA user_version=9")
        before = path.read_bytes()
        with self.assertRaises(ArchiveError):
            self.store.prepare()
        with self.assertRaises(ArchiveError):
            self.store.remove()
        self.assertEqual(path.read_bytes(), before)

    def test_activity_page_overlap(self):
        def event(i):
            return {
                "Id": str(i),
                "Target": {"Id": "a" if i % 2 else "b"},
                "Name": str(i),
                "Type": "Activity",
                "Published": (NOW - timedelta(seconds=i)).isoformat(),
            }

        self.store.save_page("", [event(i) for i in range(HEAD)])
        cursor = self.store.cursor("")
        self.assertEqual(cursor[2], HEAD - 1)
        self.store.save_page("", [event(i) for i in range(HEAD - 1, 31)], cursor)
        self.assertFalse(self.store.activities("a", 10, 0)["complete"])
        self.store.save_page("", [event(30)], self.store.cursor(""))
        self.assertTrue(self.store.activities("a", 10, 0)["complete"])
        self.assertEqual(len(self.store.activities("a", 50, 0)["activities"]), 15)
        self.assertEqual(self.store.activities("b", 1, 2)["activities"][0]["activity"], "4")

    def test_incomplete_update_cannot_erase_details(self):
        s = self.store
        full = row(1)
        s.save_page("a", [full])
        small = {
            k: v
            for k, v in full.items()
            if k not in ("Distance", "FuelEfficiency", "StartLocation", "Polyline")
        }
        s.save_page("a", [small])
        rec = s.trips("a", 1, 0, True, True)["trips"][0]
        self.assertEqual(rec["trip_distance"], 10)
        self.assertEqual(rec["trip_fuel_used"], 0.5)
        self.assertEqual(rec["start"]["address"], "test")
        self.assertEqual(rec["polyline"], "coded")
        with self.assertRaises(MojioError):
            s.save_page("a", [{**small, "EndTimestamp": None}])
        s.save_page(
            "a", [{**small, "Distance": {"Value": 20, "Unit": "Kilometers"}, "Polyline": None}]
        )
        rec = s.trips("a", 1, 0, True, True)["trips"][0]
        self.assertEqual(rec["trip_fuel_used"], 1)
        self.assertIsNone(rec["polyline"])

    def test_short_pages_keep_cursor_and_old_boundary(self):
        s = self.store
        s.save_page("a", [row(i) for i in range(22, 25)])
        s.save_page("a", [], s.cursor("a"))
        s.save_page("a", [row(0), row(1)])
        c = s.cursor("a")
        self.assertTrue(c)
        s.save_page("a", [row(i) for i in range(12)])
        self.assertEqual(c, s.cursor("a"))
        s.save_page("a", [row(i) for i in range(2, 25)], c)
        self.assertTrue(s.status("a")["complete"])
        self.assertEqual(len(s.trips("a", 50, 0, False, False)["trips"]), 25)
        s.save_page("b", [row(i) for i in range(12)])
        s.save_page("b", [row(i) for i in range(12, 62)], s.cursor("b"))
        self.assertFalse(s.status("b")["complete"])

    def test_shifted_event_page_rewinds(self):
        s = self.store
        events = [
            {
                "Id": str(i),
                "Target": {"Id": "car"},
                "Published": (NOW - timedelta(seconds=i)).isoformat(),
                "Name": str(i),
            }
            for i in range(32)
        ]
        s.save_page("", events[:HEAD])
        s.save_page("", events[HEAD + 1 :], s.cursor(""))
        self.assertEqual(s.cursor("")[2], 0)
        s.save_page("", events[2:], s.cursor(""))
        s.save_page("", events[-1:], s.cursor(""))
        self.assertIn("12", [a["activity"] for a in s.activities("car", 50, 0)["activities"]])
        self.assertTrue(s.status("")["complete"])

    def test_trip_id_and_gps_change_detection(self):
        s = self.store
        s.save_page(
            "a",
            [
                row(0),
                {**row(1, start=NOW), "EndTimestamp": (NOW + timedelta(seconds=80)).isoformat()},
            ],
        )
        points = [(NOW.timestamp() + dt, 42, 50, 16, 5, None, None, None) for dt in (0, 60)]
        s.save_samples("a", points)
        with self.assertRaises(ArchiveError):
            s.history("a", NOW)
        self.assertEqual(len(s.history("a", NOW, trip_id="0")["samples"]), 1)
        self.assertEqual(len(s.history("a", NOW, trip_id="1")["samples"]), 2)
        with s.connect() as db:
            db.execute("DELETE FROM heat_dirty")
        self.assertEqual(s.save_samples("a", points), 0)
        with s.connect() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM heat_dirty").fetchone()[0], 0)

    def test_single_activity_without_total_is_verified(self):
        first = {"Id": "1", "Target": {"Id": "a"}, "Published": NOW.isoformat()}
        self.store.save_page("", [first])
        cursor = self.store.cursor("")
        self.assertEqual(cursor[2], 0)
        with self.assertRaises(MojioError):
            self.store.save_page("", [], cursor)
        self.assertFalse(self.store.status("")["complete"])
        self.store.save_page("", [first], cursor)
        self.assertTrue(self.store.status("")["complete"])

    def test_ambiguous_deletion_cannot_erase_a_trip(self):
        self.store.save_page("a", [row(0)])
        with self.assertRaises(MojioError):
            self.store.save_page("a", [{**row(0), "Deleted": "false"}])
        self.assertEqual(len(self.store.trips("a", 1, 0, False, False)["trips"]), 1)
