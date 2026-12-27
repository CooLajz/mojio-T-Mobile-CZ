"""Místní součty průjezdů a seskupení blízkých startů a cílů."""

import json
from collections import Counter
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from itertools import pairwise, product
from math import asinh, atan, ceil, cos, floor, hypot, pi, radians, sin, sinh, tan
from zlib import compress, decompress

ROUTE_METERS = 40
ENDPOINT_RADIUS_METERS = 150
GRID_VERSION = 2
MAX_DAYS = 365
LAYER_NAMES = ("routes", "starts", "ends")
_CIRCUMFERENCE = 40_030_228.9
_ROWS = _CIRCUMFERENCE / (2 * ROUTE_METERS)
_EARTH_RADIUS = _CIRCUMFERENCE / (2 * pi)
_NEIGHBORS = tuple(product((-1, 0, 1), repeat=3))
_MARK_DIRTY = "ON CONFLICT(car,id) DO UPDATE SET revision=revision+1"


def create_heatmap_schema(db):
    """Přidá pouze odvozená data a frontu změn do stávající transakce."""
    for statement in (
        """CREATE TABLE heat_dirty (
            car TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
            PRIMARY KEY (car,id)
        ) WITHOUT ROWID""",
        """CREATE TABLE heat_trips (
            car TEXT NOT NULL, id TEXT NOT NULL, day TEXT NOT NULL, cells BLOB NOT NULL,
            PRIMARY KEY (car,id)
        ) WITHOUT ROWID""",
        """CREATE INDEX heat_trip_day ON heat_trips(car,day)""",
        """CREATE TABLE heat_cells (
            car TEXT NOT NULL, day TEXT NOT NULL, kind INTEGER NOT NULL,
            y REAL NOT NULL, x REAL NOT NULL, hits INTEGER NOT NULL,
            PRIMARY KEY (car,day,kind,y,x)
        ) WITHOUT ROWID""",
        """CREATE TABLE heat_state (
            car TEXT PRIMARY KEY, zone TEXT NOT NULL, updated TEXT NOT NULL,
            grid INTEGER NOT NULL
        ) WITHOUT ROWID""",
    ):
        db.execute(statement)
    for operation, record in (("INSERT", "new"), ("UPDATE", "new"), ("DELETE", "old")):
        db.execute(
            f"""CREATE TRIGGER heat_trip_{operation.lower()} AFTER {operation} ON trips
            BEGIN
                INSERT INTO heat_dirty VALUES ({record}.car,{record}.id,1) {_MARK_DIRTY};
            END"""
        )


def queue_gps_changes(db, car, earliest, latest):
    db.execute(
        f"""INSERT INTO heat_dirty
        SELECT car,id,1 FROM trips WHERE car=? AND start<=? AND end>=?
        {_MARK_DIRTY}""",
        (car, latest, earliest),
    )


def point(lat, lon):
    if (
        isinstance(lat, (int, float))
        and isinstance(lon, (int, float))
        and abs(lat) <= 85.05112
        and abs(lon) <= 180
        and (lat or lon)
    ):
        return lat, lon
    return None


def decode_polyline(encoded):
    """Dekóduje stejný formát s pěti desetinnými místy jako Kniha jízd."""
    if not isinstance(encoded, str) or len(encoded) > 1_000_000:
        return []
    chars = iter(encoded)

    def delta(char):
        value = 0
        for shift in range(0, 30, 5):
            part = ord(char) - 63
            if not 0 <= part <= 63:
                raise ValueError
            value |= (part & 31) << shift
            if part < 32:
                return ~(value >> 1) if value & 1 else value >> 1
            if shift < 25:
                char = next(chars)
        raise ValueError

    lat = lon = 0
    route = []
    try:
        for first in chars:
            lat += delta(first)
            lon += delta(next(chars))
            p = point(lat / 100_000, lon / 100_000)
            if p is None:
                return []
            route.append(p)
    except (StopIteration, ValueError):
        return []
    return route


@lru_cache(maxsize=16384)
def columns(row):
    # Počet sloupců sleduje obvod konkrétní rovnoběžky. Šířka políčka tak
    # zůstává kolem 40 m i mimo Česko, kde se měřítko Mercatoru liší.
    lat = (row + 0.5) * 180 / _ROWS - 90
    return round(_CIRCUMFERENCE * cos(radians(lat)) / ROUTE_METERS)


