// Časy měření jsou v UTC. Převod na místní čas patří až do popisků.
export const MAX_GAP = 45_000;
export const MAX_REPLAY_GAP = 300_000;
const MAX_ESTIMATE_SPEED = 234;
const SYNC = 5_000;
const MAX_OFFSET = 50;
const MAX_CONFLICT_ACCURACY = 15;
// Jediná stupnice pro mapu, graf i legendu. Mimo rozsah se omezí jen barva.
export const DEFAULT_SPEED_MAX = 180;
export const speedStops = [
  [1, "#549cff"],
  [30, "#21d9ef"],
  [60, "#43e688"],
  [90, "#dce94a"],
  [120, "#ffbd37"],
  [150, "#ff783f"],
  [180, "#ff385c"],
];
export const speedMinimum = (maximum) => (maximum > 1 ? 1 : 0);
export function speedRatio(v, maximum = DEFAULT_SPEED_MAX) {
  const minimum = speedMinimum(maximum);
  return (v - minimum) / (maximum - minimum);
}
export function scaledSpeedStops(maximum) {
  if (maximum === DEFAULT_SPEED_MAX) return speedStops;
  const minimum = speedMinimum(maximum);
  return speedStops.map(([value, color]) => [
    minimum + speedRatio(value) * (maximum - minimum),
    color,
  ]);
}
export function speedColor(v, maximum = DEFAULT_SPEED_MAX) {
  if (maximum !== DEFAULT_SPEED_MAX) v = 1 + speedRatio(v, maximum) * (DEFAULT_SPEED_MAX - 1);
  if (v <= 1) return speedStops[0][1];
  for (let i = 1; i < speedStops.length; i++) {
    const [max, b] = speedStops[i];
    if (v > max) continue;
    const [min, a] = speedStops[i - 1];
    const f = (v - min) / (max - min);
    return (
      "#" +
      [1, 3, 5]
        .map((k) => {
          const start = parseInt(a.slice(k, k + 2), 16),
            end = parseInt(b.slice(k, k + 2), 16);
          return Math.round(start + (end - start) * f)
            .toString(16)
            .padStart(2, "0");
        })
        .join("")
    );
  }
  return speedStops.at(-1)[1];
}

export const OVER_LIMIT_COLOR = "#ff3057";
export const sampleColor = (v, limit, maximum) =>
  limit != null && v > limit ? OVER_LIMIT_COLOR : speedColor(v, maximum);

export function speedScaleMaximum(scale, peak) {
  const maximum = scale?.mode === "dynamic" ? peak : scale?.maximum;
  return Number.isFinite(maximum) && maximum > 0 ? maximum : DEFAULT_SPEED_MAX;
}

export function measuredPeak(samples) {
  let peak;
  for (const { v } of samples) {
    if (Number.isFinite(v) && v >= 0) peak = Math.max(peak ?? v, v);
  }
  return peak;
}

// Stejný okamžik překročení v grafu i na mapě. Voláme pouze mezi vzorky
// z opačných stran hranice, takže rychlosti nemohou být stejné.
const crossingFraction = (from, to, limit) => (limit - from.v) / (to.v - from.v);

// V jednom souvislém bloku měření zachováme i rychlosti bez souřadnic.
export function overLimitRuns(group, limit) {
  const runs = [];
  let run;
  for (let i = 0; i < group.length; i++) {
    const current = group[i],
      previous = group[i - 1],
      above = current.v > limit,
      wasAbove = previous?.v > limit;
    if (!above && !wasAbove) continue;
    if (!wasAbove) {
      run = [];
      runs.push(run);
    }
    if (previous && wasAbove !== above) {
      const f = crossingFraction(previous, current, limit);
      run.push({ time: previous.time + f * (current.time - previous.time), v: limit });
    }
    if (above) run.push(current);
  }
  return runs;
}

