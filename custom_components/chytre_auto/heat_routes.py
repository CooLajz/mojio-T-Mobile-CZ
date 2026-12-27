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
MAX_CONNECTOR_METERS = 110
CONNECTOR_OFFSET_METERS = CROSS_TRACK_METERS
_ROWS = EARTH_METERS / (2 * FIX_METERS)
_NEIGHBORS = tuple(product((-1, 0, 1), repeat=3))


@lru_cache(maxsize=16384)
def _band(row):
    lat = (row + 0.5) * 180 / _ROWS - 90
    return radians(lat), round(EARTH_METERS * cos(radians(lat)) / FIX_METERS)


def ground_delta(a, b):
    """Vrátí východní a severní složku krátkého úseku v metrech."""
    lat, lon = a
    next_lat, next_lon = b
    meters = EARTH_METERS / 360
    east = ((next_lon - lon + 180) % 360 - 180) * cos(radians((lat + next_lat) / 2))
    return east * meters, (next_lat - lat) * meters


def sample_routes(segments):
    """Rozdělí zaznamenané linie na krátké úseky a zachová jejich pořadí."""
    routes = []
    for segment in segments:
        route = []
        previous = None
        for (lat, lon), (next_lat, next_lon) in pairwise(segment):
            dlat = next_lat - lat
            dlon = (next_lon - lon + 180) % 360 - 180
            east, north = ground_delta((lat, lon), (next_lat, next_lon))
            length = hypot(east, north)
            if length < 0.1:
                continue
            bearing = round(degrees(atan2(east, north)) / (180 / BEARINGS)) % BEARINGS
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


def _edge(a, b):
    first, last = sorted((a, b))
    return (*first, *last)


def _paths_for_trip(payload, matches):
    for fixes in _paths(payload):
        path = []
        for fix in fixes:
            point = matches[tuple(fix)]
            if not path or point != path[-1]:
                path.append(point)
        if len(path) > 1:
            yield path


def _trip_edges(payload, matches):
    return {
        _edge(a, b)
        for path in _paths_for_trip(payload, matches)
        for a, b in pairwise(path)
        if abs(a[0] - b[0]) < WORLD_UNITS / 2
    }


def _same_corridor(start, middle, end):
    """Krátká odchylka musí vést stále stejným směrem blízko spojnice."""
    dx, dy = end[0] - start[0], end[1] - start[1]
    units = hypot(dx, dy)
    if not units:
        return False
    latitude_scale = cosh(pi * (1 - (start[1] + end[1]) / WORLD_UNITS))
    meters = EARTH_METERS / (WORLD_UNITS * latitude_scale)
    if units * meters > MAX_CONNECTOR_METERS:
        return False
    previous = 0.0
    for x, y in middle:
        px, py = x - start[0], y - start[1]
        progress = (px * dx + py * dy) / units
        offset = abs(px * dy - py * dx) / units * meters
        if progress < previous or progress > units or offset > CONNECTOR_OFFSET_METERS:
            return False
        previous = progress
    return True


def _stronger_connection(a, b, weight, votes, neighbors):
    """Vrátí nejlépe doloženou krátkou variantu mezi stejnými konci."""
    if a == b:
        return weight, ()
    direct = _edge(a, b)
    best = ()
    if votes[direct] > weight:
        weight, best = votes[direct], (direct,)
    for middle in sorted(neighbors.get(a, set()) & neighbors.get(b, set())):
        first, second = _edge(a, middle), _edge(middle, b)
        count = min(votes[first], votes[second])
        if count > weight and _same_corridor(a, (middle,), b):
            weight, best = count, (first, second)
    return weight, best


def _connections(votes):
    """Najde krátké zkratky, které lze převést na doložené sousední spojnice."""
    neighbors = defaultdict(set)
    for ax, ay, bx, by in votes:
        a, b = (ax, ay), (bx, by)
        neighbors[a].add(b)
        neighbors[b].add(a)

    replacements = {}
    for edge, count in votes.items():
        _, better = _stronger_connection(edge[:2], edge[2:], count, votes, neighbors)
        if better:
            replacements[edge] = better
    return neighbors, replacements


def _aligned_edges(path, votes, neighbors, replacements):
    """Počítá jízdu po silnější souběžné stopě, pokud má stejné konce."""
    index = 0
    while index + 1 < len(path):
        start, end = path[index], path[index + 1]
        edge = _edge(start, end)
        next_index = index + 1
        strongest = weight = votes[edge]
        chosen = replacements.get(edge, (edge,))
        if any(votes[_edge(start, p)] > weight for p in neighbors.get(start, ())):
            for j in range(index + 2, min(len(path), index + 7)):
                target = path[j]
                strongest = max(strongest, votes[_edge(path[j - 1], target)])
                count, better = _stronger_connection(
                    start, target, max(strongest, weight), votes, neighbors
                )
                if better and _same_corridor(start, path[index + 1 : j], target):
                    chosen, next_index, weight = better, j, count

        for selected in chosen:
            if abs(selected[0] - selected[2]) < WORLD_UNITS / 2:
                yield selected
        index = next_index


