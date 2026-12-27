"""Spojnice heatmapy odvozené z pořadí bodů v uložených jízdách."""

import json
from collections import Counter, defaultdict
from functools import lru_cache
from itertools import groupby, pairwise, product
from math import (
    asinh,
    atan2,
    ceil,
    cos,
    cosh,
    degrees,
    floor,
    hypot,
    pi,
    radians,
    sin,
    tan,
)
from zlib import compress, decompress

EARTH_METERS = 40_030_228.9
WORLD_UNITS = 100_000_000
FIX_METERS = 4
SAMPLE_METERS = 10
ANCHOR_RADIUS = 27
CROSS_TRACK_METERS = 20
BEARINGS = 12
_ROWS = EARTH_METERS / (2 * FIX_METERS)
_NEIGHBORS = tuple(product((-1, 0, 1), repeat=3))


@lru_cache(maxsize=16384)
def _band(row):
    lat = (row + 0.5) * 180 / _ROWS - 90
    return radians(lat), round(EARTH_METERS * cos(radians(lat)) / FIX_METERS)


def sample_routes(segments):
    """Rozdělí zaznamenané linie na krátké úseky a zachová jejich pořadí."""
    routes = []
    for segment in segments:
        route = []
        previous = None
        for (lat, lon), (next_lat, next_lon) in pairwise(segment):
            dlat = next_lat - lat
            dlon = (next_lon - lon + 180) % 360 - 180
            east = dlon * cos(radians((lat + next_lat) / 2))
            length = hypot(dlat, east) * EARTH_METERS / 360
            if length < 0.1:
                continue
            bearing = round(degrees(atan2(east, dlat)) / (180 / BEARINGS)) % BEARINGS
            steps = max(1, ceil(length / SAMPLE_METERS))
            for index in range(steps + 1):
                fraction = index / steps
                row = int((lat + fraction * dlat + 90) * _ROWS / 180)
                col = int(((lon + fraction * dlon + 180) % 360) * _band(row)[1] / 360)
                fix = row, col, bearing
                if fix != previous:
                    route.append(fix)
                    previous = fix
        if len(route) > 1:
            routes.append(route)
    return routes


def _position(fix):
    row, col, _ = fix
    phi, columns = _band(row)
    x = (col + 0.5) / columns
    y = (1 - asinh(tan(phi)) / pi) / 2
    return round(x * WORLD_UNITS), round(min(1.0, max(0.0, y)) * WORLD_UNITS)


def _bucket(fix, x):
    phi, _ = _band(fix[0])
    lam = 2 * pi * (x / WORLD_UNITS - 0.5)
    radius = EARTH_METERS / (2 * pi)
    ground = radius * cos(phi)
    return tuple(
        floor(v / ANCHOR_RADIUS) for v in (ground * cos(lam), ground * sin(lam), radius * sin(phi))
    )


def _dominant_points(votes):
    """Častější skutečné body jsou referencí pro blízké paralelní průjezdy."""
    matches = {}
    anchors = defaultdict(list)
    for fix, count in sorted(votes.items(), key=lambda item: (-item[1], item[0])):
        x, y = _position(fix)
        bearing = fix[2]
        ix, iy, iz = _bucket(fix, x)
        meter = EARTH_METERS / cosh(pi * (1 - 2 * y / WORLD_UNITS)) / WORLD_UNITS
        nearest = None
        best = (ANCHOR_RADIUS**2, 0)
        for dx, dy, dz in _NEIGHBORS:
            for ax, ay, direction, weight, along_sin, along_cos in anchors.get(
                (ix + dx, iy + dy, iz + dz), ()
            ):
                delta = (bearing - direction) % BEARINGS
                if min(delta, BEARINGS - delta) > 2:
                    continue
                east = ((x - ax + WORLD_UNITS // 2) % WORLD_UNITS - WORLD_UNITS // 2) * meter
                north = (ay - y) * meter
                distance = (east * east + north * north, -weight)
                if (
                    distance <= best
                    and abs(east * along_cos - north * along_sin) <= CROSS_TRACK_METERS
                ):
                    best, nearest = distance, (ax, ay)
        if nearest is None:
            angle = bearing * pi / BEARINGS
            anchors[ix, iy, iz].append((x, y, bearing, count, sin(angle), cos(angle)))
            nearest = x, y
        matches[fix] = nearest
    return matches


def _paths(payload):
    return json.loads(decompress(payload))[1]


def _trip_edges(paths, matches):
    edges = set()
    for path in paths:
        for a, b in pairwise(matches[tuple(fix)] for fix in path):
            if a != b and abs(a[0] - b[0]) < WORLD_UNITS / 2:
                first, last = sorted((a, b))
                edges.add((*first, *last))
    return edges


def compile_edges(trips):
    """Sestaví společný průběh a spočítá každou jízdu na spojnici nejvýš jednou."""
    votes = Counter()
    for _, payload in trips:
        votes.update({tuple(fix) for path in _paths(payload) for fix in path})
    matches = _dominant_points(votes)
    days = []
    for day, rows in groupby(sorted(trips, key=lambda row: row[0]), key=lambda row: row[0]):
        edges = Counter()
        for _, payload in rows:
            edges.update(_trip_edges(_paths(payload), matches))
        if edges:
            days.append(
                (
                    day,
                    compress(
                        json.dumps(
                            [(*edge, count) for edge, count in edges.items()], separators=(",", ":")
                        ).encode()
                    ),
                )
            )
    return days


def _simplify(points, tolerance):
    if len(points) < 3:
        return points
    keep = {0, len(points) - 1}
    work = [(0, len(points) - 1)]
    while work:
        start, end = work.pop()
        x, y = points[start]
        dx, dy = points[end][0] - x, points[end][1] - y
        length = dx * dx + dy * dy
        best, split = tolerance * tolerance, None
        for i in range(start + 1, end):
            px, py = points[i][0] - x, points[i][1] - y
            ratio = min(1.0, max(0.0, (px * dx + py * dy) / length)) if length else 0
            error = (px - ratio * dx) ** 2 + (py - ratio * dy) ** 2
            if error > best:
                best, split = error, i
        if split is not None:
            keep.add(split)
            work.extend(((start, split), (split, end)))
    return [points[i] for i in sorted(keep)]


def _trace_path(neighbors, junctions, start, end):
    line = [start]
    while True:
        line.append(end)
        neighbors[start].remove(end)
        neighbors[end].remove(start)
        if len(neighbors[end]) != 1 or end in junctions:
            return line
        start, end = end, next(iter(neighbors[end]))


def route_lines(edges, zoom):
    """Spojí jen skutečně navazující úseky stejné četnosti a zjednoduší je pro mapu."""
    groups = defaultdict(list)
    for ax, ay, bx, by, hits in edges:
        groups[hits].append(((ax, ay), (bx, by)))

    tolerance = 0.6 * WORLD_UNITS / (256 * 2**zoom)
    lines = []
    for hits, sides in sorted(groups.items()):
        neighbors = defaultdict(set)
        for start, end in sides:
            neighbors[start].add(end)
            neighbors[end].add(start)

        junctions = {point for point, connected in neighbors.items() if len(connected) != 2}
        for start in [*junctions, *neighbors]:
            while neighbors[start]:
                path = _trace_path(neighbors, junctions, start, next(iter(neighbors[start])))
                lines.append(
                    [hits, [v / WORLD_UNITS for point in _simplify(path, tolerance) for v in point]]
                )
    return lines