// Vzdálenost podél lomené čáry, nikoli přímá spojnice přes zatáčky.
// Stejný podíl používá barvení, pohyb po grafu i výběr na mapě.
function pathFractions(points) {
  const scale = Math.cos((points[0][0] * Math.PI) / 180);
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = points[i - 1],
      [c, d] = points[i];
    lengths.push(lengths.at(-1) + Math.hypot(c - a, (d - b) * scale));
  }
  const total = lengths.at(-1);
  return lengths.map((n, i) => (total ? n / total : i / (points.length - 1)));
}

function speedLine(points, from, to) {
  return {
    points,
    fractions: pathFractions(points),
    from,
    to,
  };
}

function pathPosition({ points, fractions }, fraction) {
  let i = 1;
  // V samotném vrcholu už vozidlo míří po následujícím úseku.
  while (i < points.length - 1 && fractions[i] <= fraction) i++;
  // Projekce krajního bodu může být totožná s vrcholem lomené čáry.
  while (i > 1 && fractions[i] === fractions[i - 1]) i--;
  const span = fractions[i] - fractions[i - 1];
  const a = points[i - 1],
    b = points[i];
  const part = span ? (fraction - fractions[i - 1]) / span : 0;
  const { meters, angle } = displacement(a, b);
  return { point: between(a, b, part), heading: meters > 0 ? angle : undefined };
}

function between(a, b, fraction) {
  const longitudeDelta = ((b[1] - a[1] + 540) % 360) - 180;
  const longitude = a[1] + longitudeDelta * fraction;
  return [
    a[0] + (b[0] - a[0]) * fraction,
    longitude > 180 ? longitude - 360 : longitude < -180 ? longitude + 360 : longitude,
  ];
}

// Úseky z již spárovaných měření. Hranice řežeme na původní lomené
// čáře a ponecháme její časové podíly pro výběr bodu na zvětšené mapě.
export function speedSections(lines, samples, limit) {
  const clipped = [],
    covered = new Set();
  let count = 0,
    last;
  for (const line of lines) {
    const { points, fractions, from, to } = line;
    const above = from.v > limit,
      endsAbove = to.v > limit;
    if (!above && !endsAbove) continue;
    // Dva shodné souřadnicové záznamy samy o sobě neurčují trasu.
    if (!points.some(([lat, lon]) => lat !== points[0][0] || lon !== points[0][1])) continue;
    if (!above || from !== last) count++;
    last = endsAbove ? to : null;
    if (above) covered.add(from.time);
    if (endsAbove) covered.add(to.time);
    if (above && endsAbove) {
      clipped.push(line);
      continue;
    }

    const f = crossingFraction(from, to, limit);
    // Při rovnosti je hranice v původním vrcholu, včetně konců měření.
    let i = 1;
    while (i < fractions.length - 1 && fractions[i] < f) i++;
    const span = fractions[i] - fractions[i - 1];
    const part = span ? (f - fractions[i - 1]) / span : 0;
    const crossing = points[i - 1].map((p, k) => p + (points[i][k] - p) * part);
    const cut = (values, at) =>
      above ? [...values.slice(0, i), at] : [at, ...values.slice(f === fractions[i] ? i + 1 : i)];
    clipped.push({ ...line, points: cut(points, crossing), fractions: cut(fractions, f) });
  }
  // Samotný vzorek s dobrou polohou je bod. Nelze z něj odvodit délku úseku.
  // Společné měření na konci a začátku částí se započítá pouze jednou.
  const isolated = [];
  for (const s of samples) {
    if (!s.interpolated && s.mapPoint && s.v > limit && !covered.has(s.time)) {
      isolated.push(s);
      covered.add(s.time);
    }
  }
  return { lines: clipped, count, isolated };
}

