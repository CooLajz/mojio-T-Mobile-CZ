"""Místní součty průjezdů a seskupení blízkých startů a cílů."""

import json
from collections import Counter
from datetime import UTC, date, datetime
from itertools import groupby, pairwise, product
from math import asinh, atan, cos, cosh, floor, hypot, pi, radians, sin, sinh, tan
from zlib import compress, decompress

from .heat_routes import (
    EARTH_METERS,
    WORLD_UNITS,
    compile_edges,
    ground_delta,
    route_lines,
    sample_routes,
)
from .trip_book import visibility

ENDPOINT_RADIUS_METERS = 150
GRID_VERSION = 7
LINES_GRID_VERSION = 3
LAYER_NAMES = ("routes", "starts", "ends")
_EARTH_RADIUS = EARTH_METERS / (2 * pi)
_NEIGHBORS = tuple(product((-1, 0, 1), repeat=3))
_MARK_DIRTY = "ON CONFLICT(car,id) DO UPDATE SET revision=revision+1"


def create_heat_edges(db):
    db.execute(
        """CREATE TABLE heat_edges (
            car TEXT NOT NULL, day TEXT NOT NULL,
            ax INTEGER NOT NULL, ay INTEGER NOT NULL, bx INTEGER NOT NULL, by INTEGER NOT NULL,
            hits INTEGER NOT NULL, PRIMARY KEY (car,day,ax,ay,bx,by)
        ) WITHOUT ROWID"""
    )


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
    create_heat_edges(db)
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
    except StopIteration, ValueError:
        return []
    return route


def endpoint_center(row, col):
    x = ((col / 100_000 + 180) % 360) / 360
    y = (1 - asinh(tan(radians(row / 100_000))) / pi) / 2
    return x, min(1.0, max(0.0, y))


def endpoint_radius(y):
    return (ENDPOINT_RADIUS_METERS / EARTH_METERS) * cosh(pi * (1 - 2 * y))


def segments_from_polyline(route, trip_km):
    """Oddělí skok výrazně delší než sousední zaznamenané úseky."""
    route = [fix for fix, _ in groupby(route)]
    vectors = [ground_delta(a, b) for a, b in pairwise(route)]
    lengths = [hypot(*leg) for leg in vectors]
    missing = set()
    for i, size in enumerate(lengths):
        if trip_km is not None and trip_km > 0 and size > trip_km * 1250 + 80:
            missing.add(i)
            continue
        if not 0 < i < len(lengths) - 1 or size < 350:
            continue
        before, after = lengths[i - 1], lengths[i + 1]
        if max(before, after) * 5 > size or min(before, after) < 1:
            continue
        x, y = vectors[i]
        ax, ay = vectors[i - 1]
        bx, by = vectors[i + 1]
        if x * ax + y * ay < 0.6 * size * before and x * bx + y * by < 0.6 * size * after:
            missing.add(i)

    sections = []
    start = 0
    for i in sorted(missing):
        if i >= start + 1:
            sections.append(route[start : i + 1])
        start = i + 1
    if len(route) > start + 1:
        sections.append(route[start:])
    return sections


def segments_from_gps(rows):
    segments = []
    previous = None
    for stamp, lat, lon, accuracy in rows:
        fix = point(lat, lon)
        if fix is None or (accuracy is not None and accuracy > 50):
            continue
        if previous is None:
            segments.append([])
        else:
            elapsed = stamp - previous[0]
            distance = hypot(*ground_delta(previous[1], fix))
            if elapsed > 45 or distance > min(450, 65 * elapsed + 45):
                segments.append([])
        segments[-1].append(fix)
        previous = stamp, fix
    return [segment for segment in segments if len(segment) > 1]


