"""Přepočet místní heatmapy, intervaly a zachování publikovaného snímku."""

import sqlite3
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from zoneinfo import ZoneInfo

from custom_components.chytre_auto.heatmap import (
    HeatmapStore,
    decode_polyline,
    endpoint_center,
)
from custom_components.chytre_auto.trip_store import TripStore

NOW = datetime(2026, 12, 31, 12, tzinfo=ZoneInfo("Europe/Prague"))
ORIGIN = (50.0, 14.0)
DESTINATION = (50.003, 14.0)


def encode(points):
    previous = [0, 0]
    result = []
    for point in points:
        for i, coord in enumerate(point):
            value = round(coord * 100_000)
            delta = value - previous[i]
            previous[i] = value
            component = ~(delta << 1) if delta < 0 else delta << 1
            while component >= 32:
                result.append(chr((component & 31) + 32 + 63))
                component >>= 5
            result.append(chr(component + 63))
    return "".join(result)


def record(trip_id, when, route=(), origin=ORIGIN, destination=DESTINATION):
    def location(point):
        return {"Lat": point[0], "Lng": point[1]} if point else {}

    return {
        "Id": trip_id,
        "Completed": True,
        "StartTimestamp": when.isoformat(),
        "EndTimestamp": (when + timedelta(minutes=3)).isoformat(),
        "StartLocation": location(origin),
        "EndLocation": location(destination),
        "Polyline": encode(route) if route else None,
    }