// Pouze pro prohlížení záznamu. Souhrny a živá data zůstávají beze změny.
export function timeline(samples, lines) {
  const byEnd = new Map(lines.map((line) => [line.to, line]));
  const result = [];
  for (const s of samples) {
    const prev = result.at(-1);
    const dt = s.time - prev?.time;
    if (dt > 1000 && dt <= MAX_GAP) {
      const line = byEnd.get(s);
      for (let time = (Math.floor(prev.time / 1000) + 1) * 1000; time < s.time; time += 1000) {
        const f = (time - prev.time) / dt;
        const item = { time, v: prev.v + (s.v - prev.v) * f, interpolated: true };
        if (line?.from === prev) {
          const location = pathPosition(line, f);
          item.mapPoint = location.point;
          item.heading = location.heading ?? prev.heading;
        }
        result.push(item);
      }
    }
    result.push(s);
  }
  return result;
}

// Při společném čase konce a začátku patří poloha i rychlost už nové části.
function lastAtOrBefore(rows, time) {
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].time <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export function sampleAt(samples, time) {
  const index = lastAtOrBefore(samples, time);
  const a = samples[index],
    b = samples[index + 1];
  const nearest = !b || (a && time - a.time <= b.time - time) ? a : b;
  return nearest && Math.abs(nearest.time - time) <= 1000 ? nearest : null;
}

export function speedGapAt(samples, time) {
  const index = lastAtOrBefore(samples, time);
  const before = samples[index],
    after = samples[index + 1];
  if (!before || !after || time === before.time ||
      (!after.breakBefore && after.time - before.time <= MAX_GAP)) return null;
  return { before, after };
}

function interpolatedSpeedAt(samples, time) {
  const index = lastAtOrBefore(samples, time);
  const before = samples[index],
    after = samples[index + 1];
  if (!before || !after) return sampleAt(samples, time)?.v;
  if (before.time === time) return before.v;
  const elapsed = after.time - before.time;
  if (after.breakBefore || elapsed > MAX_GAP) return undefined;
  const fraction = (time - before.time) / elapsed;
  return before.v + (after.v - before.v) * fraction;
}

export function playbackSampleAt(positions, samples, time, estimates = [], keepLast = false) {
  const index = lastAtOrBefore(positions, time);
  const location = positionOnTrack(positions, time, index);
  const measured = interpolatedSpeedAt(samples, time);
  const span = estimateAt(estimates, time);
  const sample = span?.conflict ? samples[lastAtOrBefore(samples, time)] : undefined;
  const exact = sample?.time === time && !sample.interpolated;
  const estimate = measured == null || (span?.conflict && !exact) ? span : null;
  const previous = positions[index];
  const next = positions[index + 1];
  const last = keepLast && !location && previous && next && !next.breakBefore ? previous : null;
  return {
    time,
    v: estimate ? estimate.v : measured,
    mapPoint: location?.point ?? last?.point,
    heading: location?.heading ?? last?.heading,
    interpolated: true,
    ...(Number.isFinite(estimate?.v) ? { speedEstimate: true } : {}),
    ...(last ? { lastPositionTime: last.time } : {}),
  };
}

export function estimateAt(estimates, time) {
  let lo = 0, hi = estimates.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (estimates[mid].start <= time) lo = mid + 1;
    else hi = mid;
  }
  const span = estimates[lo - 1];
  return span && (time < span.end || (!span.conflict && time === span.end)) ? span : null;
}

export function tripsFrom(records) {
  return records
    .filter((t) => t.completed === true)
    .map((t) => ({ ...t, start: Date.parse(t.trip_start), end: Date.parse(t.trip_end) }))
    .filter((t) => Number.isFinite(t.start) && Number.isFinite(t.end) && t.end > t.start)
    .sort((a, b) => b.start - a.start);
}