def _corridor_projections(votes, neighbors):
    """Srovná krátké trojúhelníky se stejnými konci na doloženou spojnici."""
    positions, fixed, corridors = {}, set(), {}
    priority = sorted(
        votes,
        key=lambda edge: (-votes[edge], -hypot(edge[2] - edge[0], edge[3] - edge[1]), edge),
    )
    for ax, ay, bx, by in priority:
        a, b = (ax, ay), (bx, by)
        if a in positions or b in positions:
            continue
        dx, dy = bx - ax, by - ay
        size = dx * dx + dy * dy
        for middle in sorted(neighbors[a] & neighbors[b]):
            if middle in fixed or middle in positions:
                continue
            if min(votes[_edge(a, middle)], votes[_edge(middle, b)]) > votes[ax, ay, bx, by]:
                continue
            if not _same_corridor(a, (middle,), b):
                continue
            fraction = ((middle[0] - ax) * dx + (middle[1] - ay) * dy) / size
            if not 0.12 <= fraction <= 0.88:
                continue
            positions[middle] = round(ax + fraction * dx), round(ay + fraction * dy)
            corridors.setdefault((a, b), []).append((fraction, middle))
            fixed.update((a, b))

    membership = defaultdict(set)
    projected = {}
    for (a, b), inner in corridors.items():
        key = a, b
        sequence = [a, *(positions[p] for _, p in sorted(inner)), b]
        projected[key] = sequence, {p: i for i, p in enumerate(sequence)}
        for point in (a, b, *(p for _, p in inner)):
            membership[point].add(key)

    replacements = {}
    for ax, ay, bx, by in votes:
        a, b = (ax, ay), (bx, by)
        if a not in membership and b not in membership:
            continue
        start, end = positions.get(a, a), positions.get(b, b)
        shared = membership[a] & membership[b]
        if shared:
            key = min(shared)
            points, indices = projected[key]
            left, right = sorted((indices[start], indices[end]))
            pieces = tuple(_edge(x, y) for x, y in pairwise(points[left : right + 1]) if x != y)
        elif start != end:
            pieces = (_edge(start, end),)
        else:
            pieces = ()
        edge = ax, ay, bx, by
        if pieces != (edge,):
            replacements[edge] = pieces
    return replacements


def _pack(edges):
    return compress(json.dumps(sorted(edges), separators=(",", ":")).encode())


def _unpack(payload):
    return (tuple(edge) for edge in json.loads(decompress(payload)))


def _project_trips(trips, votes):
    neighbors = defaultdict(set)
    for ax, ay, bx, by in votes:
        a, b = (ax, ay), (bx, by)
        neighbors[a].add(b)
        neighbors[b].add(a)
    alternatives = _corridor_projections(votes, neighbors)
    if not alternatives:
        return trips, votes
    mapped, mapped_votes = [], Counter()
    for day, payload in trips:
        edges = {piece for edge in _unpack(payload) for piece in alternatives.get(edge, (edge,))}
        mapped_votes.update(edges)
        mapped.append((day, _pack(edges)))
    return mapped, mapped_votes


def compile_edges(trips):
    """Sestaví společný průběh a spočítá každou jízdu na spojnici nejvýš jednou."""
    votes = Counter()
    for _, payload in trips:
        votes.update({tuple(fix) for path in _paths(payload) for fix in path})
    matches = _dominant_points(votes)
    edge_votes = Counter()
    for _, payload in trips:
        edge_votes.update(_trip_edges(payload, matches))
    neighbors, replacements = _connections(edge_votes)
    recorded, aligned_votes = [], Counter()
    for day, payload in trips:
        edges = {
            edge
            for path in _paths_for_trip(payload, matches)
            for edge in _aligned_edges(path, edge_votes, neighbors, replacements)
        }
        aligned_votes.update(edges)
        recorded.append((day, _pack(edges)))
    # První sloučení může změnit řešení u navazujícího společného úseku.
    for _ in range(2):
        adjusted, aligned_votes = _project_trips(recorded, aligned_votes)
        if adjusted is recorded:
            break
        recorded = adjusted
    days = []
    for day, rows in groupby(sorted(recorded, key=lambda row: row[0]), key=lambda row: row[0]):
        edges = Counter()
        for _, payload in rows:
            edges.update(_unpack(payload))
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
