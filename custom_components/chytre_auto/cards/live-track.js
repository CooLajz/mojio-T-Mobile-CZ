import {
  decodeRoute,
  liveFuel,
  tripDistanceCounter,
  recordedRoute,
  measurements,
  measuredPeak,
  MAX_GAP,
} from "./measurements.js";

export async function history(hass, entity, trip, live = false, since, current) {
  const data = await hass.callWS({
    type: "call_service",
    domain: "chytre_auto",
    service: "get_trip_history",
    service_data: {
      trip_start: trip.trip_start ?? new Date(trip.start).toISOString(),
      live,
      ...(!live ? { include_chapters: true } : {}),
      ...(!live && trip.trip_id ? { trip_id: trip.trip_id } : {}),
      ...(!live && !trip.polyline ? { include_polyline: true } : {}),
      ...(since ? { since: new Date(since).toISOString() } : {}),
    },
    target: { entity_id: entity },
    return_response: true,
  });
  if (current && !current()) return null;
  const response = data.response?.[entity];
  return {
    ...historyPart(response),
    parts: response.parts?.map((part) => ({ ...part, ...historyPart(part) })),
    chapters: response.chapters ?? [],
  };
}

function historyPart(response) {
  const rows = response?.samples;
  if (!Array.isArray(rows)) throw Error("Chybí odpověď archivu");
  const readings = rows.map(([time, speed, lat, lon, accuracy, fuel, km]) => {
    const iso = new Date(time).toISOString();
    return {
      attributes: {
        speed_kmh: speed,
        speed_time: iso,
        latitude: lat,
        longitude: lon,
        gps_accuracy: accuracy,
        position_time: iso,
        fuel_total_l: fuel,
        fuel_time: iso,
        odometer_km: km,
        odometer_time: iso,
      },
    };
  });
  for (const [time, heading] of response.headings ?? []) {
    readings.push({ attributes: { heading, heading_time: new Date(time).toISOString() } });
  }
  return { readings, polyline: response.polyline, writeError: response.write_error };
}

const connections = new WeakMap();

// Otevřené karty stejného vozu sdílejí historii, nové vzorky i dotaz na Mojio.
export function liveTrack(hass, entity, driving, owner, onChange, previous) {
  // Náhled má vlastní výběr a ovládání. Měření jsou pro stejný vůz společná.
  const key = hass.connection ?? hass;
  if (!connections.has(key)) connections.set(key, new Map());
  const tracks = connections.get(key);
  let track = tracks.get(entity);
  if (!track || track.driveSince !== driving.last_changed) {
    track = new LiveTrack(hass, entity, driving, previous);
    const current = track;
    track.remove = () => {
      if (tracks.get(entity) === current) tracks.delete(entity);
    };
    tracks.set(entity, track);
    track.open();
  }
  track.listeners.set(owner, onChange);
  return track;
}

// Staré body a rychlosti už zprávy s novějšími časy neovlivní.
// Pro párování podle času necháme na obou stranách hranice rezervu.
function rowTime(row) {
  const a = row?.attributes;
  return Math.max(
    ...[a?.speed_time, a?.position_time, a?.heading_time]
      .map((t) => Date.parse(t))
      .filter(Number.isFinite),
  );
}

