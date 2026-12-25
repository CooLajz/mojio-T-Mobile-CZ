import {
  tripsFrom,
  decodeRoute,
  measurements,
  matchRoute,
  recordedRoute,
  timeline,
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
  const rows = data.response?.[entity]?.samples;
  if (!Array.isArray(rows)) throw Error("Chybí odpověď archivu");
  return rows.map(([time, speed, lat, lon, accuracy, fuel, km]) => {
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
}

export function vehicles(hass) {
  return Object.values(hass.entities || {}).filter(
    (e) =>
      e.platform === "chytre_auto" &&
      e.entity_id.startsWith("device_tracker.") &&
      hass.states[e.entity_id],
  );
}

// Registr se mění mnohem méně často než stavy v HA. Index drží jen ID, nikdy hodnoty.
const registries = new WeakMap();
export function related(hass, entity) {
  const registry = hass.entities;
  const device = registry?.[entity]?.device_id;
  if (!device) return {};
  if (!registries.has(registry)) {
    const devices = new Map();
    for (const e of Object.values(registry)) {
      if (e.platform !== "chytre_auto" || !e.device_id || !e.translation_key) continue;
      if (!devices.has(e.device_id)) devices.set(e.device_id, []);
      devices.get(e.device_id).push([e.translation_key, e.entity_id]);
    }
    registries.set(registry, devices);
  }
  const byKey = {};
  for (const [k, id] of registries.get(registry).get(device) ?? []) byKey[k] = hass.states[id];
  return byKey;
}

// Souhrny mají vlastní filtr a stránku. Změna období nesmí přepínat jízdu na mapě.
export class PeriodFeed {
  constructor(card) {
    this.card = card;
    this.hass = card.hass;
    this.offset = 0;
    this.request = 0;
    this.pending = true;
    this.timer = setTimeout(() => this.load(), 0);
  }
  detach() {
    clearTimeout(this.timer);
    this.request++;
    this.card = null;
  }
  async load(offset = this.offset) {
    clearTimeout(this.timer);
    const card = this.card,
      request = ++this.request;
    const { entity, period, minimum, count } = card;
    try {
      const result = await this.hass.callWS({
        type: "call_service",
        domain: "chytre_auto",
        service: "get_consumption",
        service_data: { period, min_km: minimum, limit: count, offset },
        target: { entity_id: entity },
        return_response: true,
      });
      if (request !== this.request) return;
      const data = result.response?.[entity];
      if (!Array.isArray(data?.periods) || !data.periods.length) throw Error();
      if (offset !== this.offset) card.selectedPeriod = null;
      this.offset = offset;
      this.current = data;
      this.error = false;
    } catch {
      if (request !== this.request) return;
      this.error = true;
    }
    this.pending = false;
    card.render();
    this.timer = setTimeout(
      () => this.load(),
      this.error ? 30000 : this.current?.complete ? 120000 : 10000,
    );
  }
}

const connections = new WeakMap();

// Karty historie jednoho vozu sdílejí výběr, dotazy i pozici v grafu pouze v tomto okně.
export function subscribe(card, entity) {
  if (card.kind === "spotreba" && card.period !== "trip") return new PeriodFeed(card);
  const hass = card.hass,
    key = hass.connection ?? hass;
  if (!connections.has(key)) connections.set(key, new Map());
  const feeds = connections.get(key);
  if (!feeds.has(entity)) feeds.set(entity, new Feed(entity, () => feeds.delete(entity)));
  const feed = feeds.get(entity);
  feed.cards.add(card);
  feed.hass = hass;
  feed.schedule();
  return feed;
}

class Feed {
  constructor(entity, remove) {
    this.entity = entity;
    this.remove = remove;
    this.cards = new Set();
    this.trips = [];
    this.offset = 0;
    this.pending = true;
    this.historyId = 0;
    this.current = null;
    this.clearHistory();
  }
  get map() {
    return [...this.cards].some((c) => c.kind === "jizdy");
  }
  get chart() {
    return [...this.cards].some((c) => c.kind === "rychlost");
  }
  clearHistory() {
    this.historyId++;
    this.segments = null;
    this.samples = [];
    this.route = [];
    this.lines = [];
    this.approximate = false;
    this.historyError = false;
    this.loading = false;
    this.hover = null;
  }
  detach(card) {
    this.cards.delete(card);
    if (!this.cards.size) {
      this.remove();
      clearTimeout(this.timer);
      this.clearHistory();
    }
  }
  schedule() {
    // Počkejme na ostatní karty ve stejném cyklu vykreslení HA.
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (!this.cards.size) return;
      if (!this.loaded || (this.map && !this.hasRoutes)) {
        this.load();
        return;
      }
      this.timer = setTimeout(() => this.load(), 120000);
      if ((this.map || this.chart) && !this.historyRequested && this.current) {
        this.select(this.current);
      }
    }, 0);
  }
  notify() {
    for (const c of this.cards) c.render();
  }
  highlight(sample, follow = false) {
    if (this.hover === sample && !follow) return;
    this.hover = sample;
    for (const c of this.cards) c.highlight(sample, follow);
  }
  async load(offset = this.offset) {
    if (this.busy || !this.cards.size) return;
    clearTimeout(this.timer);
    this.busy = true;
    const include = this.map;
    try {
      const result = await this.hass.callWS({
        type: "call_service",
        domain: "chytre_auto",
        service: "get_trips",
        service_data: { limit: 50, include_polyline: include, completed_only: true, offset },
        target: { entity_id: this.entity },
        return_response: true,
      });
      if (!this.cards.size) return;
      const records = result.response?.[this.entity]?.trips;
      if (!Array.isArray(records)) throw new Error("Chybí odpověď služby");
      this.error = false;
      this.loaded = true;
      this.hasRoutes = include;
      this.pending = false;
      const latest = offset !== this.offset || !this.current || this.current === this.trips[0];
      this.more = result.response[this.entity].more;
      this.online = result.response[this.entity].online;
      this.complete = result.response[this.entity].complete;
      this.offset = offset;
      const next = tripsFrom(records);
      const selected =
        (latest ? null : next.find((t) => t.start === this.current.start)) ?? next[0];
      const same =
        selected &&
        this.current &&
        selected.start === this.current.start &&
        selected.end === this.current.end &&
        selected.polyline === this.current.polyline;
      this.trips = next;
      // Krátce po dojezdu může Recorder ještě doplnit zpožděné vzorky.
      if (
        same &&
        this.historyRequested &&
        !this.historyError &&
        Date.now() - selected.end > 360000
      ) {
        this.trips[this.trips.indexOf(selected)] = Object.assign(this.current, selected);
        this.notify();
      } else {
        this.select(selected);
      }
    } catch {
      this.error = true;
      this.pending = false;
      this.notify();
    } finally {
      this.busy = false;
      if (this.cards.size) {
        const wait = this.error
          ? 30000
          : this.map && !include
            ? 0
            : this.complete === false
              ? 10000
              : 120000;
        this.timer = setTimeout(() => this.load(), wait);
      }
    }
  }
  async select(trip) {
    this.clearHistory();
    this.current = trip;
    this.historyRequested = Boolean(trip && (this.map || this.chart));
    if (!this.historyRequested) {
      this.notify();
      return;
    }
    this.route = decodeRoute(trip.polyline);
    this.loading = true;
    this.notify();
    const id = this.historyId;
    try {
      // Delší interval vyhledávání zachytí zprávy doručené až po dojezdu.
      // Do grafu patří výhradně časy měření uvnitř vybrané jízdy.
      const raw = await history(this.hass, this.entity, trip);
      if (id !== this.historyId) return;
      const data = measurements(raw, trip);
      this.samples = data.samples;
      this.approximate = data.approximate;
      if (this.route.length < 2) {
        Object.assign(this, recordedRoute(data.positions, this.samples));
      } else {
        this.lines = matchRoute(this.route, this.samples);
      }
      this.samples = timeline(this.samples, this.lines);
    } catch {
      if (id !== this.historyId) return;
      this.historyError = true;
    }
    this.loading = false;
    this.notify();
  }
}