// Čítače jsou kumulativní a dorazí i se zpožděním. Odečteme poslední
// platnou hodnotu před odjezdem, nikdy první vzorek zprostředka jízdy.
function counter(rows, field, clock, start, end, lower, initial) {
  const values = new Map();
  for (const row of rows) {
    if (row.state === "unavailable") continue;
    const value = row.attributes?.[field];
    if (!Number.isFinite(value) || value < 0) continue;
    const time = Date.parse(row.attributes[clock]);
    if (time >= lower && time <= end) values.set(time, value);
  }
  let base = initial,
    last,
    when;
  for (const [time, value] of [...values].sort((a, b) => a[0] - b[0])) {
    if (time <= start) {
      if (initial == null) base = value;
      continue;
    }
    // Po resetu čítače není možné dopočítat celou cestu.
    if (base == null || value < (last ?? base)) return null;
    last = value;
    when = time;
  }
  return last > base ? { delta: Math.round((last - base) * 10000) / 10000, time: when } : null;
}

export function tripDistanceCounter(rows, start, end, trip, previousEnd) {
  const lower = Number.isFinite(previousEnd) ? previousEnd : -Infinity;
  const odo = trip?.start_odometer_km;
  const distance = counter(
    rows,
    "odometer_km",
    "odometer_time",
    start,
    end,
    lower,
    Number.isFinite(odo) && odo >= 0 ? odo : null,
  );
  // Nekombinovat nevyplněný počáteční tachometr (např. nulu) se stavem celého vozu.
  const possibleKm = 1 + (350 * (end - start)) / 3600000;
  return distance?.delta <= possibleKm ? distance : null;
}

