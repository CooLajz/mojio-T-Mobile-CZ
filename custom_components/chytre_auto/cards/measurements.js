// Časy měření jsou v UTC. Převod na místní čas patří až do popisků.
export const MAX_GAP = 45_000;
const SYNC = 5_000;
const MAX_OFFSET = 50;
export const colors = ["#2fe5d3", "#70ed7a", "#ffcb54", "#ff766c"];
export const speedColor = (v) => colors[v < 30 ? 0 : v < 60 ? 1 : v < 90 ? 2 : 3];

export function tripsFrom(records) {
  return records
    .filter((t) => t.completed === true)
    .map((t) => ({ ...t, start: Date.parse(t.trip_start), end: Date.parse(t.trip_end) }))
    .filter((t) => Number.isFinite(t.start) && Number.isFinite(t.end) && t.end > t.start)
    .sort((a, b) => b.start - a.start);
}

export function economy(trips, minKm, count) {
  return trips
    .filter(
      (t) =>
        Number.isFinite(t.trip_distance) &&
        t.trip_distance > minKm &&
        Number.isFinite(t.trip_consumption) &&
        t.trip_consumption >= 0,
    )
    .slice(0, count)
    .reverse();
}

export function decodeRoute(encoded) {
  // Google encoded polyline, 5 desetinných míst.
  if (!encoded || typeof encoded !== "string" || encoded.length > 1000000) return [];
  let pos = 0,
    lat = 0,
    lon = 0;
  function delta() {
    let n = 0;
    for (let shift = 0; shift <= 25 && pos < encoded.length; shift += 5) {
      const c = encoded.charCodeAt(pos++) - 63;
      if (c < 0 || c > 63) return NaN;
      n |= (c & 31) << shift;
      if (c < 32) return n & 1 ? ~(n >> 1) : n >> 1;
    }
    return NaN;
  }
  const route = [];
  while (pos < encoded.length) {
    lat += delta();
    lon += delta();
    if (!(Math.abs(lat) <= 8505112 && Math.abs(lon) <= 18000000)) return [];
    route.push([lat / 1e5, lon / 1e5]);
  }
  return route;
}

export function gpsPoint({ latitude: lat, longitude: lon } = {}) {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 85.05112 ||
    Math.abs(lon) > 180 ||
    (lat === 0 && lon === 0)
  )
    return null;
  return [lat, lon];
}

export function measurements(states, trip) {
  const within = (t) => t >= trip.start && t <= trip.end;
  const speeds = new Map(),
    gps = new Map(),
    legacy = new Map();
  let lastLegacy = "";
  for (const row of states) {
    if (["unavailable", "unknown"].includes(row.state)) continue;
    const a = row.attributes ?? {};
    const time = Date.parse(a.position_time),
      v = a.speed_kmh;
    const point = gpsPoint(a);
    if (within(time) && point) gps.set(time, { time, point, accuracy: a.gps_accuracy });
    if (!Number.isFinite(v) || v < 0) continue;
    const measured = Date.parse(a.speed_time);
    if (within(measured)) {
      speeds.set(measured, { time: measured, v });
    } else if (!("speed_time" in a) && within(time)) {
      // Starší integrace: čas zápisu HA je pouze orientační, nepoužít k obarvení.
      const recorded = Date.parse(row.last_updated);
      const key = time + "/" + v;
      if (key !== lastLegacy && within(recorded)) legacy.set(recorded, { time: recorded, v });
      lastLegacy = key;
    }
  }
  const order = (a, b) => a.time - b.time;
  const samples = [...speeds.values()].sort(order);
  const positions = [...gps.values()].sort(order);
  let i = 0;
  for (const s of samples) {
    while (
      i + 1 < positions.length &&
      Math.abs(positions[i + 1].time - s.time) < Math.abs(positions[i].time - s.time)
    )
      i++;
    const p = positions[i];
    if (p && Math.abs(p.time - s.time) <= SYNC && !(p.accuracy > MAX_OFFSET)) {
      s.point = p.point;
      s.gpsTime = p.time;
    }
  }
  return {
    samples: samples.length ? samples : [...legacy.values()].sort(order),
    approximate: !samples.length && legacy.size > 0,
    positions,
  };
}

