import {
  decodeRoute,
  liveFuel,
  tripDistanceCounter,
  recordedRoute,
  measurements,
  measuredPeak,
  MAX_GAP,
} from "./measurements.js";

export async function history(hass, entity, trip, live = false) {
  const data = await hass.callWS({
    type: "call_service",
    domain: "chytre_auto",
    service: "get_trip_history",
    service_data: { trip_start: trip.trip_start ?? new Date(trip.start).toISOString(), live },
    target: { entity_id: entity },
    return_response: true,
  });
  const response = data.response?.[entity];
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
  return readings;
}

const connections = new WeakMap();

// Otevřené karty stejného vozu sdílejí historii, nové vzorky i dotaz na Mojio.
export function liveTrack(hass, entity, driving, owner, onChange, previous) {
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

// Krátkodobá data sdílená otevřenými kartami během současné jízdy.
export class LiveTrack {
  constructor(hass, entity, driving, previous) {
    this.hass = hass;
    this.entity = entity;
    this.driveSince = driving.last_changed;
    const start = Date.parse(this.driveSince);
    this.start = Number.isFinite(start) ? start : Date.now();
    this.listeners = new Map();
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
      if (this.closed) return;
      const trips = result.response?.[entity]?.trips ?? [];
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
      /* Při nedostupném Mojio použijeme čas zapnutí stavu jízdy v HA. */
    }
    if (this.closed) return;
    if (refresh) this.update(true);
    else await this.restore();
    if (!this.closed) this.schedule();
  }
  schedule() {
    // Pokud se čítač průběžně mění, není potřeba znovu načítat údaje jízdy přes REST.
    const wait = this.partial ? (this.retried ? 120000 : 30000) : 60000;
    this.retried = true;
    this.retry = setTimeout(() => {
      if (this.closed) return;
      if (!this.partial && this.fuel?.source === "counter" && Date.now() - this.fuel.time < 60000) {
        this.schedule();
      } else {
        this.open();
      }
    }, wait);
  }
  async restore() {
    const { hass, entity } = this;
    this.busy = true;
    try {
      const saved = await history(hass, entity, { start: this.start, end: Date.now() }, true);
      if (this.closed) return;
      this.saved = saved;
      this.historyError = false;
    } catch {
      this.historyError = true;
    }
    this.busy = false;
    this.update(true);
  }
  update(force = false) {
    if (this.closed) return;
    const state = this.hass.states[this.entity];
    if (state !== this.last && state) {
      // Po uspání telefonu může v prohlížeči chybět část zpráv z HA.
      const gap = Date.parse(state.attributes?.position_time) - this.lastTime;
      if (!this.busy && gap > MAX_GAP && Date.now() - (this.lastSync ?? 0) > 60000) {
        this.lastSync = Date.now();
        this.restore();
      }
      this.last = state;
      this.rows.push(state);
    } else if (!force) return;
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
    const { positions, samples } = measurements(rows, { start: this.start, end });
    const track = recordedRoute(positions, samples);
    this.segments = this.base.length > 1 ? [this.base, ...track.segments] : track.segments;
    this.route = this.segments.flat();
    this.samples = samples;
    this.positions = positions;
    this.lines = track.lines;
    this.heading = positions.at(-1)?.heading;
    this.point = positions.at(-1)?.point;
    this.lastTime = positions.at(-1)?.time;
    this.v = samples.at(-1)?.v;
    this.speedPeak = measuredPeak(samples);
    const reported = this.trip?.trip_max_speed;
    this.peak =
      this.speedPeak == null ? reported : Math.max(this.speedPeak, reported ?? this.speedPeak);
    for (const listener of this.listeners.values()) listener();
  }
  sync(hass, average, force = false) {
    this.hass = hass;
    const changed = !Object.is(average, this.vehicleAverage);
    this.vehicleAverage = average;
    this.update(force || changed);
  }
  detach(owner) {
    this.listeners.delete(owner);
    if (this.listeners.size) return;
    this.closed = true;
    clearTimeout(this.retry);
    this.saved = this.rows = [];
    this.remove?.();
  }
}