def trip_geometry(segments, start, end):
    fixes = [
        (kind, round(fix[0] * 100_000), round(fix[1] * 100_000))
        for kind, fix in enumerate((start, end), 1)
        if fix
    ]
    return fixes, sample_routes(segments)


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

    def visibility(self, car):
        with self.store.connect() as db:
            return visibility(db, car)

    def plan(self, car, zone):
        with self.store.connect() as db:
            state = db.execute("SELECT zone,grid FROM heat_state WHERE car=?", (car,)).fetchone()
            rebuild = state != (str(zone), GRID_VERSION)
            if rebuild:
                rows = db.execute(
                    "SELECT id FROM trips WHERE car=? UNION SELECT id FROM heat_dirty WHERE car=?",
                    (car, car),
                ).fetchall()
            else:
                rows = db.execute("SELECT id FROM heat_dirty WHERE car=?", (car,)).fetchall()
        return rebuild, [row[0] for row in rows]

    def calculate(self, car, ids, zone):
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
                    """SELECT start,end,info FROM trips t WHERE car=? AND id=?
                    AND NOT EXISTS (SELECT 1 FROM book_excluded h WHERE h.car=t.car AND h.id=t.id)""",
                    args,
                ).fetchone()
                if not row:
                    removed.append((trip_id, revision, None, None))
                    continue
                start, end, info = row
                info = json.loads(info)
                route = decode_polyline(info.get("polyline"))
                segments = segments_from_polyline(route, info.get("trip_distance"))
                if not segments:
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
                    json.dumps(trip_geometry(segments, first, last), separators=(",", ":")).encode()
                ),
            )
            for trip_id, revision, day, segments, first, last in batch
        ]

    def prepare_routes(self, car, rebuild, batches):
        """Použije uloženou geometrii beze změny zdrojového archivu jízd."""
        updates = {
            trip_id: (day, payload) if day is not None else None
            for batch in batches
            for trip_id, _, day, payload in batch
        }
        trips = [entry for entry in updates.values() if entry is not None]
        if not rebuild:
            if not updates:
                return None
            with self.store.connect() as db:
                # Nezměněná geometrie nevyžaduje čtení všech ostatních tras.
                if all(
                    db.execute(
                        "SELECT day,cells FROM heat_trips WHERE car=? AND id=?", (car, trip_id)
                    ).fetchone()
                    == entry
                    for trip_id, entry in updates.items()
                ):
                    return None
                trips.extend(
                    (day, payload)
                    for trip_id, day, payload in db.execute(
                        "SELECT id,day,cells FROM heat_trips WHERE car=?", (car,)
                    )
                    if trip_id not in updates
                )
        return compile_edges(trips)

    def publish(self, car, zone, rebuild, batches, routes, visibility_revision=0):
        """Čtenář vidí celý předchozí snímek až do dokončení transakce."""
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if visibility(db, car) != visibility_revision:
                return False
            if rebuild:
                for table in ("heat_trips", "heat_cells"):
                    db.execute(f"DELETE FROM {table} WHERE car=?", (car,))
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
                                (old[0], *cell) for cell in json.loads(decompress(old[1]))[0]
                            )
                        if day is not None:
                            changes.update(
                                (day, *cell) for cell in json.loads(decompress(cells))[0]
                            )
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
                        for x, y in (endpoint_center(row, col),)
                    ),
                )
            db.execute("DELETE FROM heat_cells WHERE car=? AND hits=0", (car,))
            if routes is not None:
                db.execute("DELETE FROM heat_edges WHERE car=?", (car,))
                for day, payload in routes:
                    db.executemany(
                        "INSERT INTO heat_edges VALUES (?,?,?,?,?,?,?)",
                        ((car, day, *edge) for edge in json.loads(decompress(payload))),
                    )
            updated = datetime.now(UTC).isoformat()
            db.execute(
                """INSERT INTO heat_state(car,zone,updated,grid,visibility) VALUES (?,?,?,?,?)
                ON CONFLICT(car) DO UPDATE SET zone=excluded.zone,updated=excluded.updated,
                    grid=excluded.grid,visibility=excluded.visibility""",
                (car, str(zone), updated, GRID_VERSION, visibility_revision),
            )
            return True

    def reset(self, car):
        """Smaže pouze odvozený výsledek pro jedno vozidlo."""
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            for table in ("heat_trips", "heat_cells", "heat_edges", "heat_state", "heat_dirty"):
                db.execute(f"DELETE FROM {table} WHERE car=?", (car,))

    def read(self, car, now, days, known_key, viewport, zoom, layer):
        today = now.date()
        last = today.isoformat()
        with self.store.connect() as db:
            db.execute("BEGIN")
            if days is None:
                first = (
                    db.execute(
                        "SELECT min(day) FROM heat_trips WHERE car=? AND day<=?", (car, last)
                    ).fetchone()[0]
                    or last
                )
            else:
                first = date.fromordinal(max(1, today.toordinal() - days + 1)).isoformat()
            dates = car, first, last
            state = db.execute(
                "SELECT zone,updated,grid,visibility FROM heat_state WHERE car=?", (car,)
            ).fetchone()
            revision = visibility(db, car)
            outdated = bool(state and state[3] != revision)
            updated = state[1] if state and not outdated else None
            if outdated and days is None:
                first = last
            lines = bool(state and state[2] >= LINES_GRID_VERSION)
            key = f"{updated or ''}/{first}/{last}/{now.tzinfo}/{revision}"
            result = {
                "key": key,
                "updated": updated,
                "first": first,
                "last": last,
                "route_meters": 20 if state and state[2] == 1 else 40,
                "endpoint_meters": ENDPOINT_RADIUS_METERS,
                "route_lines": lines,
                "incomplete": not self.store._status(db, car)["complete"],
                "pending": outdated
                or bool(state and (state[0] != str(now.tzinfo) or state[2] != GRID_VERSION))
                or bool(
                    db.execute("SELECT 1 FROM heat_dirty WHERE car=? LIMIT 1", (car,)).fetchone()
                ),
            }
            if viewport is not None:
                result["points"] = []
                if updated and known_key == key:
                    result.update(self._viewport(db, dates, viewport, zoom, layer, lines))
            elif known_key == key:
                result["unchanged"] = True
            else:
                bounds, maxima = self._summary(db, dates, lines) if updated else ({}, {})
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

    def _summary(self, db, dates, lines):
        bounds, maxima = {}, {}
        if lines:
            west, north, east, south, peak = db.execute(
                """SELECT min(min(ax,bx)),min(min(ay,by)),max(max(ax,bx)),max(max(ay,by)),max(hits)
                FROM (
                    SELECT ax,ay,bx,by,sum(hits) AS hits FROM heat_edges
                    WHERE car=? AND day BETWEEN ? AND ? GROUP BY ax,ay,bx,by
                )""",
                dates,
            ).fetchone()
            if peak is not None:
                bounds["routes"] = [v / WORLD_UNITS for v in (west, north, east, south)]
                maxima["routes"] = peak
        else:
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
                margin = max(endpoint_radius(min(y)), endpoint_radius(max(y)))
                bounds[layer] = [
                    max(0, min(x) - margin),
                    max(0, min(y) - margin),
                    min(1, max(x) + margin),
                    min(1, max(y) + margin),
                ]
                maxima[layer] = max(counts)
        return bounds, maxima

    def _viewport(self, db, dates, viewport, zoom, layer, lines):
        left, top, right, bottom = viewport
        if layer != "routes":
            points = []
            for x, y, hits in self._endpoints(db, dates, layer):
                r = endpoint_radius(y)
                if left - r <= x <= right + r and top - r <= y <= bottom + r:
                    points.append((x, y, hits))
            return {"points": points}

        if lines:
            return {
                "lines": route_lines(
                    db.execute(
                        """SELECT ax,ay,bx,by,sum(hits) FROM heat_edges
                        WHERE car=? AND day BETWEEN ? AND ?
                          AND max(ax,bx)>=? AND max(ay,by)>=? AND min(ax,bx)<=? AND min(ay,by)<=?
                        GROUP BY ax,ay,bx,by""",
                        (*dates, *(v * WORLD_UNITS for v in viewport)),
                    ),
                    zoom,
                )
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
