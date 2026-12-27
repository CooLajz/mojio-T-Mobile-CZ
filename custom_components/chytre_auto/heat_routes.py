"""Spojnice heatmapy odvozené z pořadí bodů v uložených jízdách."""

import json
from collections import Counter, defaultdict
from functools import lru_cache
from itertools import groupby, pairwise
from math import (
    asinh,
    atan2,
    ceil,
    cos,
    cosh,
    degrees,
    hypot,
    pi,
    radians,
    tan,
)
from zlib import compress, decompress

from .heat_align import EARTH_METERS, WORLD_UNITS, RouteNetwork, edge_key

FIX_METERS = 4
SAMPLE_METERS = 10
BEARINGS = 12
MAX_CONNECTOR_METERS = 110
CONNECTOR_OFFSET_METERS = 20
_ORDER_CELL = 145
_ROWS = EARTH_METERS / (2 * FIX_METERS)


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


@lru_cache(maxsize=131072)
def _position(fix):
    row, col, _ = fix
    phi, columns = _band(row)
    x = (col + 0.5) / columns
    y = (1 - asinh(tan(phi)) / pi) / 2
    return round(x * WORLD_UNITS), round(min(1.0, max(0.0, y)) * WORLD_UNITS)


def _paths(payload):
    return json.loads(decompress(payload))[1]


def _order_trips(trips):
    """Referenční síť začne nejčastěji projížděnými koridory."""
    covers = []
    detail, support = Counter(), Counter()
    for _, payload in trips:
        fixes = {tuple(fix) for path in _paths(payload) for fix in path}
        cells = set()
        for fix in fixes:
            x, y = _position(fix)
            cells.add((x // _ORDER_CELL, y // _ORDER_CELL, fix[2] // 3))
        covers.append(cells)
        detail.update(fixes)
        support.update(cells)

    def rank(index):
        cells = covers[index]
        day, payload = trips[index]
        fixes = {tuple(fix) for path in _paths(payload) for fix in path}
        precise = sum(detail[fix] for fix in fixes) / max(1, len(fixes))
        nearby = sum(support[cell] for cell in cells) / max(1, len(cells))
        return -precise, -nearby, -len(cells), day, payload

    return [trips[index] for index in sorted(range(len(trips)), key=rank)]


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
    direct = edge_key(a, b)
    best = ()
    if votes[direct] > weight:
        weight, best = votes[direct], (direct,)
    for middle in sorted(neighbors.get(a, set()) & neighbors.get(b, set())):
        first, second = edge_key(a, middle), edge_key(middle, b)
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
            if min(votes[edge_key(a, middle)], votes[edge_key(middle, b)]) > votes[ax, ay, bx, by]:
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
            pieces = tuple(edge_key(x, y) for x, y in pairwise(points[left : right + 1]) if x != y)
        elif start != end:
            pieces = (edge_key(start, end),)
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


def _align_trip(network, payload):
    edges = set()
    for path in _paths(payload):
        points = [point for point, _ in groupby(_position(tuple(fix)) for fix in path)]
        edges.update(network.align(points))
    return edges


def compile_edges(trips):
    """Zarovná jízdy po jedné a započítá každou spojnici nejvýš jednou na jízdu."""
    network = RouteNetwork()
    ordered = _order_trips(trips)
    for _, payload in ordered:
        network.add(_align_trip(network, payload))

    # Dříve zpracované cesty znovu porovnáme s celou už potvrzenou sítí.
    # Ve druhém průchodu se síť už nemění. Stejnou geometrii lze znovu
    # použít i jiný den, ale průjezd je nutné započítat pokaždé.
    @lru_cache(maxsize=32)
    def aligned(payload):
        return _align_trip(network, payload)

    recorded = []
    votes = Counter()
    for day, payload in ordered:
        edges = aligned(payload)
        votes.update(edges)
        recorded.append((day, _pack(edges)))
    aligned.cache_clear()
    _, alternatives = _connections(votes)
    if alternatives:
        adjusted = []
        votes = Counter()
        for day, payload in recorded:
            edges = {
                piece for edge in _unpack(payload) for piece in alternatives.get(edge, (edge,))
            }
            votes.update(edges)
            adjusted.append((day, _pack(edges)))
        recorded = adjusted
    for _ in range(2):
        adjusted, votes = _project_trips(recorded, votes)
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
