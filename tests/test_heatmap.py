"""Přepočet místní heatmapy, intervaly a zachování publikovaného snímku."""

import json
import sqlite3
from collections import Counter
from contextlib import closing
from datetime import datetime, timedelta
from itertools import pairwise
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from zlib import compress
from zoneinfo import ZoneInfo

from custom_components.chytre_auto.heat_align import RouteNetwork, edge_key
from custom_components.chytre_auto.heat_routes import (
    WORLD_UNITS,
    _connections,
    _pack,
    _project_trips,
    _unpack,
    compile_edges,
    sample_routes,
)
from custom_components.chytre_auto.heatmap import (
    HeatmapStore,
    decode_polyline,
    endpoint_center,
    segments_from_gps,
    segments_from_polyline,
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
        revision = self.heat.visibility(car)
        rebuild, ids = self.heat.plan(car, now.tzinfo)
        batch = self.heat.calculate(car, ids, now.tzinfo)
        batches = [batch] if batch else []
        edges = self.heat.prepare_routes(car, rebuild, batches)
        self.heat.publish(car, now.tzinfo, rebuild, batches, edges, revision)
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

    def test_hidden_trip_changes_heatmap_only_on_next_explicit_update(self):
        self.store.save_page("car", [record("trip", NOW, [ORIGIN, DESTINATION])])
        self.update()
        old = self.summary()
        self.assertTrue(old["bounds"])
        self.store.edit_book("car", "hide", "trip")
        self.assertFalse(self.heat.publish("car", NOW.tzinfo, False, [], None, 0))
        result = self.heat.read("car", NOW, 30, old["key"], None, 12, "routes")
        self.assertTrue(result["unchanged"])
        self.assertTrue(result["pending"])
        self.assertEqual(result["updated"], old["updated"])
        self.assertEqual(self.summary()["bounds"], old["bounds"])
        self.assertTrue(self.lines())

        self.update()
        self.assertEqual(self.summary()["maxima"], {})
        self.assertFalse(self.summary()["pending"])
        self.store.edit_book("car", "restore", "trip")
        self.assertEqual(self.summary()["maxima"], {})
        self.assertTrue(self.summary()["pending"])
        self.update()
        self.assertEqual(self.summary()["maxima"]["routes"], 1)
        self.assertFalse(self.summary()["pending"])

    def test_one_hit_per_trip_layer_and_day(self):
        self.assertEqual(decode_polyline(encode([ORIGIN, DESTINATION])), [ORIGIN, DESTINATION])
        self.assertEqual(decode_polyline(encode([ORIGIN])[:-1]), [])
        day_365 = NOW - timedelta(days=364)
        day_366 = NOW - timedelta(days=365)
        records = [
            record("loop", NOW, [ORIGIN, DESTINATION, ORIGIN], destination=ORIGIN),
            record("same", day_365, [ORIGIN, DESTINATION]),
            record("older", day_366, [ORIGIN, DESTINATION]),
        ]
        self.store.save_page("car", records)
        self.store.save_page("other", [record("loop", NOW, [ORIGIN, DESTINATION])])
        self.assertIsNone(self.summary()["updated"])
        self.update()
        self.assertEqual(self.summary(1)["maxima"], {"routes": 1, "starts": 1, "ends": 1})
        self.assertEqual(self.summary(365)["maxima"], {"routes": 2, "starts": 2, "ends": 1})
        self.assertEqual(self.summary(366)["maxima"], {"routes": 3, "starts": 3, "ends": 2})
        full = self.summary(None)
        self.assertEqual(full["first"], day_366.date().isoformat())
        self.assertEqual(full["maxima"], self.summary(366)["maxima"])
        self.assertEqual({hits for hits, _ in self.lines(None)}, {3})
        self.assertEqual(self.summary(10**14)["first"], "0001-01-01")
        self.assertEqual(self.summary(10**14)["maxima"], full["maxima"])
        self.assertEqual(self.summary(365, "other")["maxima"], {})
        self.assertTrue(self.lines(365))
        self.assertEqual({hits for hits, _ in self.lines(365)}, {2})
        self.assertEqual(len(self.cells("ends", 365)), 2)
        self.assertEqual(self.update(), [])
        reopened = HeatmapStore(TripStore(self.store.path, "test"))
        self.assertEqual(
            reopened.read("car", NOW, 365, None, None, 12, "routes")["maxima"]["routes"], 2
        )

    def test_legacy_yearly_index_rebuilt_for_entire_archive(self):
        older = NOW - timedelta(days=800)
        self.store.save_page("car", [record("recent", NOW, [ORIGIN, DESTINATION])])
        self.update()
        self.store.save_page("car", [record("older", older, [ORIGIN, DESTINATION])])
        with closing(sqlite3.connect(self.store.path)) as db, db:
            db.execute("UPDATE heat_state SET grid=6 WHERE car='car'")
            db.execute("DELETE FROM heat_dirty WHERE car='car' AND id='older'")
        self.assertTrue(self.summary(None)["pending"])
        self.assertEqual(self.summary(None)["maxima"]["routes"], 1)
        self.assertEqual(set(self.update()), {"older", "recent"})
        self.assertFalse(self.summary(None)["pending"])
        self.assertEqual(self.summary(None)["first"], older.date().isoformat())
        self.assertEqual(self.summary(None)["maxima"]["routes"], 2)

        later = NOW + timedelta(days=500)
        self.assertEqual(self.update(now=later), [])
        self.assertEqual(self.summary(365, now=later)["maxima"], {})
        self.assertEqual(self.summary(None, now=later)["maxima"]["routes"], 2)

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
        rebuild, ids = self.heat.plan("car", NOW.tzinfo)
        batch = self.heat.calculate("car", ids, NOW.tzinfo)
        self.store.save_page("car", [{**trip, "Deleted": True}])
        routes = self.heat.prepare_routes("car", rebuild, [batch])
        self.heat.publish("car", NOW.tzinfo, rebuild, [batch], routes)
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
            for kind, name in db.execute(
                "SELECT type,name FROM sqlite_master WHERE name LIKE 'book_%' AND type IN ('view','table') ORDER BY type DESC"
            ).fetchall():
                db.execute(f"DROP {kind} {name}")
            db.execute("ALTER TABLE heat_state DROP COLUMN visibility")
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

    def test_short_triangle_counts_on_stronger_line_without_erasing_a_real_turn(self):
        scale = WORLD_UNITS / 40_030_228.9
        a, b, c = ((round(m * scale), 50_000_000) for m in (0, 30, 60))
        near = b[0], b[1] + round(12 * scale)
        far = b[0], b[1] + round(38 * scale)
        ab, bc, ac = edge_key(a, b), edge_key(b, c), edge_key(a, c)
        votes = Counter(
            {
                ab: 5,
                bc: 5,
                ac: 1,
                edge_key(a, near): 1,
                edge_key(near, c): 1,
                edge_key(a, far): 1,
                edge_key(far, c): 1,
            }
        )
        _, replacements = _connections(votes)
        self.assertEqual(set(replacements[ac]), {ab, bc})
        self.assertNotIn(edge_key(a, far), replacements)
        self.assertNotIn(edge_key(far, c), replacements)

    def test_parallel_triangle_with_equal_support_counts_each_car_pass_once(self):
        scale = WORLD_UNITS / 40_030_228.9
        a, b, c = ((round(m * scale), 50_000_000) for m in (0, 25, 50))
        side = b[0], b[1] + round(13 * scale)
        a_side, side_c, direct = edge_key(a, side), edge_key(side, c), edge_key(a, c)
        trip_paths = [
            ("2026-12-27", _pack({direct})),
            ("2026-12-27", _pack({a_side, side_c})),
        ]
        votes = Counter({direct: 1, a_side: 1, side_c: 1})
        projected, totals = _project_trips(trip_paths, votes)
        self.assertEqual(totals, {edge_key(a, b): 2, edge_key(b, c): 2})
        self.assertEqual(
            [set(_unpack(payload)) for _, payload in projected],
            [{edge_key(a, b), edge_key(b, c)}] * 2,
        )

        # Průjezd tam a zpět se na srovnané části započte jednou.
        round_trip = [("2026-12-27", _pack({direct, a_side, side_c}))]
        _, totals = _project_trips(round_trip, votes)
        self.assertEqual(totals, {edge_key(a, b): 1, edge_key(b, c): 1})

    def test_same_trace_in_opposite_directions_keeps_one_line(self):
        trace = [(49.18, 16.56), (49.1804, 16.563), (49.181, 16.565), (49.18, 16.567)]
        paths = [[trace], [list(reversed(trace))]]
        trips = [
            ("2026-12-27", compress(json.dumps([[], sample_routes(path)]).encode()))
            for path in paths
        ]
        _, edges = compile_edges(trips)[0]
        self.assertTrue(all(count == 2 for *_, count in _unpack(edges)))

    def test_alignment_does_not_jump_between_adjacent_disconnected_tracks(self):
        scale = WORLD_UNITS / 40_030_228.9
        origin = 50_000_000
        first = [(origin + round(x * scale), origin) for x in range(0, 200, 10)]
        second = [(x, y + round(17 * scale)) for x, y in first]
        network = RouteNetwork()
        main = {edge_key(a, b) for a, b in pairwise(first)}
        other = {edge_key(a, b) for a, b in pairwise(second)}
        network.add(main | other)
        # Každý druhý vzorek je blíž jiné stopě. Jeden průjezd je musí
        # vyhodnotit společně i v protisměru.
        observed = [
            (x, y + round((6 if index % 2 == 0 else 11) * scale))
            for index, (x, y) in enumerate(first)
        ]
        for path in (observed, list(reversed(observed))):
            edges = network.align(path)
            self.assertTrue(edges)
            self.assertTrue(edges <= main or edges <= other)
            self.assertGreaterEqual(len(edges), len(first) - 3)

    def test_alignment_preserves_a_turn_outside_the_parallel_corridor(self):
        scale = WORLD_UNITS / 40_030_228.9
        origin = 50_000_000
        first = [(origin + round(x * scale), origin) for x in range(0, 200, 10)]
        network = RouteNetwork()
        known = network.align(first)
        network.add(known)
        corner = first[9]
        side = [(corner[0], corner[1] + round(y * scale)) for y in range(10, 100, 10)]
        edges = network.align(first[:10] + side)
        self.assertTrue(edges & known)
        self.assertIn(edge_key(side[-2], side[-1]), edges)
        self.assertTrue(all(ax == bx or ay == by for ax, ay, bx, by in edges))

    def test_sparse_diagonal_with_abrupt_turns_is_not_interpolated(self):
        first = [(50, 14), (50, 14.0006)]
        second = [(50.005, 14.0006), (50.005, 14.0013)]
        self.assertEqual(segments_from_polyline(first + second, None), [first, second])
        straight = [(50, 14), (50.0003, 14), (50.005, 14), (50.0053, 14)]
        self.assertEqual(segments_from_polyline(straight, None), [straight])
        self.assertEqual(segments_from_polyline([(50, 14), (55, 14)], 1), [])
        self.store.save_page("car", [record("gap", NOW, first + second)])
        self.update()
        lines = self.lines()
        self.assertEqual(len(lines), 2)
        self.assertTrue(
            all(max(points[1::2]) - min(points[1::2]) < 0.000001 for _, points in lines)
        )

    def test_close_timestamps_do_not_join_a_large_gps_jump(self):
        first = [(50, 14), (50, 14.0003)]
        second = [(50.005, 14.0003), (50.005, 14.0007)]
        rows = [(i * 3, *fix, 2) for i, fix in enumerate(first + second)]
        self.assertEqual(segments_from_gps(rows), [first, second])

    def test_current_lines_stay_visible_until_artifact_fix_is_indexed(self):
        self.store.save_page("car", [record("trip", NOW, [ORIGIN, DESTINATION])])
        self.update()
        with closing(sqlite3.connect(self.store.path)) as db, db:
            db.execute("UPDATE heat_state SET grid=3")
        old = self.summary()
        self.assertTrue(old["route_lines"])
        self.assertTrue(old["pending"])
        self.assertTrue(self.lines())
        self.assertEqual(self.update(), ["trip"])
        self.assertFalse(self.summary()["pending"])

    def test_previous_schema_keeps_routes_and_can_index_them(self):
        self.store.save_page("car", [record("trip", NOW, [ORIGIN, DESTINATION])])
        with closing(sqlite3.connect(self.store.path)) as db, db:
            for kind, name in db.execute(
                "SELECT type,name FROM sqlite_master WHERE name LIKE 'book_%' AND type IN ('view','table') ORDER BY type DESC"
            ).fetchall():
                db.execute(f"DROP {kind} {name}")
            db.execute("ALTER TABLE heat_state DROP COLUMN visibility")
            for name in ("insert", "update", "delete"):
                db.execute(f"DROP TRIGGER heat_trip_{name}")
            for name in ("dirty", "trips", "cells", "state", "edges"):
                db.execute(f"DROP TABLE heat_{name}")
            db.execute("PRAGMA user_version=2")
        self.store.prepare()
        self.assertEqual(len(self.store.trips("car", 10, 0, False, True)["trips"]), 1)
        self.update()
        self.assertEqual(self.summary()["maxima"]["routes"], 1)