export function liveFuel(
  rows,
  start,
  end,
  trip,
  previousEnd,
  vehicleAverage,
  distance = tripDistanceCounter(rows, start, end, trip, previousEnd),
) {
  const lower = Number.isFinite(previousEnd) ? previousEnd : -Infinity;
  const fuel = counter(rows, "fuel_total_l", "fuel_time", start, end, lower, null);
  const reported = trip?.trip_distance;
  const measuredKm = distance?.delta ?? 0;
  const km = Math.max(measuredKm, Number.isFinite(reported) ? reported : 0);
  // Při zpoždění jednoho z čítačů nepoužívat rozdílné úseky pro výpočet průměru.
  if (fuel && end - fuel.time <= 120000) {
    const aligned = measuredKm > 0 && Math.abs(distance.time - fuel.time) <= 30000;
    return {
      litres: fuel.delta,
      average: aligned ? (100 * fuel.delta) / measuredKm : null,
      source: "counter",
      time: fuel.time,
    };
  }
  const average = trip?.trip_consumption;
  if (km > 0 && Number.isFinite(average) && average > 0) {
    const calculated =
      km === reported && Number.isFinite(trip.trip_fuel_used) && trip.trip_fuel_used > 0;
    return {
      litres: calculated ? trip.trip_fuel_used : (km * average) / 100,
      average,
      source: "trip",
    };
  }
  if (km > 0 && Number.isFinite(vehicleAverage) && vehicleAverage > 0) {
    return { litres: (km * vehicleAverage) / 100, average: vehicleAverage, source: "estimate" };
  }
  return null;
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

// Na mapě je sever nahoře. Použijeme nejkratší rozdíl zeměpisných délek.
function displacement(a, b) {
  const east = (((b[1] - a[1] + 540) % 360) - 180) * Math.cos(((a[0] + b[0]) * Math.PI) / 360);
  const north = b[0] - a[0];
  return {
    meters: Math.hypot(east, north) * 111320,
    angle: ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360,
  };
}

function course(a, b) {
  if (!a || !b || b.time - a.time > MAX_GAP || a.accuracy > MAX_OFFSET || b.accuracy > MAX_OFFSET)
    return undefined;
  const { meters, angle } = displacement(a.point, b.point);
  const uncertainty = Math.min(8, Math.max(a.accuracy ?? 0, b.accuracy ?? 0) / 2);
  return meters >= Math.max(3, uncertainty) ? angle : undefined;
}

export function canReplaySegment(from, to) {
  if (!from || !to || to.breakBefore || from.accuracy > MAX_OFFSET || to.accuracy > MAX_OFFSET)
    return false;
  const elapsed = to.time - from.time;
  return elapsed > 0 && (elapsed <= MAX_GAP || !!from.path);
}

function positionOnTrack(positions, time, index) {
  const a = positions[index],
    b = positions[index + 1];
  if (!a) return null;
  if (canReplaySegment(a, b)) {
    const fraction = (time - a.time) / (b.time - a.time);
    if (a.path) {
      const along = pathPosition(a.path, fraction);
      return { point: along.point, heading: along.heading ?? a.heading };
    }
    return { point: between(a.point, b.point, fraction), heading: course(a, b) ?? a.heading };
  }
  if (time !== a.time) return null;
  const previous = positions[index - 1];
  const reached = previous?.path ? pathPosition(previous.path, 1).heading : course(previous, a);
  return { point: a.point, heading: a.breakBefore ? a.heading : reached ?? a.heading };
}

export function positionAt(positions, time) {
  return positionOnTrack(positions, time, lastAtOrBefore(positions, time));
}

export function measurements(states, trip) {
  const within = (t) => t >= trip.start && t <= trip.end;
  const speeds = new Map(),
    gps = new Map(),
    headings = new Map(),
    legacy = new Map();
  let lastLegacy = "";
  for (const row of states) {
    if (["unavailable", "unknown"].includes(row.state)) continue;
    const a = row.attributes ?? {};
    const time = Date.parse(a.position_time),
      v = a.speed_kmh;
    const point = gpsPoint(a);
    if (within(time) && point) gps.set(time, { time, point, accuracy: a.gps_accuracy });
    const headingTime = Date.parse(a.heading_time);
    if (within(headingTime) && Number.isFinite(a.heading) && a.heading >= 0 && a.heading <= 360)
      headings.set(headingTime, a.heading % 360);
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
  const directions = [...headings].sort(([a], [b]) => a - b);
  let nearest = 0;
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    while (
      nearest + 1 < directions.length &&
      Math.abs(directions[nearest + 1][0] - p.time) < Math.abs(directions[nearest][0] - p.time)
    )
      nearest++;
    const direction = directions[nearest];
    if (p.accuracy > MAX_OFFSET) continue;
    if (direction && Math.abs(direction[0] - p.time) <= 2000) p.heading = direction[1];
    else p.heading = course(positions[i - 1], p) ?? course(p, positions[i + 1]);
  }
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
      if (p.heading != null) s.heading = p.heading;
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
      lines.push(speedLine(current.segment.slice(prev.index, current.index + 1), prev.sample, s));
    }
    prev = { ...current, time: s.time, sample: s };
  }
  return { segments, route: positions.map((p) => p.point), lines };
}

// Prostorový index používá stejná trasa pro barvení rychlosti i pro přehrávání.
export function routeMatcher(route) {
  if (route.length < 2) return () => undefined;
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
  return (point, previous, maximumAdvance = null) => {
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
          const t = Math.max(
            0,
            Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)),
          );
          const offset = Math.hypot(px - ax - t * dx, py - ay - t * dy);
          const d = distance[i - 1] + (distance[i] - distance[i - 1]) * t;
          if (offset > MAX_OFFSET) continue;
          if (
            maximumAdvance != null &&
            previous &&
            (d < previous.d || d - previous.d > maximumAdvance)
          )
            continue;
          const penalty = previous ? Math.min(20, Math.abs(d - previous.d) * 0.01) : 0;
          if (offset + penalty >= score) continue;
          score = offset + penalty;
          best = { i, d, point: route[i - 1].map((p, j) => p + t * (route[i][j] - p)) };
        }
      }
    return best;
  };
}

function routeSlice(route, from, to) {
  return [from.point, ...route.slice(from.i, to.i), to.point];
}