def grid_cell(lat, lon):
    row = int((lat + 90) * _ROWS / 180)
    width = columns(row)
    col = int(((lon + 180) % 360) * width / 360)
    return row, col


def center(kind, row, col):
    if kind:
        x = ((col / 100_000 + 180) % 360) / 360
        lat = row / 100_000
    else:
        x = (col + 0.5) / columns(row)
        lat = (row + 0.5) * 180 / _ROWS - 90
    y = (1 - asinh(tan(radians(lat))) / pi) / 2
    return x, min(1.0, max(0.0, y))


def segments_from_gps(rows):
    segments = []
    previous = None
    for stamp, lat, lon, accuracy in rows:
        fix = point(lat, lon)
        if fix is None or (accuracy is not None and accuracy > 50):
            continue
        if previous is None or stamp - previous > 45:
            segments.append([])
        segments[-1].append(fix)
        previous = stamp
    return [segment for segment in segments if len(segment) > 1]


def trip_cells(segments, start, end):
    cells = set()
    for segment in segments:
        for (lat, lon), (next_lat, next_lon) in pairwise(segment):
            dlat = next_lat - lat
            dlon = (next_lon - lon + 180) % 360 - 180
            length = hypot(dlat, dlon * cos(radians((lat + next_lat) / 2)))
            steps = max(1, ceil(length * _CIRCUMFERENCE / 360 / (ROUTE_METERS / 3)))
            for index in range(steps):
                fraction = index / steps
                cells.add((0, *grid_cell(lat + fraction * dlat, lon + fraction * dlon)))
        cells.add((0, *grid_cell(*segment[-1])))
    for kind, fix in enumerate((start, end), 1):
        if fix:
            # U koncových bodů ponecháme souřadnice přesné na jednotky metrů.
            # Shluky se sestaví z celého vybraného období bez hran mřížky.
            cells.add((kind, round(fix[0] * 100_000), round(fix[1] * 100_000)))
    return sorted(cells)


def endpoint(record, key):
    value = record.get(key) or {}
    return point(value.get("latitude"), value.get("longitude"))


def cluster_endpoints(rows):
    """Body přiřadí k nejbližšímu častému místu v okruhu 150 m."""
    anchors, buckets = [], {}
    for x, y, hits in rows:
        phi = atan(sinh(pi * (1 - 2 * y)))
        lam = 2 * pi * (x - 0.5)
        ground = _EARTH_RADIUS * cos(phi)
        px, py, pz = ground * cos(lam), ground * sin(lam), _EARTH_RADIUS * sin(phi)
        ix, iy, iz = (floor(component / ENDPOINT_RADIUS_METERS) for component in (px, py, pz))
        nearest = None
        best = ENDPOINT_RADIUS_METERS**2
        for dx, dy, dz in _NEIGHBORS:
            for index in buckets.get((ix + dx, iy + dy, iz + dz), ()):
                ax, ay, az = anchors[index][3]
                distance = (px - ax) ** 2 + (py - ay) ** 2 + (pz - az) ** 2
                if distance <= best:
                    best, nearest = distance, index
        if nearest is None:
            buckets.setdefault((ix, iy, iz), []).append(len(anchors))
            anchors.append([x, y, hits, (px, py, pz)])
        else:
            anchors[nearest][2] += hits
    return [(x, y, hits) for x, y, hits, _ in anchors]