// Krátkodobá data sdílená otevřenými kartami během současné jízdy.
export class LiveTrack {
  constructor(hass, entity, driving, previous) {
    this.hass = hass;
    this.entity = entity;
    this.driveSince = driving.last_changed;
    const start = Date.parse(this.driveSince);
    this.start = Number.isFinite(start) ? start : Date.now();
    this.listeners = new Map();
    this.revision = 0;
    this.generation = 0;
    this.rows = [];
    // Na otevřené kartě bývá poslední stav před rozjezdem k dispozici
    // ještě předtím, než ho archiv stihne zapsat.
    if (previous) this.rows.push(previous);
    this.route = [];
    this.lines = [];
    this.samples = [];
    this.positions = [];
    this.segments = [];
    this.base = [];
    this.partial = true;
    this.busy = true;
  }
  async open() {
    if (this.closed || this.suspended || this.opening) return;
    this.opening = true;
    const generation = this.generation;
    const { hass, entity } = this;
    const refresh = !this.partial;
    try {
      const result = await hass.callWS({
        type: "call_service",
        domain: "chytre_auto",
        service: "get_trips",
        service_data: { limit: 3, include_polyline: !refresh },
        target: { entity_id: entity },
        return_response: true,
      });
      if (generation !== this.generation) return;
      const page = result.response?.[entity];
      this.remoteError = !page || !!page.live_error || page.online === false;
      const trips = page?.trips ?? [];
      // Seznam je od nejnovější jízdy. Starší neuzavřený záznam po
      // dokončené jízdě nesmí připojit předchozí cestu k aktuální.
      const first = trips[0];
      const trip =
        trips.find((t) => t.active) ??
        (first?.completed === false && !first.trip_end ? first : null);
      const start = Date.parse(trip?.trip_start);
      if (Number.isFinite(start) && start <= Date.now() && (!refresh || this.start === start)) {
        this.start = start;
        this.trip = trip;
        if (!refresh) this.base = decodeRoute(trip.polyline);
        this.partial = false;
      }
      const previous = trips.find((t) => t.completed && Date.parse(t.trip_end) <= this.start);
      if (previous) this.previousEnd = Date.parse(previous.trip_end);
    } catch {
      if (generation !== this.generation) return;
      this.remoteError = true;
    }
    if (generation !== this.generation) return;
    this.opening = false;
    if (refresh && !this.historyError && this.savedStart === this.start) this.update(true);
    else await this.restore();
    if (generation === this.generation) this.schedule();
  }
  schedule(remaining) {
    clearTimeout(this.retry);
    // Pokud se čítač průběžně mění, není potřeba znovu načítat údaje jízdy přes REST.
    const wait = remaining ?? (this.partial ? (this.retried ? 120000 : 30000) : 60000);
    this.nextCheck = Date.now() + wait;
    this.retried = true;
    this.retry = setTimeout(() => {
      if (this.closed || this.suspended) return;
      if (!this.partial && this.fuel?.source === "counter" && Date.now() - this.fuel.time < 60000) {
        this.schedule();
      } else {
        this.open();
      }
    }, wait);
  }
  async restore(since) {
    if (this.closed || this.suspended) return;
    clearTimeout(this.historyRetry);
    const request = (this.restoreRequest = {});
    this.busy = true;
    const start = this.start;
    if (this.savedStart !== start || this.historyError || !(since > start)) since = undefined;
    try {
      const result = await history(
        this.hass,
        this.entity,
        { start },
        true,
        since,
        () => this.restoreRequest === request,
      );
      if (this.closed || this.restoreRequest !== request) return;
      const { readings, writeError } = result;
      const older = since
        ? this.saved.filter(
            ({ attributes: a }) => Date.parse(a.position_time ?? a.heading_time) < since,
          )
        : [];
      this.saved = [...older, ...readings];
      this.savedStart = start;
      this.historyError = !!writeError;
    } catch {
      if (this.closed || this.restoreRequest !== request) return;
      this.historyError = true;
    }
    if (this.historyError) {
      this.historyRetry = setTimeout(() => {
        if (!this.closed) this.restore();
      }, 30000);
    }
    this.busy = false;
    this.update(true);
  }
  measure(rows, end, state) {
    const cache = this.prefix;
    const time = rowTime(state);
    const a = state?.attributes;
    // Při opravě starého vzorku, změně odjezdu nebo odpovědi archivu
    // se znovu zpracuje celý záznam včetně opožděných dat.
    if (
      cache &&
      cache.saved === this.saved &&
      cache.start === this.start &&
      time < cache.cut + 3 * MAX_GAP &&
      ["position_time", "speed_time", "heading_time"].every(
        (k) => !a?.[k] || Date.parse(a[k]) > cache.cut + MAX_GAP,
      )
    ) {
      if (state && cache.tail.at(-1) !== state) cache.tail.push(state);
      const data = measurements(cache.tail, { start: this.start, end });
      return {
        positions: cache.positions.concat(data.positions.filter((p) => p.time >= cache.cut)),
        samples: cache.samples.concat(data.samples.filter((s) => s.time >= cache.cut)),
      };
    }
    const data = measurements(rows, { start: this.start, end });
    this.prefix = null;
    if (rows.length >= 256 && !data.approximate && Number.isFinite(time)) {
      const cut = Math.min(end, time) - 2 * MAX_GAP;
      this.prefix = {
        saved: this.saved,
        start: this.start,
        cut,
        positions: data.positions.filter((p) => p.time < cut),
        samples: data.samples.filter((s) => s.time < cut),
        tail: rows.filter((r) => rowTime(r) >= cut - 2 * MAX_GAP),
      };
    }
    return data;
  }
  // U delších cest se mění jen konec. Překryv zahrnuje předchozí
  // rychlost i její GPS bod, takže čára na hranici zůstane souvislá.
  recorded(positions, samples) {
    const cache = this.prefix;
    if (!cache) return recordedRoute(positions, samples);
    if (!cache.lines) {
      const result = recordedRoute(positions, samples);
      const boundary = cache.cut - 2 * MAX_GAP;
      cache.lines = result.lines.filter((line) => line.to.time < cache.cut);
      cache.firstPosition = positions.findIndex((p) => p.time >= boundary);
      cache.firstSample = samples.findIndex((s) => s.time >= boundary);
      if (cache.firstPosition < 0) cache.firstPosition = positions.length;
      if (cache.firstSample < 0) cache.firstSample = samples.length;
      const before = recordedRoute(positions.slice(0, cache.firstPosition), []);
      cache.route = before.route;
      cache.segments = before.segments;
      return result;
    }
    const i = cache.firstPosition;
    const tail = recordedRoute(positions.slice(i), samples.slice(cache.firstSample));
    const segments = cache.segments.slice();
    if (i && positions[i] && positions[i].time - positions[i - 1].time <= MAX_GAP)
      segments[segments.length - 1] = segments.at(-1).concat(tail.segments.shift());
    return {
      segments: segments.concat(tail.segments),
      route: cache.route.concat(tail.route),
      lines: cache.lines.concat(tail.lines.filter((line) => line.to.time >= cache.cut)),
    };
  }
  update(force = false) {
    if (this.closed || this.suspended) return;
    const state = this.hass.states[this.entity];
    if (!force && state === this.last) return;
    const fields = [
      "latitude",
      "longitude",
      "gps_accuracy",
      "position_time",
      "heading",
      "heading_time",
      "speed_kmh",
      "speed_time",
    ];
    const different = (key) => state?.attributes?.[key] !== this.last?.attributes?.[key];
    const changed =
      state !== this.last &&
      state &&
      (!this.last ||
        fields.some(different) ||
        (state.state === "unknown") !== (this.last.state === "unknown"));
    const countersChanged =
      state !== this.last &&
      state &&
      ["fuel_total_l", "fuel_time", "odometer_km", "odometer_time"].some(different);
    if (changed || countersChanged) {
      // Po uspání telefonu může v prohlížeči chybět část zpráv z HA.
      const gap = Date.parse(state.attributes?.position_time) - this.lastTime;
      if (!this.busy && gap > MAX_GAP && Date.now() - (this.lastSync ?? 0) > 60000) {
        this.lastSync = Date.now();
        this.restore(this.lastTime - MAX_GAP);
      }
      this.last = state;
      this.rows.push(state);
    } else if (!force) {
      if (state) this.last = state;
      return;
    }
    const rows = [...(this.saved ?? []), ...this.rows];
    const end = Math.max(Date.now(), this.start + 1);
    this.end = end;
    const counter = tripDistanceCounter(rows, this.start, end, this.trip, this.previousEnd);
    const reportedKm = this.trip?.trip_distance;
    const knownDistance = Number.isFinite(reportedKm) && reportedKm >= 0 ? reportedKm : null;
    this.distanceEstimated = counter != null && counter.delta > (knownDistance ?? 0);
    this.distance = this.distanceEstimated ? counter.delta : knownDistance;
    this.fuel = liveFuel(
      rows,
      this.start,
      end,
      this.trip,
      this.previousEnd,
      this.vehicleAverage,
      counter,
    );
    // Změna odhadu spotřeby ani odpověď se stejnou trasou nesmí
    // invalidovat mapu, časovou osu a naměřené rychlosti.
    if (
      changed ||
      this.geometrySaved !== this.saved ||
      this.geometryBase !== this.base ||
      this.geometryStart !== this.start
    ) {
      this.geometrySaved = this.saved;
      this.geometryBase = this.base;
      this.geometryStart = this.start;
      const { positions, samples } = this.measure(rows, end, state);
      const track = this.recorded(positions, samples);
      this.segments = this.base.length > 1 ? [this.base, ...track.segments] : track.segments;
      this.route = this.base.length > 1 ? this.base.concat(track.route) : track.route;
      this.samples = samples;
      this.positions = positions;
      this.lines = track.lines;
      this.heading = positions.at(-1)?.heading;
      this.point = positions.at(-1)?.point;
      this.lastTime = positions.at(-1)?.time;
      this.v = samples.at(-1)?.v;
      this.speedPeak = measuredPeak(samples);
    }
    const reported = this.trip?.trip_max_speed;
    this.peak =
      this.speedPeak == null ? reported : Math.max(this.speedPeak, reported ?? this.speedPeak);
    this.revision++;
    for (const [owner, listener] of this.listeners)
      if (owner.liveActive !== false && owner.active !== false) listener();
  }
  sync(hass, average) {
    this.hass = hass;
    const changed = !Object.is(average, this.vehicleAverage);
    this.vehicleAverage = average;
    if (this.suspended) {
      this.suspended = false;
      const remaining = this.nextCheck == null ? 0 : Math.max(0, this.nextCheck - Date.now());
      const missed = hass.states[this.entity] !== this.last;
      if (this.savedStart === this.start) {
        if (missed || this.historyError || this.busy) this.restore(this.lastTime - MAX_GAP);
        this.schedule(remaining);
      } else {
        this.open();
      }
    }
    this.update(changed);
  }
  suspendIfIdle() {
    if (this.suspended || this.closed) return;
    for (const owner of this.listeners.keys())
      if (owner.liveActive !== false && owner.active !== false) return;
    this.suspended = true;
    this.generation++;
    this.opening = false;
    this.restoreRequest = null;
    clearTimeout(this.retry);
    clearTimeout(this.historyRetry);
  }
  detach(owner) {
    this.listeners.delete(owner);
    this.suspendIfIdle();
    if (this.listeners.size) return;
    this.closed = true;
    this.prefix = null;
    this.geometrySaved = null;
    this.saved = this.rows = [];
    this.remove?.();
  }
}
