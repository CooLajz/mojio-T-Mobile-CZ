"""Porovnávání celého průjezdu s dosud doloženými spojnicemi."""

from collections import Counter, defaultdict
from dataclasses import dataclass
from heapq import heappop, heappush
from itertools import pairwise
from math import cosh, hypot, pi

EARTH_METERS = 40_030_228.9
WORLD_UNITS = 100_000_000
MATCH_RADIUS = 21
_SEARCH_METERS = 45
_BUCKET = 120
_RAW_COST = 1.15
_SWITCH_COST = 2.2

type Point = tuple[int, int]
type Edge = tuple[int, int, int, int]


def edge_key(a: Point, b: Point) -> Edge:
    first, last = sorted((a, b))
    return (*first, *last)


def _local_scale(y):
    return EARTH_METERS / (WORLD_UNITS * cosh(pi * (1 - 2 * y / WORLD_UNITS)))


def _direction(a, b):
    return b[0] - a[0], b[1] - a[1]


def _difference(a, b):
    return hypot(*_direction(a, b))


@dataclass(slots=True)
class _Step:
    cost: float
    previous: Point | None
    bridge: tuple[Point, ...] = ()


class RouteNetwork:
    """Váže vzorky na souvislou cestu sítí dříve pozorovaných průjezdů."""

    def __init__(self):
        self.adjacent = defaultdict(set)
        self.buckets = defaultdict(set)
        self.counts = Counter()
        self.visits = Counter()

    def add(self, edges):
        self.counts.update(edges)
        visited = set()
        for ax, ay, bx, by in edges:
            a, b = (ax, ay), (bx, by)
            self.adjacent[a].add(b)
            self.adjacent[b].add(a)
            for x, y in (a, b):
                self.buckets[x // _BUCKET, y // _BUCKET].add((x, y))
                visited.add((x, y))
        self.visits.update(visited)

    def _candidates(self, point, motion):
        x, y = point
        scale = _local_scale(y)
        radius = MATCH_RADIUS / scale
        travel = hypot(*motion)
        found = []
        for ix in range(int((x - radius) // _BUCKET), int((x + radius) // _BUCKET) + 1):
            for iy in range(int((y - radius) // _BUCKET), int((y + radius) // _BUCKET) + 1):
                for candidate in self.buckets.get((ix, iy), ()):
                    distance = _difference(point, candidate)
                    if distance > radius:
                        continue
                    if travel and not any(
                        abs(dx * motion[0] + dy * motion[1]) >= 0.65 * travel * hypot(dx, dy)
                        for other in self.adjacent[candidate]
                        for dx, dy in (_direction(candidate, other),)
                    ):
                        continue
                    found.append((distance, candidate))
        return {
            p: (distance / radius) ** 2 + 0.3 / self.visits[p] for distance, p in sorted(found)[:6]
        }

    def _reachable(self, source, cache):
        if source in cache:
            return cache[source]
        cap = _SEARCH_METERS / _local_scale(source[1])
        costs = {source: 0.0}
        lengths = {source: 0.0}
        parents = {}
        frontier = [(0.0, source)]
        while frontier:
            cost, point = heappop(frontier)
            if cost != costs[point]:
                continue
            for other in self.adjacent[point]:
                span = _difference(point, other)
                total = lengths[point] + span
                weight = self.counts[edge_key(point, other)]
                candidate = cost + span * (1 + 0.35 / weight)
                if total <= cap and candidate < costs.get(other, float("inf")):
                    costs[other] = candidate
                    lengths[other] = total
                    parents[other] = point
                    heappush(frontier, (candidate, other))
        cache[source] = lengths, parents
        return lengths, parents

    @staticmethod
    def _bridge(previous, current, parents):
        chain = [current]
        while chain[-1] != previous:
            chain.append(parents[chain[-1]])
        return tuple(reversed(chain))

    def align(self, points):
        if len(points) < 2:
            return set()
        if not self.adjacent:
            return _edges_along(points)

        cache = {}
        first = self._candidates(points[0], _direction(points[0], points[1]))
        levels = [
            {None: _Step(_RAW_COST, None), **{p: _Step(cost, None) for p, cost in first.items()}}
        ]
        for index, (before, point) in enumerate(pairwise(points), 1):
            motion = _direction(before, point)
            scale = _local_scale(point[1])
            distance = hypot(*motion) * scale
            following = points[min(index + 1, len(points) - 1)]
            candidates = self._candidates(point, _direction(before, following))
            preceding = levels[-1]
            prev, leave = min(
                preceding.items(),
                key=lambda option: option[1].cost + (_SWITCH_COST if option[0] is not None else 0),
            )
            level = {
                None: _Step(
                    leave.cost + _RAW_COST + (_SWITCH_COST if prev is not None else 0), prev
                )
            }
            for target, error in candidates.items():
                choice = _Step(preceding[None].cost + _SWITCH_COST + error, None)
                for previous, state in preceding.items():
                    if previous is None:
                        continue
                    length, parents = self._reachable(previous, cache)
                    traveled = length.get(target)
                    if traveled is None or traveled * scale > distance + 22:
                        continue
                    dx, dy = _direction(previous, target)
                    if (dx * motion[0] + dy * motion[1]) * scale**2 < -12:
                        continue
                    cost = state.cost + error + abs(traveled * scale - distance) * 0.075
                    if cost < choice.cost:
                        choice = _Step(cost, previous, self._bridge(previous, target, parents))
                level[target] = choice
            levels.append(level)

        chosen = min(levels[-1], key=lambda option: levels[-1][option].cost)
        result = set()
        for index in range(len(points) - 1, 0, -1):
            state = levels[index][chosen]
            if state.bridge:
                result.update(_edges_along(state.bridge))
            else:
                start = state.previous or points[index - 1]
                end = chosen or points[index]
                # Přechod do společné stopy smí navazovat na směr zaznamenaného kroku.
                ux, uy = _direction(points[index - 1], points[index])
                vx, vy = _direction(start, end)
                length = hypot(ux, uy)
                scale = _local_scale(end[1])
                lateral = abs(ux * vy - uy * vx) * scale / length if length else 0
                if (state.previous is None and chosen is None) or (
                    hypot(vx, vy) * scale <= 25
                    and lateral <= 13
                    and (ux * vx + uy * vy) * scale**2 >= -12
                ):
                    result.update(_edges_along((start, end)))
            chosen = state.previous
        return result


def _edges_along(points):
    return {
        edge_key(a, b) for a, b in pairwise(points) if a != b and abs(a[0] - b[0]) < WORLD_UNITS / 2
    }