// Při kreslení přímo z historie známe pořadí GPS bodů i na cestě tam a zpět.
// Oddělené úseky nesmí spojit barva rychlosti ani šedá linie.
export function recordedRoute(positions, samples) {
  const segments = [],
    lines = [],
    byTime = new Map();
  let prev;
  for (const p of positions) {
    if (!prev || p.time - prev.time > MAX_GAP) segments.push([]);
    const segment = segments.at(-1);
    byTime.set(p.time, { segment, index: segment.length });
    segment.push(p.point);
    prev = p;
  }
  prev = null;
  for (const s of samples) {
    const current = byTime.get(s.gpsTime);
    if (!current) {
      prev = null;
      continue;
    }
    s.mapPoint = s.point;
    if (
      prev &&
      s.time - prev.time <= MAX_GAP &&
      prev.segment === current.segment &&
      prev.index < current.index
    ) {
      lines.push({
        points: current.segment.slice(prev.index, current.index + 1),
        color: speedColor((prev.v + s.v) / 2),
      });
    }
    prev = { ...current, time: s.time, v: s.v };
  }
  return { segments, route: positions.map((p) => p.point), lines };
}

// Promítnutí GPS na nejbližší úsek, s kontrolou vzdálenosti i u smyček.
// Čáru kreslíme přímo po geometrii Mojio. Přes mezeru v datech neodhadujeme rychlost.
export function matchRoute(route, samples) {
  if (route.length < 2) return [];
  const scale = 111320 * Math.cos((route[0][0] * Math.PI) / 180);
  const xy = ([lat, lon]) => [(lon - route[0][1]) * scale, (lat - route[0][0]) * 111320];
  const points = route.map(xy);
  const distance = [0];
  const cells = new Map();
  // Index poblíž bodu omezuje práci u dlouhých cest.
  const cell = (n) => Math.floor(n / 150);
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1],
      [xx, yy] = points[i];
    const length = Math.hypot(xx - x, yy - y);
    distance.push(distance[i - 1] + length);
    if (length === 0 || length > 5000) continue;
    const steps = Math.ceil(length / 90);
    let last;
    for (let j = 0; j <= steps; j++) {
      const k = cell(x + ((xx - x) * j) / steps) + "," + cell(y + ((yy - y) * j) / steps);
      if (last === k) continue;
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(i);
      last = k;
    }
  }
  const snap = (point, previous) => {
    const [px, py] = xy(point);
    let best,
      score = Infinity;
    for (let x = cell(px) - 1; x <= cell(px) + 1; x++)
      for (let y = cell(py) - 1; y <= cell(py) + 1; y++) {
        for (const i of cells.get(x + "," + y) ?? []) {
          const [ax, ay] = points[i - 1],
            [bx, by] = points[i];
          const dx = bx - ax,
            dy = by - ay;
          const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
          const offset = Math.hypot(px - ax - t * dx, py - ay - t * dy);
          const d = distance[i - 1] + (distance[i] - distance[i - 1]) * t;
          if (offset > MAX_OFFSET) continue;
          const penalty = previous ? Math.min(20, Math.abs(d - previous.d) * 0.01) : 0;
          if (offset + penalty >= score) continue;
          score = offset + penalty;
          best = { i, d, point: route[i - 1].map((p, j) => p + t * (route[i][j] - p)) };
        }
      }
    return best;
  };
  const lines = [];
  let prev;
  for (const sample of samples) {
    if (!sample.point) {
      prev = undefined;
      continue;
    }
    const dt = prev && sample.time - prev.time;
    if (dt > MAX_GAP) prev = undefined;
    const curr = snap(sample.point, prev);
    if (!curr) {
      prev = undefined;
      continue;
    }
    sample.mapPoint = curr.point;
    if (
      prev &&
      dt > 0 &&
      sample.gpsTime > prev.gpsTime &&
      curr.d > prev.d &&
      curr.d - prev.d <= 50 + ((dt / 1000) * (Math.max(prev.v, sample.v) + 45)) / 3.6
    ) {
      lines.push({
        points: [prev.point, ...route.slice(prev.i, curr.i), curr.point],
        color: speedColor((prev.v + sample.v) / 2),
      });
    }
    prev = { ...curr, time: sample.time, v: sample.v, gpsTime: sample.gpsTime };
  }
  return lines;
}