export function matchReplay(route, positions, snap = routeMatcher(route), maxGap = MAX_GAP) {
  const result = positions.map((p) => ({ ...p }));
  let anchor;
  for (let i = 1; i < positions.length; i++) {
    const from = positions[i - 1],
      to = positions[i];
    const elapsed = to.time - from.time;
    if (elapsed <= 0 || elapsed > maxGap || from.accuracy > MAX_OFFSET || to.accuracy > MAX_OFFSET) {
      anchor = undefined;
      continue;
    }
    const start = anchor ?? snap(from.point);
    const { meters } = displacement(from.point, to.point);
    // Odmítneme velký skok po trase, třeba na další průjezd stejným místem na smyčce.
    const advance = Math.min(20 + (elapsed / 1000) * 65, 20 + meters * 2);
    const end = start && snap(to.point, start, advance);
    if (start && end) {
      const points = routeSlice(route, start, end);
      result[i - 1].point = start.point;
      result[i].point = end.point;
      if (end.d > start.d) {
        result[i - 1].path = { points, fractions: pathFractions(points), meters: end.d - start.d };
      }
    }
    anchor = end;
  }
  return result;
}

export function speedGaps(samples) {
  const gaps = [];
  let previous;
  for (const sample of samples) {
    if (sample.interpolated) continue;
    if (previous && !sample.breakBefore && sample.time - previous.time > MAX_GAP)
      gaps.push([previous.time, sample.time]);
    previous = sample;
  }
  return gaps;
}

// Průměrná rychlost mezi dvěma časovanými polohami. Zobrazíme ji jen uvnitř
// mezery v měření, která má známou rychlost na obou koncích.
export function estimateSpeedGaps(positions, gaps) {
  if (!gaps.length) return [];
  const spans = [];
  let nextGap = 0;
  for (let i = 1; i < positions.length; i++) {
    const a = positions[i - 1], b = positions[i];
    while (nextGap < gaps.length && gaps[nextGap][1] <= a.time) nextGap++;
    if (nextGap >= gaps.length) break;
    if (gaps[nextGap][0] >= b.time || !canReplaySegment(a, b)) continue;
    const meters = a.path?.meters ?? displacement(a.point, b.point).meters;
    const noise = Math.max(3, (Math.max(a.accuracy ?? 0, b.accuracy ?? 0)) / 2);
    const v = meters > noise ? 3600 * meters / (b.time - a.time) : 0;
    if (v > MAX_ESTIMATE_SPEED) continue;
    for (let j = nextGap; j < gaps.length && gaps[j][0] < b.time; j++) {
      const start = Math.max(a.time, gaps[j][0]);
      const end = Math.min(b.time, gaps[j][1]);
      if (end <= start) continue;
      const speed = Math.round(v * 10) / 10;
      const last = spans.at(-1);
      if (last && last.end === start && last.v === speed) last.end = end;
      else spans.push({ start, end, v: speed });
    }
  }
  return spans;
}

// Průměr měření za přesně stejný interval jako posun GPS. Dlouhou mezeru
// mezi měřeními necháme původnímu výpočtu odhadů.
function meanSpeed(samples, start, end) {
  const index = lastAtOrBefore(samples, start);
  if (index < 0 || end > samples.at(-1).time) return undefined;
  let time = start, integral = 0;
  for (let i = index + 1; time < end; i++) {
    const from = samples[i - 1], to = samples[i];
    const length = to.time - from.time;
    if (to.breakBefore || length > MAX_GAP) return undefined;
    const next = Math.min(end, to.time);
    const middle = (time + (next - time) / 2 - from.time) / length;
    integral += (from.v + (to.v - from.v) * middle) * (next - time);
    time = next;
  }
  return integral / (end - start);
}