class HeatmapStore:
    """Výpočet geometrie probíhá mimo zápisovou transakci archivu."""

    def __init__(self, store):
        self.store = store

    def plan(self, car, now):
        earliest = now.date() - timedelta(days=MAX_DAYS - 1)
        cutoff = datetime.combine(earliest, datetime.min.time(), now.tzinfo).timestamp()
        with self.store.connect() as db:
            state = db.execute("SELECT zone,grid FROM heat_state WHERE car=?", (car,)).fetchone()
            rebuild = state != (str(now.tzinfo), GRID_VERSION)
            if rebuild:
                rows = db.execute(
                    """SELECT id FROM trips WHERE car=? AND start>=?
                    UNION SELECT id FROM heat_dirty WHERE car=?""",
                    (car, cutoff, car),
                ).fetchall()
            else:
                rows = db.execute("SELECT id FROM heat_dirty WHERE car=?", (car,)).fetchall()
        return earliest.isoformat(), cutoff, rebuild, [row[0] for row in rows]

    def calculate(self, car, ids, cutoff, zone):
        batch, removed = [], []
        with self.store.connect() as db:
            db.execute("BEGIN")
            for trip_id in ids:
                args = (car, trip_id)
                revision = db.execute(
                    "SELECT revision FROM heat_dirty WHERE car=? AND id=?", args
                ).fetchone()
                revision = revision[0] if revision else None
                row = db.execute(
                    "SELECT start,end,info FROM trips WHERE car=? AND id=?", args
                ).fetchone()
                if not row or row[0] < cutoff:
                    removed.append((trip_id, revision, None, None))
                    continue
                start, end, info = row
                info = json.loads(info)
                route = decode_polyline(info.get("polyline"))
                if len(route) > 1:
                    segments = [route]
                else:
                    segments = segments_from_gps(
                        db.execute(
                            """SELECT time,lat,lon,accuracy FROM samples
                            WHERE car=? AND time BETWEEN ? AND ? AND lat IS NOT NULL
                            ORDER BY time""",
                            (car, start, end),
                        )
                    )
                day = datetime.fromtimestamp(start, zone).date().isoformat()
                first = endpoint(info, "start") or (segments[0][0] if segments else None)
                last = endpoint(info, "end") or (segments[-1][-1] if segments else None)
                batch.append((trip_id, revision, day, segments, first, last))
        return removed + [
            (
                trip_id,
                revision,
                day,
                compress(
                    json.dumps(trip_cells(segments, first, last), separators=(",", ":")).encode()
                ),
            )
            for trip_id, revision, day, segments, first, last in batch
        ]

    def publish(self, car, earliest, zone, rebuild, batches):
        """Čtenář vidí celý předchozí snímek až do dokončení transakce."""
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            for table in ("heat_trips", "heat_cells"):
                if rebuild:
                    db.execute(f"DELETE FROM {table} WHERE car=?", (car,))
                else:
                    db.execute(f"DELETE FROM {table} WHERE car=? AND day<?", (car, earliest))
            for batch in batches:
                changes = Counter()
                for trip_id, revision, day, cells in batch:
                    args = (car, trip_id)
                    old = db.execute(
                        "SELECT day,cells FROM heat_trips WHERE car=? AND id=?", args
                    ).fetchone()
                    if old != (day, cells):
                        if old:
                            changes.subtract(
                                (old[0], *cell) for cell in json.loads(decompress(old[1]))
                            )
                        if day is not None:
                            changes.update((day, *cell) for cell in json.loads(decompress(cells)))
                            db.execute(
                                """INSERT INTO heat_trips VALUES (?,?,?,?)
                                ON CONFLICT(car,id) DO UPDATE SET day=excluded.day,cells=excluded.cells""",
                                (*args, day, cells),
                            )
                        elif old:
                            db.execute("DELETE FROM heat_trips WHERE car=? AND id=?", args)
                    if revision is not None:
                        # Novější zápis změny ponecháme na další spuštění.
                        db.execute(
                            "DELETE FROM heat_dirty WHERE car=? AND id=? AND revision=?",
                            (*args, revision),
                        )
                db.executemany(
                    """INSERT INTO heat_cells VALUES (?,?,?,?,?,?)
                    ON CONFLICT(car,day,kind,y,x) DO UPDATE SET hits=hits+excluded.hits""",
                    (
                        (car, day, kind, y, x, hits)
                        for (day, kind, row, col), hits in changes.items()
                        if hits
                        for x, y in (center(kind, row, col),)
                    ),
                )
            db.execute("DELETE FROM heat_cells WHERE car=? AND hits=0", (car,))
            updated = datetime.now(UTC).isoformat()
            db.execute(
                """INSERT INTO heat_state(car,zone,updated,grid) VALUES (?,?,?,?)
                ON CONFLICT(car) DO UPDATE SET
                    zone=excluded.zone,updated=excluded.updated,grid=excluded.grid""",
                (car, str(zone), updated, GRID_VERSION),
            )

    def reset(self, car):
        """Smaže pouze odvozený výsledek pro jedno vozidlo."""
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            for table in ("heat_trips", "heat_cells", "heat_state", "heat_dirty"):
                db.execute(f"DELETE FROM {table} WHERE car=?", (car,))

    def read(self, car, now, days, known_key, viewport, zoom, layer):
        last = now.date()
        first = (last - timedelta(days=days - 1)).isoformat()
        last = last.isoformat()
        dates = car, first, last
        with self.store.connect() as db:
            db.execute("BEGIN")
            state = db.execute(
                "SELECT zone,updated,grid FROM heat_state WHERE car=?", (car,)
            ).fetchone()
            updated = state[1] if state else None
            key = f"{updated or ''}/{first}/{last}/{now.tzinfo}"
            result = {
                "key": key,
                "updated": updated,
                "first": first,
                "last": last,
                "route_meters": ROUTE_METERS if not state or state[2] == GRID_VERSION else 20,
                "incomplete": not self.store._status(db, car)["complete"],
                "pending": bool(state and (state[0] != str(now.tzinfo) or state[2] != GRID_VERSION))
                or bool(
                    db.execute("SELECT 1 FROM heat_dirty WHERE car=? LIMIT 1", (car,)).fetchone()
                ),
            }
            if viewport is not None:
                result["points"] = []
                if updated and known_key == key:
                    result.update(self._viewport(db, dates, viewport, zoom, layer))
            elif known_key == key:
                result["unchanged"] = True
            else:
                bounds, maxima = self._summary(db, dates) if updated else ({}, {})
                result.update(bounds=bounds, maxima=maxima)
            return result

    @staticmethod
    def _endpoints(db, dates, layer):
        return cluster_endpoints(
            db.execute(
                """SELECT x,y,sum(hits) AS hits FROM heat_cells
                WHERE car=? AND day BETWEEN ? AND ? AND kind=?
                GROUP BY y,x ORDER BY hits DESC,y,x""",
                (*dates, LAYER_NAMES.index(layer)),
            )
        )

    def _summary(self, db, dates):
        bounds, maxima = {}, {}
        west, north, east, south, peak = db.execute(
            """SELECT min(x),min(y),max(x),max(y),max(hits)
            FROM (
                SELECT y,x,sum(hits) AS hits FROM heat_cells
                WHERE car=? AND day BETWEEN ? AND ? AND kind=0 GROUP BY y,x
            )""",
            dates,
        ).fetchone()
        if peak is not None:
            bounds["routes"] = [west, north, east, south]
            maxima["routes"] = peak
        for layer in ("starts", "ends"):
            points = self._endpoints(db, dates, layer)
            if points:
                x, y, counts = zip(*points, strict=True)
                bounds[layer] = [min(x), min(y), max(x), max(y)]
                maxima[layer] = max(counts)
        return bounds, maxima

    def _viewport(self, db, dates, viewport, zoom, layer):
        left, top, right, bottom = viewport
        if layer != "routes":
            return {
                "points": [
                    (x, y, hits)
                    for x, y, hits in self._endpoints(db, dates, layer)
                    if left <= x <= right and top <= y <= bottom
                ]
            }

        # Jemnost odpovídá přiblížení. Strop drží přenos v rozumné velikosti
        # i pro velké celoobrazovkové mapy.
        bins = min(2 ** (zoom + 7), 384 / max(right - left, bottom - top))
        strongest = {}
        for x, y, hits in db.execute(
            """SELECT x,y,sum(hits) FROM heat_cells
            WHERE car=? AND day BETWEEN ? AND ? AND kind=0
              AND y BETWEEN ? AND ? AND x BETWEEN ? AND ?
            GROUP BY y,x""",
            (*dates, top, bottom, left, right),
        ):
            bucket = (int(x * bins), int(y * bins))
            strongest[bucket] = max(hits, strongest.get(bucket, 0))
        return {
            "spacing": 1 / bins,
            "points": [
                (round(min((x + 0.5) / bins, 1.0), 9), round(min((y + 0.5) / bins, 1.0), 9), hits)
                for (x, y), hits in strongest.items()
            ],
        }