class HeatmapTest(TestCase):
    def setUp(self):
        path = Path(self.enterContext(TemporaryDirectory())) / "archive.sqlite3"
        self.store = TripStore(path, "test")
        self.store.prepare()
        self.heat = HeatmapStore(self.store)

    def update(self, car="car", now=NOW):
        earliest, cutoff, rebuild, ids = self.heat.plan(car, now)
        batch = self.heat.calculate(car, ids, cutoff, now.tzinfo)
        batches = [batch] if batch else []
        edges = self.heat.prepare_routes(car, earliest, rebuild, batches)
        self.heat.publish(car, earliest, now.tzinfo, rebuild, batches, edges)
        return ids

    def summary(self, days=30, car="car", now=NOW):
        return self.heat.read(car, now, days, None, None, 12, "routes")

    def cells(self, layer, days=30):
        data = self.summary(days)
        if layer not in data["bounds"]:
            return []
        left, top, right, bottom = data["bounds"][layer]
        bounds = [left - 0.00005, top - 0.00005, right + 0.00005, bottom + 0.00005]
        return self.heat.read("car", NOW, days, data["key"], bounds, 18, layer)["points"]

    def lines(self, days=30, zoom=18):
        data = self.summary(days)
        if "routes" not in data["bounds"]:
            return []
        left, top, right, bottom = data["bounds"]["routes"]
        bounds = [left - 0.00005, top - 0.00005, right + 0.00005, bottom + 0.00005]
        return self.heat.read("car", NOW, days, data["key"], bounds, zoom, "routes")["lines"]

    def test_one_hit_per_trip_layer_and_day(self):
        self.assertEqual(decode_polyline(encode([ORIGIN, DESTINATION])), [ORIGIN, DESTINATION])
        self.assertEqual(decode_polyline(encode([ORIGIN])[:-1]), [])
        day_365 = NOW - timedelta(days=364)
        day_366 = NOW - timedelta(days=365)
        records = [
            record("loop", NOW, [ORIGIN, DESTINATION, ORIGIN], destination=ORIGIN),
            record("same", day_365, [ORIGIN, DESTINATION]),
            record("too-old", day_366, [ORIGIN, DESTINATION]),
        ]
        self.store.save_page("car", records)
        self.store.save_page("other", [record("loop", NOW, [ORIGIN, DESTINATION])])
        self.assertIsNone(self.summary()["updated"])
        self.update()
        self.assertEqual(self.summary(1)["maxima"], {"routes": 1, "starts": 1, "ends": 1})
        self.assertEqual(self.summary(365)["maxima"], {"routes": 2, "starts": 2, "ends": 1})
        self.assertEqual(self.summary(365, "other")["maxima"], {})
        self.assertTrue(self.lines(365))
        self.assertEqual({hits for hits, _ in self.lines(365)}, {2})
        self.assertEqual(len(self.cells("ends", 365)), 2)
        self.assertEqual(self.update(), [])
        reopened = HeatmapStore(TripStore(self.store.path, "test"))
        self.assertEqual(
            reopened.read("car", NOW, 365, None, None, 12, "routes")["maxima"]["routes"], 2
        )

    def test_changed_deleted_and_late_positions_replace_only_affected_trips(self):
        recent = record("new", NOW, [ORIGIN, DESTINATION])
        older = record("old", NOW - timedelta(days=1), [ORIGIN, DESTINATION])
        self.store.save_page("car", [recent, older])
        self.update()
        self.assertEqual(self.summary()["maxima"]["routes"], 2)
        changed = record("new", NOW)
        self.store.save_page("car", [changed, {**older, "Deleted": True}])
        self.assertTrue(self.summary()["pending"])
        self.assertEqual(self.summary()["maxima"]["routes"], 2)
        self.assertEqual(set(self.update()), {"new", "old"})
        self.assertEqual(self.summary()["maxima"], {"starts": 1, "ends": 1})
        stamp = NOW.timestamp()
        self.store.save_samples(
            "car",
            [
                (stamp + offset, None, lat, lon, 2, None, None, None)
                for offset, (lat, lon) in ((0, ORIGIN), (120, DESTINATION))
            ],
        )
        self.assertEqual(self.update(), ["new"])
        self.assertEqual(self.lines(), [])
        self.store.save_samples("car", [(stamp + 20, None, 50.001, 14, 2, None, None, None)])
        self.assertEqual(self.update(), ["new"])
        self.assertTrue(self.lines())
        self.assertEqual(self.summary()["maxima"]["routes"], 1)

    def test_publication_preserves_queue_changes_during_worker(self):
        trip = record("trip", NOW, [ORIGIN, DESTINATION])
        self.store.save_page("car", [trip])
        earliest, cutoff, rebuild, ids = self.heat.plan("car", NOW)
        batch = self.heat.calculate("car", ids, cutoff, NOW.tzinfo)
        self.store.save_page("car", [{**trip, "Deleted": True}])
        routes = self.heat.prepare_routes("car", earliest, rebuild, [batch])
        self.heat.publish("car", earliest, NOW.tzinfo, rebuild, [batch], routes)
        snapshot = self.summary()
        self.assertTrue(snapshot["pending"])
        self.assertEqual(snapshot["maxima"]["routes"], 1)
        self.assertEqual(self.update(), ["trip"])
        self.assertEqual(self.summary()["maxima"], {})
        self.assertFalse(self.summary()["pending"])
        self.assertTrue(
            self.heat.read("car", NOW, 30, self.summary()["key"], None, 12, "routes")["unchanged"]
        )

    def test_ends_in_the_same_area_use_one_point_with_the_sum(self):
        near = (50.0036, 14.0003)
        far = (50.0055, 14.0)
        self.store.save_page(
            "car",
            [
                record("first", NOW, destination=DESTINATION),
                record("near", NOW - timedelta(days=1), destination=near),
                record("far", NOW - timedelta(days=2), destination=far),
            ],
        )
        self.update()
        self.assertEqual(self.summary()["maxima"], {"starts": 3, "ends": 2})
        self.assertEqual(sorted(row[2] for row in self.cells("ends")), [1, 2])
        self.assertEqual(self.summary(1)["maxima"]["ends"], 1)

    def test_reset_erases_only_one_derived_map_and_can_build_it_again(self):
        data = [record("trip", NOW, [ORIGIN, DESTINATION])]
        for car in ("car", "other"):
            self.store.save_page(car, data)
            self.update(car)
        old_key = self.summary()["key"]
        self.heat.reset("car")
        self.assertIsNone(self.summary()["updated"])
        self.assertNotEqual(self.summary()["key"], old_key)
        self.assertEqual(self.summary(car="other")["maxima"]["routes"], 1)
        self.assertEqual(len(self.store.trips("car", 10, 0, False, True)["trips"]), 1)
        self.assertEqual(self.update(), ["trip"])
        self.assertEqual(self.summary()["maxima"]["routes"], 1)

    def test_legacy_heatmap_stays_visible_until_lines_are_rebuilt(self):
        self.store.save_page("car", [record("trip", NOW, [ORIGIN, DESTINATION])])
        self.update()
        with closing(sqlite3.connect(self.store.path)) as db, db:
            x, y = endpoint_center(5_000_000, 1_400_000)
            db.execute("INSERT INTO heat_cells VALUES (?,?,0,?,?,1)", ("car", "2026-12-31", y, x))
            db.execute("DROP TABLE heat_edges")
            db.execute("UPDATE heat_state SET grid=2")
            db.execute("PRAGMA user_version=4")
        self.store.prepare()
        legacy = self.summary()
        self.assertFalse(legacy["route_lines"])
        self.assertTrue(legacy["pending"])
        self.assertEqual(legacy["maxima"]["routes"], 1)
        self.assertEqual(self.update(), ["trip"])
        self.assertTrue(self.summary()["route_lines"])
        self.assertTrue(self.lines())
        self.assertFalse(self.summary()["pending"])
        self.assertEqual(self.summary()["maxima"]["routes"], 1)

    def test_wide_view_simplifies_line_and_retains_its_endpoints(self):
        self.store.save_page("car", [record("trip", NOW, [ORIGIN, (50.19, 14.0)])])
        self.update()
        near = self.lines(zoom=18)
        far = self.lines(zoom=9)
        self.assertEqual(len(far), 1)
        self.assertEqual(far[0][0], 1)
        self.assertEqual(far[0][1][:2], near[0][1][:2])
        self.assertEqual(far[0][1][-2:], near[0][1][-2:])
        self.assertEqual(len(far[0][1]), 4)

    def test_parallel_passes_snap_to_dominant_route_and_add_counts(self):
        main = [(50, 14), (50, 14.015)]
        offset = [(50.00011, 14), (50.00011, 14.015)]
        separate = [(50.0004, 14), (50.0004, 14.015)]
        self.store.save_page(
            "car",
            [
                record("main1", NOW, main),
                record("main2", NOW - timedelta(minutes=5), main),
                record("close", NOW - timedelta(minutes=10), offset),
                record("far", NOW - timedelta(minutes=15), separate),
            ],
        )
        self.update()
        self.assertEqual(self.summary()["maxima"]["routes"], 3)
        paths = self.lines()
        shared = [path for count, path in paths if count == 3]
        y = endpoint_center(5_000_000, 1_400_000)[1]
        self.assertTrue(shared)
        self.assertTrue(all(abs(v - y) < 0.0000002 for path in shared for v in path[1::2]))
        self.assertLess(min(path[0] for path in shared), 0.53890)
        self.assertGreater(max(path[-2] for path in shared), 0.53892)
        self.assertTrue(
            any(
                count == 1 and all(abs(v - y) > 0.000001 for v in path[1::2])
                for count, path in paths
            )
        )

    def test_perpendicular_crossing_preserves_both_directions(self):
        vertical = [(49.999, 14.003), (50.001, 14.003)]
        horizontal = [(50, 14), (50, 14.005)]
        self.store.save_page(
            "car", [record("a", NOW, vertical), record("b", NOW - timedelta(minutes=5), horizontal)]
        )
        self.update()
        self.assertEqual(self.summary()["maxima"]["routes"], 1)
        self.assertEqual(len(self.lines(zoom=10)), 2)

    def test_previous_schema_keeps_routes_and_can_index_them(self):
        self.store.save_page("car", [record("trip", NOW, [ORIGIN, DESTINATION])])
        with closing(sqlite3.connect(self.store.path)) as db, db:
            for name in ("insert", "update", "delete"):
                db.execute(f"DROP TRIGGER heat_trip_{name}")
            for name in ("dirty", "trips", "cells", "state", "edges"):
                db.execute(f"DROP TABLE heat_{name}")
            db.execute("PRAGMA user_version=2")
        self.store.prepare()
        self.assertEqual(len(self.store.trips("car", 10, 0, False, True)["trips"]), 1)
        self.update()
        self.assertEqual(self.summary()["maxima"]["routes"], 1)
