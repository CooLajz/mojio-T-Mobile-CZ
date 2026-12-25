import { history, related } from "./feed.js";
import { decodeRoute, gpsPoint, recordedRoute, measurements, MAX_GAP } from "./measurements.js";
import { legend, speed, vehicleName, zoneButton } from "./views.js";

export function updateLive(card, force = false) {
  const { hass, entity, feed } = card;
  const { driving, parked } = related(hass, entity);
  if (driving?.state === "on") {
    if (!(feed instanceof LiveTrack)) {
      card.feed = new LiveTrack(card, driving);
      card.feed.open();
    }
    card.feed.update(force);
    return;
  }

  // Zápis do historie i odpověď Mojio mohou dorazit až po zaparkování.
  // Odpojením sledování zneplatníme staré odpovědi a zastavíme opakované pokusy.
  if (feed instanceof LiveTrack) feed.detach();
  const tracker = hass.states[entity];
  const isParked = parked?.state === "on";
  const status = isParked ? "Zaparkováno" : driving?.state === "off" ? "Stojí" : "Poslední známá poloha";
  const name = vehicleName(hass, entity, card.config);
  if (!force && feed?.tracker === tracker && feed.status === status && feed.name === name) return;
  const point = gpsPoint(tracker.attributes);
  const old = feed?.positionOnly && feed.route[0];
  const unchanged = point && old && old[0] === point[0] && old[1] === point[1];
  card.feed = {
    positionOnly: true,
    tracker,
    name,
    status,
    isParked,
    route: unchanged ? feed.route : point ? [point] : [],
  };
  card.render();
}

// Krátkodobá data jen pro právě otevřenou kartu a současnou jízdu.
export class LiveTrack {
  constructor(card, driving) {
    this.card = card;
    this.start = Date.parse(driving.last_changed);
    this.rows = [];
    this.route = [];
    this.lines = [];
    this.samples = [];
    this.segments = [];
    this.base = [];
    this.partial = true;
    this.busy = true;
  }
  async open() {
    const { card } = this,
      { hass, entity } = card;
    try {
      const result = await hass.callWS({
        type: "call_service",
        domain: "chytre_auto",
        service: "get_trips",
        service_data: { limit: 3, include_polyline: true },
        target: { entity_id: entity },
        return_response: true,
      });
      const trips = result.response?.[entity]?.trips ?? [];
      // Seznam je od nejnovější jízdy. Starší neuzavřený záznam po
      // dokončené jízdě nesmí připojit předchozí cestu k aktuální.
      const first = trips[0];
      const trip =
        trips.find((t) => t.active) ?? (first?.completed === false && !first.trip_end ? first : null);
      const start = Date.parse(trip?.trip_start);
      if (Number.isFinite(start) && start <= Date.now()) {
        this.start = start;
        this.base = decodeRoute(trip.polyline);
        this.partial = false;
      }
    } catch {
      /* Při nedostupném Mojio použijeme čas zapnutí stavu jízdy v HA. */
    }
    if (card.feed !== this) return;
    await this.restore();
    // Založení jízdy v Mojio může mít proti prvnímu hlášení zpoždění.
    if (card.feed === this && this.partial) {
      this.retry = setTimeout(() => this.open(), this.retried ? 120000 : 30000);
      this.retried = true;
    }
  }
  async restore() {
    const { card } = this,
      { hass, entity } = card;
    this.busy = true;
    try {
      const saved = await history(hass, entity, { start: this.start, end: Date.now() });
      if (card.feed !== this) return;
      this.saved = saved;
      this.historyError = false;
    } catch {
      this.historyError = true;
    }
    this.busy = false;
    this.update(true);
  }
  update(force = false) {
    const { card } = this;
    if (card.feed !== this) return;
    const state = card.hass.states[card.entity];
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
    const { positions, samples } = measurements(rows, { start: this.start, end: Date.now() });
    const track = recordedRoute(positions, samples);
    this.segments = this.base.length > 1 ? [this.base, ...track.segments] : track.segments;
    this.route = this.segments.flat();
    this.samples = samples;
    this.lines = track.lines;
    this.lastTime = positions.at(-1)?.time;
    this.v = samples.at(-1)?.v;
    card.render();
  }
  detach() {
    clearTimeout(this.retry);
    this.saved = this.rows = [];
  }
}

export function liveView(card) {
  const { feed, fmt, hass, entity, config } = card;
  if (feed.positionOnly) {
    const color = feed.isParked ? "var(--green)" : "var(--muted)";
    return (
      `<header><div><h2>${feed.name}</h2>
      <span><i class="dot" style="--color:${color}"></i>${feed.status}</span></div>
      ${feed.route.length ? zoneButton(feed.tracker) : ""}</header>` +
      (feed.route.length
        ? '<div class="map-slot"></div>'
        : '<div class="empty">Poloha vozu není dostupná.</div>')
    );
  }
  const start = Number.isFinite(feed.start) ? "od " + fmt.time(feed.start) : "";
  const time = feed.lastTime ? "GPS " + fmt.seconds(feed.lastTime) : "";
  return (
    `<header><div><h2>${vehicleName(hass, entity, config)}</h2>
    <span><i class="dot" style="--color:var(--green)"></i>Živá jízda ${start}</span></div>
    <div class="live-speed"><b>${speed(feed.v)}</b><span>${time}</span></div></header>` +
    (feed.route.length
      ? '<div class="map-slot"></div>' + legend(feed.lines.length)
      : '<div class="empty">Čeká se na polohu z této jízdy…</div>') +
    ((feed.partial || feed.historyError) && !feed.busy
      ? '<div class="note">Začátek trasy nemusí být v historii HA úplný.</div>'
      : "")
  );
}