export function gpsSpeedConflicts(positions, samples, lines) {
  if (samples.length < 2) return [];
  const legs = [];
  for (let i = 1; i < positions.length; i++) {
    const from = positions[i - 1], to = positions[i];
    const start = from.time, end = to.time, elapsed = end - start;
    const accuracy = from.accuracy + to.accuracy;
    if (!canReplaySegment(from, to) || elapsed > MAX_GAP ||
        !Number.isFinite(from.accuracy) || !Number.isFinite(to.accuracy) ||
        Math.min(from.accuracy, to.accuracy) < 0 ||
        Math.max(from.accuracy, to.accuracy) > MAX_CONFLICT_ACCURACY) continue;
    const meters = from.path?.meters ?? displacement(from.point, to.point).meters;
    if (meters <= Math.max(3, accuracy)) continue;
    const gps = (3600 * meters) / elapsed;
    const measured = meanSpeed(samples, start, end);
    const tolerance = Math.max(15, 0.3 * Math.max(gps, measured)) + (3600 * accuracy) / elapsed;
    legs.push({ start, end, gps, conflict: Math.abs(gps - measured) > tolerance });
  }
  const colored = lines.filter((line) => !line.gpsOnly);
  let nextLine = 0;
  return legs.flatMap(({ start, end, gps, conflict }, index) => {
    if (!conflict) return [];
    // Osamocený skok GPS nepotvrdí rychlost. Podobný posun musí být vidět
    // i na sousedním úseku se stejně kvalitní polohou.
    const corroborates = (leg) => leg && (leg.start === end || leg.end === start) &&
      leg.gps <= MAX_ESTIMATE_SPEED &&
      Math.abs(leg.gps - gps) <= Math.max(15, 0.3 * gps);
    const neighbors = [legs[index - 1], legs[index + 1]].filter(corroborates);
    const credible = gps <= MAX_ESTIMATE_SPEED && neighbors.length > 0;
    while (colored[nextLine]?.to.gpsTime <= start) nextLine++;
    // Pokud už máme věrohodně spárovanou čáru, vyřadíme ji jen při
    // přetrvávajícím rozporu. Jeden sporný GPS bod ji nesmí zrušit.
    if (colored[nextLine]?.from.gpsTime < end &&
        !(credible && neighbors.some((leg) => leg.conflict))) return [];
    return [{ start, end, conflict, ...(credible ? { v: Math.round(gps * 10) / 10 } : {}) }];
  });
}

export function linesWithReliableSpeed(lines, conflicts) {
  if (!conflicts.length) return lines;
  let index = 0;
  return lines.filter(({ from, to }) => {
    while (conflicts[index]?.end <= from.gpsTime) index++;
    return !(conflicts[index]?.start < to.gpsTime);
  });
}

// Čáru kreslíme přímo po geometrii Mojio pouze z naměřených rychlostí.
export function matchRoute(route, samples, snap = routeMatcher(route)) {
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
    const forward = route[curr.i].every((coord, i) => Math.abs(coord - curr.point[i]) < 1e-10)
      ? route[curr.i + 1]
      : route[curr.i];
    const tangent = forward && displacement(curr.point, forward);
    sample.heading =
      tangent?.meters > 0 ? tangent.angle : displacement(route[curr.i - 1], route[curr.i]).angle;
    const gpsElapsed = prev && sample.gpsTime - prev.gpsTime;
    const metersPerMs = prev && (Math.max(prev.v, sample.v) + 45) / 3600;
    if (
      prev &&
      dt > 0 &&
      gpsElapsed > 0 &&
      gpsElapsed <= MAX_GAP &&
      curr.d > prev.d &&
      curr.d - prev.d <= 50 + gpsElapsed * metersPerMs
    ) {
      const line = speedLine(routeSlice(route, prev, curr), prev.sample, sample);
      if (curr.d - prev.d > 50 + dt * metersPerMs) line.gpsOnly = true;
      lines.push(line);
    }
    prev = { ...curr, time: sample.time, v: sample.v, gpsTime: sample.gpsTime, sample };
  }
  return lines;
}
