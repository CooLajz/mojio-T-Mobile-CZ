import {
  tripsFrom,
  decodeRoute,
  measurements,
  matchRoute,
  matchReplay,
  routeMatcher,
  recordedRoute,
  timeline,
  positionAt,
  sampleAt,
  measuredPeak,
  speedScaleMaximum,
} from "./measurements.js";

import { history, liveTrack } from "./live-track.js";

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

// Souhrny si ponechají vlastní stránku. Pouze výběr sloupce se sdílí s knihou vozu.
export class PeriodFeed {
  constructor(card, book) {
    this.card = card;
    this.book = book;
    book.summaries.add(this);
    this.hass = card.hass;
    this.offset = 0;
    this.request = 0;
    this.pending = true;
    this.timer = setTimeout(() => this.load(), 0);
  }
  get selectedPeriod() {
    return this.book.filter?.source === this ? this.book.filter.key : null;
  }
  togglePeriod(key) {
    if (!this.current?.periods.some((row) => row.start === key)) return;
    if (this.selectedPeriod === key) {
      this.book.setFilter(null);
      return;
    }
    const { kind, period, minimum } = this.card;
    this.book.setFilter({
      source: this,
      key,
      period,
      minimum: kind === "spotreba" ? minimum : undefined,
      included: false,
    });
  }
  detach() {
    clearTimeout(this.timer);
    this.request++;
    this.book.summaries.delete(this);
    if (this.selectedPeriod) this.book.setFilter(null);
    this.book.cleanup();
    this.card = null;
  }
  async load(offset = this.offset) {
    clearTimeout(this.timer);
    const card = this.card,
      request = ++this.request;
    const { entity, kind, period, minimum, count } = card;
    const service_data = { period, limit: count, offset };
    if (kind === "spotreba") service_data.min_km = minimum;
    try {
      const result = await this.hass.callWS({
        type: "call_service",
        domain: "chytre_auto",
        service: kind === "kilometry" ? "get_distance" : "get_consumption",
        service_data,
        target: { entity_id: entity },
        return_response: true,
      });
      if (request !== this.request) return;
      const data = result.response?.[entity];
      if (!Array.isArray(data?.periods) || !data.periods.length) throw Error();
      if (this.selectedPeriod && !data.periods.some((row) => row.start === this.selectedPeriod))
        this.book.setFilter(null);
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
  const hass = card.hass,
    key = hass.connection ?? hass;
  if (!connections.has(key)) connections.set(key, new Map());
  const feeds = connections.get(key);
  if (!feeds.has(entity)) feeds.set(entity, new Feed(entity, () => feeds.delete(entity)));
  const feed = feeds.get(entity);
  if (card.kind === "kilometry" || (card.kind === "spotreba" && card.period !== "trip"))
    return new PeriodFeed(card, feed);
  feed.cards.add(card);
  feed.hass = hass;
  if (
    card.kind === "jizdy" &&
    (!feed.limitSource || (feed.bookLimit == null && card.speedLimit != null))
  )
    feed.useBookLimit(card);
  if (card.kind === "jizdy" && !feed.scaleSource) feed.useBookScale(card);
  if (card.kind === "jizdy" && (!feed.minimumSource || (!feed.minimum && card.minimum)))
    feed.useBookMinimum(card);
  feed.schedule();
  return feed;
}

class Feed {
  constructor(entity, remove) {
    this.entity = entity;
    this.remove = remove;
    this.cards = new Set();
    this.summaries = new Set();
    this.filter = null;
    this.minimum = 0;
    this.listId = 0;
    this.historyId = 0;
    this.invalidate();
  }
  get colorMaximum() {
    return speedScaleMaximum(this.bookScale, this.speedPeak ?? this.current?.trip_max_speed);
  }
  useBookScale(book) {
    const previous = this.bookScale;
    const next = book?.speedScale;
    this.scaleSource = book;
    this.bookScale = next;
    if (previous?.mode === next?.mode && previous?.maximum === next?.maximum) return;
    for (const card of this.cards) {
      if (card.kind === "rychlost" || card.kind === "jizdy") card.render();
    }
  }
  liveForPage(filter, offset, minimum) {
    const item = this.liveItem;
    return !filter && offset === 0 && (!minimum || item?.trip_distance > minimum) ? item : null;
  }
  get liveEntry() {
    return this.liveForPage(this.shownFilter, this.offset, this.shownMinimum);
  }
  get graphTrips() {
    return this.liveEntry ? [this.liveEntry, ...this.trips] : this.trips;
  }
  syncLive(driving, average) {
    if (!this.map && !this.chart) return;
    if (driving?.state === "on") {
      const current = this.liveItem;
      const fresh =
        !current ||
        current.finishing ||
        current.disconnected ||
        current.track.driveSince !== driving.last_changed;
      if (fresh) {
        current?.track.detach(this);
        const track = liveTrack(
          this.hass,
          this.entity,
          driving,
          this,
          () => this.updateLiveEntry(),
          this.previousTracker,
        );
        this.liveItem = {
          active: true,
          track,
          start: track.start,
          end: track.end ?? Math.max(Date.now(), track.start + 1),
        };
        if (current && this.current === current)
          this.select(current.disconnected ? this.liveEntry : (this.trips[0] ?? this.liveEntry));
      }
      this.liveItem.track.sync(this.hass, average, fresh);
    } else {
      this.previousTracker = this.hass.states?.[this.entity];
      if (!this.liveItem || this.liveItem.finishing) return;
      if (driving?.state !== "off") {
        if (this.liveItem.disconnected) return;
        this.liveItem.disconnected = true;
        this.liveItem.track.detach(this);
        if (this.liveEntry) this.notify();
        return;
      }
      this.liveItem.disconnected = false;
      this.liveItem.finishing = true;
      this.liveItem.finishedAt = Date.parse(driving.last_changed) || Date.now();
      this.liveItem.track.detach(this);
      if (this.liveEntry) this.notify();
      if (!this.filter && this.offset === 0) this.load();
    }
  }
  updateLiveEntry() {
    const item = this.liveItem;
    if (!item || item.finishing) return;
    const { track } = item;
    Object.assign(item, {
      start: track.start,
      end: track.end,
      trip_distance: track.distance,
      trip_duration: (track.end - track.start) / 1000,
      trip_consumption: track.fuel?.average,
      trip_fuel_used: track.fuel?.litres,
      trip_max_speed: track.peak,
      speed: track.v,
    });
    if (this.current === item) {
      if (this.liveEntry) this.showLiveEntry(item);
      else if (!this.pageChanging) this.select(this.trips[0] ?? null);
    } else if (!this.current && this.loaded && this.liveEntry) this.select(item);
    else if (this.liveEntry) this.notify();
  }
  showLiveEntry(item) {
    const { track } = item;
    this.route = track.route;
    this.segments = track.segments;
    this.lines = track.lines;
    this.speedPeak = track.speedPeak;
    this.samples = timeline(track.samples, track.lines);
    this.heading = track.heading;
    this.livePoint = track.point;
    if (this.hover) this.hover = sampleAt(this.samples, this.hover.time);
    this.notify();
  }
  completedLiveTrip(trips) {
    const item = this.liveItem;
    if (!item?.finishing) return null;
    return trips.find((trip) => {
      if (Math.abs(trip.start - item.start) < 2000) return true;
      // Pokud čas odjezdu poskytl jen HA, přiřadíme nejnovější archivovanou
      // jízdu podle překryvu. Starší dokončená jízda do výběru nepatří.
      return (
        item.track.partial &&
        trip.start <= item.start + 30000 &&
        trip.end > item.start &&
        Math.abs(trip.end - item.finishedAt) < 180000
      );
    });
  }
  get map() {
    return [...this.cards].some((c) => c.kind === "jizdy");
  }
  get chart() {
    return [...this.cards].some((c) => c.kind === "rychlost");
  }
  // Pro stejný vůz rozhoduje poslední upravená kniha. Bez knihy se použije
  // nastavení samotného grafu. Výslovné zrušení v knize je hodnota null.
  useBookLimit(book) {
    this.limitSource = book;
    const limit = book ? (book.speedLimit ?? null) : undefined;
    if (this.bookLimit === limit) return;
    this.bookLimit = limit;
    for (const card of this.cards) {
      if (card.kind === "rychlost") card.render();
    }
  }
  useBookMinimum(book) {
    this.minimumSource = book;
    const minimum = book?.minimum ?? 0;
    if (minimum === this.minimum) return;
    this.minimum = minimum;
    if (!this.loaded) this.shownMinimum = minimum;
    if (this.loaded || this.busy || this.loading) this.reloadFirstPage();
  }
  cancelSelection() {
    this.historyId++;
    this.pendingTrip = null;
    this.loading = false;
  }
  clearHistory() {
    this.pause();
    this.cancelSelection();
    this.playhead = null;
    this.playbackSample = null;
    this.positions = [];
    this.segments = null;
    this.samples = [];
    this.speedPeak = undefined;
    this.route = [];
    this.lines = [];
    this.heading = undefined;
    this.livePoint = null;
    this.approximate = false;
    this.historyError = false;
    this.hover = null;
  }
  detach(card) {
    this.cards.delete(card);
    if (card === this.limitSource)
      this.useBookLimit([...this.cards].find((c) => c.kind === "jizdy"));
    if (card === this.scaleSource)
      this.useBookScale([...this.cards].find((c) => c.kind === "jizdy"));
    if (card === this.minimumSource)
      this.useBookMinimum([...this.cards].find((c) => c.kind === "jizdy"));
    if (!this.map && !this.chart) {
      this.liveItem?.track.detach(this);
      if (this.current === this.liveItem) {
        this.current = this.trips[0];
        this.clearHistory();
        this.historyRequested = false;
      }
      this.liveItem = null;
    }
    this.cleanup();
  }
  cleanup() {
    if (this.cards.size) return;
    this.invalidate();
    if (!this.summaries.size) this.remove();
  }
  invalidate() {
    clearTimeout(this.timer);
    this.listId++;
    this.busy = false;
    this.loaded = false;
    this.pending = true;
    this.error = false;
    this.offset = 0;
    this.requestedOffset = null;
    this.shownFilter = null;
    this.shownMinimum = 0;
    this.pageChanging = false;
    this.trips = [];
    this.current = null;
    this.total = null;
    this.more = false;
    this.clearHistory();
  }
  setFilter(next) {
    const previous = this.filter;
    this.filter = next;
    for (const summary of this.summaries) {
      if (summary === previous?.source || summary === next?.source) summary.card.render();
    }
    this.reloadFirstPage();
  }
  reloadFirstPage() {
    clearTimeout(this.timer);
    this.listId++;
    this.busy = false;
    this.cancelSelection();
    if (this.cards.size) this.load(0);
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
  seek(time) {
    if (!this.positions.length) return;
    this.playhead = time;
    const location = positionAt(this.positions, time);
    const speed = sampleAt(this.samples, time);
    this.playbackSample = {
      time,
      v: speed?.v,
      mapPoint: location?.point,
      heading: location?.heading,
      interpolated: true,
    };
    this.highlight(this.playbackSample);
    this.updatePlayback();
  }
  play(rate) {
    if (this.positions.length < 2) return;
    const begin = this.positions[0].time,
      end = this.positions.at(-1).time;
    if (this.playhead == null || this.playhead >= end) this.seek(begin);
    this.playing = true;
    const origin = this.playhead,
      started = performance.now();
    const tick = (now) => {
      const time = Math.min(end, origin + (now - started) * rate);
      this.seek(time);
      if (time < end) this.frame = requestAnimationFrame(tick);
      else this.pause();
    };
    this.frame = requestAnimationFrame(tick);
    this.updatePlayback();
  }
  pause() {
    if (!this.playing) return;
    cancelAnimationFrame(this.frame);
    this.playing = false;
    this.updatePlayback();
  }
  updatePlayback() {
    for (const card of this.cards) card.map?.updatePlayback();
  }
  highlight(sample, follow = false) {
    if (this.hover === sample && !follow) return;
    this.hover = sample;
    for (const c of this.cards) c.highlight(sample, follow);
  }
  async load(offset = this.requestedOffset ?? this.offset) {
    if (this.busy || !this.cards.size) return;
    clearTimeout(this.timer);
    this.busy = true;
    const id = ++this.listId;
    const include = this.map;
    const { filter, minimum } = this;
    const pageChanging =
      filter !== this.shownFilter || offset !== this.offset || minimum !== this.shownMinimum;
    this.pageChanging = pageChanging;
    this.requestedOffset = offset;
    if (pageChanging) this.cancelSelection();
    let complete = this.complete;
    const params = { limit: 50, include_polyline: include, completed_only: true, offset };
    if (minimum) params.min_km = minimum;
    if (filter) {
      params.period = filter.period === "month" ? filter.key.slice(0, 7) : filter.key;
      if (filter.included) params.consumption_min_km = filter.minimum;
    }
    try {
      const result = await this.hass.callWS({
        type: "call_service",
        domain: "chytre_auto",
        service: "get_trips",
        service_data: params,
        target: { entity_id: this.entity },
        return_response: true,
      });
      if (id !== this.listId || !this.cards.size) return;
      const records = result.response?.[this.entity]?.trips;
      if (!Array.isArray(records)) throw new Error("Chybí odpověď služby");
      const page = result.response[this.entity];
      complete = page.complete;
      const next = tripsFrom(records);
      const liveItem = this.liveItem;
      const liveEntry = this.liveForPage(filter, offset, minimum);
      const finished = !filter && offset === 0 && this.completedLiveTrip(next);
      const acceptPage = () => {
        Object.assign(this, {
          trips: next,
          offset,
          shownFilter: filter,
          shownMinimum: minimum,
          more: page.more,
          total: page.total,
          complete: page.complete,
          online: page.online,
          error: false,
          loaded: true,
          hasRoutes: include,
          pending: false,
          pageChanging: false,
          requestedOffset: null,
        });
        if (finished && this.liveItem === liveItem) this.liveItem = null;
      };
      const target = this.pendingTrip ?? this.current;
      const matching = target && next.find((t) => t.start === target.start);
      const retain = !pageChanging && (this.pendingTrip || liveEntry || target !== this.trips[0]);
      const selected =
        !pageChanging && target === liveEntry && liveEntry
          ? finished || liveEntry
          : (retain && matching) || next[0] || (!finished && liveEntry) || null;
      const same =
        selected &&
        target &&
        selected.start === target.start &&
        selected.end === target.end &&
        selected.polyline === target.polyline;
      if (!pageChanging && this.pendingTrip && same && !selected.active) {
        next[next.indexOf(selected)] = Object.assign(this.pendingTrip, selected);
        acceptPage();
      } else if (selected === this.current && selected?.active) {
        acceptPage();
        this.notify();
      } else if (
        !pageChanging &&
        same &&
        target === this.current &&
        this.historyRequested &&
        !this.historyError &&
        Date.now() - selected.end > 360000
      ) {
        // Krátce po dojezdu může archiv ještě doplnit zpožděné vzorky.
        next[next.indexOf(selected)] = Object.assign(this.current, selected);
        acceptPage();
        this.notify();
      } else {
        this.select(selected, acceptPage);
      }
    } catch {
      if (id === this.listId) {
        this.error = true;
        this.pending = false;
        this.pageChanging = false;
        this.notify();
      }
    } finally {
      if (id === this.listId) this.busy = false;
      if (id === this.listId && this.cards.size) {
        const wait = this.error
          ? 30000
          : this.map && !include
            ? 0
            : complete === false ||
                (this.liveEntry?.finishing && Date.now() - this.liveEntry.finishedAt < 300000)
              ? 10000
              : 120000;
        this.timer = setTimeout(() => this.load(), wait);
      }
    }
  }
  async select(trip, acceptPage) {
    this.cancelSelection();
    const requested = Boolean(trip && (this.map || this.chart));
    const show = (detail) => {
      acceptPage?.();
      this.clearHistory();
      this.current = trip;
      this.historyRequested = requested;
      if (trip?.active) this.showLiveEntry(trip);
      else {
        Object.assign(this, detail);
        this.notify();
      }
    };
    if (!requested || trip.active) {
      show();
      return;
    }
    const id = this.historyId;
    this.pendingTrip = trip;
    this.loading = true;
    const detail = { route: decodeRoute(trip.polyline) };
    try {
      const raw = await history(this.hass, this.entity, trip);
      if (id !== this.historyId) return;
      const data = measurements(raw, trip);
      detail.approximate = data.approximate;
      detail.positions = data.positions.filter((p) => !(p.accuracy > 50));
      if (detail.route.length < 2) {
        Object.assign(detail, recordedRoute(data.positions, data.samples));
      } else {
        const snap = routeMatcher(detail.route);
        detail.lines = matchRoute(detail.route, data.samples, snap);
        detail.positions = matchReplay(detail.route, detail.positions, snap);
      }
      detail.speedPeak = measuredPeak(data.samples);
      detail.samples = timeline(data.samples, detail.lines);
    } catch {
      if (id !== this.historyId) return;
      detail.historyError = true;
    }
    show(detail);
  }
}
