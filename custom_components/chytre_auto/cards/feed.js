import {
  tripsFrom,
  decodeRoute,
  measurements,
  matchRoute,
  matchReplay,
  routeMatcher,
  recordedRoute,
  timeline,
  playbackSampleAt,
  speedGapAt,
  sampleAt,
  measuredPeak,
  speedScaleMaximum,
  MAX_REPLAY_GAP,
  estimateSpeedGaps,
  gpsSpeedConflicts,
  linesWithReliableSpeed,
  speedGaps,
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
export function related(hass, entity, keys) {
  const registry = hass.entities;
  const device = registry?.[entity]?.device_id;
  if (!device) return {};
  if (!registries.has(registry)) {
    const devices = new Map();
    for (const e of Object.values(registry)) {
      if (e.platform !== "chytre_auto" || !e.device_id || !e.translation_key) continue;
      if (!devices.has(e.device_id)) devices.set(e.device_id, new Map());
      devices.get(e.device_id).set(e.translation_key, e.entity_id);
    }
    registries.set(registry, devices);
  }
  const ids = registries.get(registry).get(device);
  const byKey = {};
  if (ids)
    for (const key of keys ?? ids.keys()) {
      const id = ids.get(key);
      if (id) byKey[key] = hass.states[id];
    }
  return byKey;
}

export function available(hass, entity) {
  const tracker = hass.states[entity];
  const entry = hass.entities?.[entity];
  return (
    !!tracker && tracker.state !== "unavailable" && (!entry || entry.platform === "chytre_auto")
  );
}

// Přechod do unknown/unavailable ani jiný zápis stejného času není dojezd.
export function checkTripEnd(feed, value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time) || time === feed.lastEnd) return;
  const previous = feed.lastEnd;
  feed.lastEnd = time;
  if (previous != null) feed.refreshList();
}

// Souhrny si ponechají vlastní stránku. Pouze výběr sloupce se sdílí s knihou vozu.
export async function bookAction(hass, entity, service, service_data) {
  const result = await hass.callWS({
    type: "call_service", domain: "chytre_auto", service, service_data,
    target: { entity_id: entity }, return_response: true,
  });
  const data = result.response?.[entity];
  if (!data) throw Error("Chybí odpověď archivu.");
  return data;
}

function trackDetail(trip, { readings, polyline, writeError }) {
  const detail = { route: decodeRoute(polyline ?? trip.polyline) };
  const data = measurements(readings, trip);
  detail.approximate = data.approximate;
  const positions = data.positions.filter((p) => !(p.accuracy > 50));
  const gaps = data.approximate ? [] : speedGaps(data.samples);
  detail.positions = positions;
  if (detail.route.length < 2) {
    Object.assign(detail, recordedRoute(data.positions, data.samples));
  } else {
    const snap = routeMatcher(detail.route);
    detail.lines = matchRoute(detail.route, data.samples, snap);
    detail.positions = matchReplay(detail.route, positions, snap, gaps.length ? MAX_REPLAY_GAP : undefined);
  }
  detail.estimates = estimateSpeedGaps(detail.positions, gaps);
  if (!data.approximate) {
    const conflicts = gpsSpeedConflicts(detail.positions, data.samples, detail.lines);
    detail.lines = linesWithReliableSpeed(detail.lines, conflicts);
    if (conflicts.length)
      detail.estimates = [...detail.estimates, ...conflicts].sort((a, b) => a.start - b.start);
  }
  detail.speedPeak = measuredPeak(data.samples);
  detail.samples = timeline(data.samples, detail.lines);
  if (writeError) detail.historyError = true;
  return detail;
}

export function journeyDetail(parts) {
  const detail = {
    route: [], segments: [], positions: [], samples: [], lines: [], estimates: [],
  };
  for (const part of parts) {
    const trip = tripsFrom([{ ...part, completed: true }])[0];
    if (!trip) continue;
    const track = trackDetail(trip, part);
    // Obě části potřebují svůj krajní bod, i když mají stejný čas.
    for (const key of ["positions", "samples", "estimates"]) {
      const previous = detail[key].at(-1);
      const last = previous?.end ?? previous?.time ?? -Infinity;
      const rows = track[key].filter((row) => (row.start ?? row.time) >= last);
      if (previous && rows.length) rows[0].breakBefore = true;
      detail[key].push(...rows);
    }
    for (const key of ["route", "lines"]) detail[key].push(...track[key]);
    detail.segments.push(...(track.segments ?? [track.route]).filter((segment) => segment.length));
    if (Number.isFinite(track.speedPeak))
      detail.speedPeak = Math.max(detail.speedPeak ?? 0, track.speedPeak);
    detail.approximate ||= track.approximate;
  }
  return detail;
}

export class PeriodFeed {
  constructor(card, book) {
    this.card = card;
    this.book = book;
    book.summaries.add(this);
    this.hass = card.hass;
    this.offset = 0;
    this.request = 0;
    this.pending = true;
    this.resume();
  }
  suspend() {
    clearTimeout(this.timer);
    this.request++;
  }
  resume() {
    clearTimeout(this.timer);
    if (this.card && this.card.active !== false)
      this.timer = setTimeout(() => this.load(), Math.max(0, (this.due ?? 0) - Date.now()));
  }
  refreshList() {
    this.load();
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
    this.book.setFilter({ source: this, key, period: this.card.period });
  }
  detach() {
    this.suspend();
    this.book.summaries.delete(this);
    if (this.selectedPeriod) this.book.setFilter(null);
    this.book.cleanup();
    this.card = null;
  }
  async load(offset = this.offset) {
    clearTimeout(this.timer);
    const card = this.card;
    this.due = null;
    if (!card || card.active === false) return;
    const request = ++this.request;
    let changed = this.pending || this.error || offset !== this.offset;
    const { entity, kind, period, minimum, count } = card;
    const service_data = { period, limit: count, offset };
    if (kind === "spotreba") service_data.min_km = minimum;
    if (this.book.tag) service_data.tag = this.book.tag;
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
      if (this.book.tag && !data.tags?.some(({ id }) => id === this.book.tag)) {
        this.book.setTag(undefined);
        return;
      }
      if (this.selectedPeriod && !data.periods.some((row) => row.start === this.selectedPeriod))
        this.book.setFilter(null);
      const signature = JSON.stringify([
        data.periods,
        data.tags,
        this.book.tag,
        data.more,
        data.complete,
        data.online,
        data.sync_error,
        data.import_error,
        data.write_error,
        (data.sync_error || data.import_error) && data.last_sync,
      ]);
      changed ||= this.signature !== signature;
      this.signature = signature;
      this.offset = offset;
      this.current = data;
      this.error = false;
    } catch {
      if (request !== this.request) return;
      changed = !this.error;
      this.error = true;
    }
    this.pending = false;
    if (changed) renderCard(card);
    const delay = this.error
      ? 30000
      : this.current?.complete || this.current?.import_error
        ? 120000
        : 10000;
    this.due = Date.now() + delay;
    this.timer = setTimeout(() => this.load(), delay);
  }
}

const connections = new WeakMap();

function renderCard(card) {
  if (card.active !== false) (card.requestRender ?? card.render).call(card);
}

// Karty historie jednoho vozu sdílejí výběr, dotazy i pozici v grafu pouze v tomto okně.
export function subscribe(card, entity) {
  const hass = card.hass,
    key = card.preview ? card : (hass.connection ?? hass);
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
    this.tags = [];
    this.minimum = 0;
    this.listId = 0;
    this.historyId = 0;
    this.invalidate();
  }
  get active() {
    for (const card of this.cards) if (card.active !== false) return true;
    return false;
  }
  get liveActive() {
    return !this.shownFilter && !this.offset && this.detailActive;
  }
  get detailActive() {
    for (const card of this.cards)
      if (card.active !== false && ["jizdy", "rychlost", "kapitoly"].includes(card.kind)) return true;
    return false;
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
      if (card.kind === "rychlost" || card.kind === "jizdy") renderCard(card);
    }
  }
  liveForPage(filter, offset, minimum) {
    const item = this.liveItem;
    return !this.tag && !filter && offset === 0 && (!minimum || item?.trip_distance > minimum) ? item : null;
  }
  get liveEntry() {
    return this.liveForPage(this.shownFilter, this.offset, this.shownMinimum);
  }
  get graphTrips() {
    return this.liveEntry ? [this.liveEntry, ...this.trips] : this.trips;
  }
  syncLive(driving, average) {
    this.driving = driving;
    this.average = average;
    if (!this.liveActive) return;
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
      const item = this.liveItem;
      item.track.sync(this.hass, average);
      if (item.revision !== item.track.revision) this.updateLiveEntry();
    } else {
      this.previousTracker = this.hass.states?.[this.entity];
      if (!this.liveItem || this.liveItem.finishing) return;
      if (driving?.state !== "off") {
        if (this.liveItem.disconnected) return;
        this.liveItem.disconnected = true;
        this.liveItem.track.detach(this);
        if (this.liveEntry) this.notify(true);
        return;
      }
      this.liveItem.disconnected = false;
      this.liveItem.finishing = true;
      this.liveItem.finishedAt = Date.parse(driving.last_changed) || Date.now();
      this.liveItem.track.detach(this);
      if (this.liveEntry) this.notify(true);
      if (!this.filter && this.offset === 0) this.refreshList();
    }
  }
  updateLiveEntry() {
    const item = this.liveItem;
    if (!item || item.finishing) return;
    const { track } = item;
    Object.assign(item, {
      revision: track.revision,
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
      if (this.liveEntry) {
        this.showLiveEntry(item);
        this.notify(true);
      } else if (!this.pageChanging) this.select(this.trips[0] ?? null);
    } else if (!this.current && this.loaded && this.liveEntry) this.select(item);
    else if (this.liveEntry) {
      // Nový živý vzorek nemění graf ani mapu vybrané historické jízdy.
      for (const card of this.cards)
        if (
          card.active !== false &&
          (card.kind === "jizdy" || (card.kind === "rychlost" && !item.listed))
        )
          renderCard(card);
    }
    item.listed = !!this.liveEntry;
  }
  showLiveEntry(item) {
    const { track } = item;
    this.route = track.route;
    this.segments = track.segments;
    this.lines = track.lines;
    this.speedPeak = track.speedPeak;
    if (this.liveSamples !== track.samples) {
      this.liveSamples = track.samples;
      this.samples = timeline(track.samples, track.lines);
    }
    this.positions = track.positions ?? [];
    this.heading = track.heading;
    this.livePoint = track.point;
    if (this.hover) {
      const { time } = this.hover;
      this.hover = speedGapAt(this.samples, time)
        ? playbackSampleAt(this.positions, this.samples, time)
        : sampleAt(this.samples, time);
    }
  }
  completedLiveTrip(trips) {
    const item = this.liveItem;
    if (!item?.finishing) return null;
    return trips.find((trip) => {
      if (item.track.trip?.trip_id && trip.trip_id) return trip.trip_id === item.track.trip.trip_id;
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
  get pageSize() {
    return Math.max(
      1,
      ...[...this.cards].map((c) => (c.kind === "rychlost" ? 1 : (c.count ?? 10))),
    );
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
      if (card.kind === "rychlost") renderCard(card);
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
    this.estimates = [];
    this.chapters = [];
    this.segments = null;
    this.liveSamples = null;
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
    this.suspend();
    this.cleanup();
  }
  suspend() {
    if (!this.detailActive) {
      this.pause();
      this.liveItem?.track.suspendIfIdle();
      if (this.pendingTrip) {
        this.resumeTrip = this.pendingTrip;
        this.cancelSelection();
        this.dirty = true;
        this.pageChanging = false;
        this.schedule();
      }
    }
    if (this.active) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.listId++;
    this.busy = false;
    this.pageChanging = false;
    this.cancelSelection();
  }
  resume() {
    if (!this.timer && !this.busy && this.due > Date.now() && !this.dirty)
      this.plan(this.due - Date.now());
    this.schedule();
  }
  cleanup() {
    if (this.cards.size) return;
    this.invalidate();
    if (!this.summaries.size) this.remove();
  }
  invalidate() {
    clearTimeout(this.timer);
    this.listId++;
    this.timer = null;
    this.dirty = false;
    this.historyRequested = false;
    this.resumeTrip = this.due = null;
    this.busy = false;
    this.loaded = false;
    this.pending = true;
    this.error = false;
    this.offset = 0;
    this.requestedOffset = null;
    this.requestedDate = null;
    this.shownFilter = null;
    this.shownMinimum = 0;
    this.pageChanging = false;
    this.trips = [];
    this.current = null;
    this.total = null;
    this.pageKey = null;
    this.requestedSize = 0;
    this.more = false;
    this.clearHistory();
  }
  setTag(tag) {
    if (this.tag === tag) return;
    this.tag = tag;
    this.refreshAfterEdit();
  }
  refreshAfterEdit(preferred) {
    this.preferredTrip = preferred;
    this.pageKey = null;
    this.historyRequested = false;
    this.reloadFirstPage();
    for (const summary of this.summaries) summary.load(0);
  }
  setFilter(next, focusDate = null) {
    const previous = this.filter;
    if (previous === next && !focusDate) return;
    this.filter = next;
    for (const summary of this.summaries) {
      if (summary === previous?.source || summary === next?.source) renderCard(summary.card);
    }
    this.reloadFirstPage(focusDate);
  }
  reloadFirstPage(focusDate = null) {
    clearTimeout(this.timer);
    this.listId++;
    this.busy = false;
    this.cancelSelection();
    this.requestedOffset = 0;
    this.requestedDate = focusDate;
    if (focusDate) this.preferredTrip = null;
    this.resumeTrip = null;
    this.dirty = true;
    if (this.active) this.load(0);
  }
  refreshList() {
    this.dirty = true;
    this.schedule();
  }
  schedule() {
    // Nový odběratel nesmí přepsat časovač právě načítané stránky.
    if (!this.active || this.busy) return;
    if (!this.loaded || this.dirty || this.pageSize > this.requestedSize || !this.timer) {
      this.plan(0);
    } else if (this.detailActive && !this.historyRequested && this.current && !this.loading) {
      this.select(this.current);
    }
  }
  plan(delay) {
    clearTimeout(this.timer);
    this.due = Date.now() + delay;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.load();
    }, delay);
  }
  notify(liveOnly = false) {
    // Sloupce spotřeby zobrazují pouze dokončené jízdy.
    for (const c of this.cards) if (!liveOnly || c.kind !== "spotreba") renderCard(c);
  }
  seek(time, keepVisible = false) {
    if (!this.positions.length && !this.chapters.length) return;
    this.playhead = time;
    const pause = this.chapters.find(
      (chapter) => chapter.kind === "pause" && chapter.point &&
        time >= chapter.stamp && time < chapter.stamp + chapter.duration * 1000,
    );
    this.playbackSample = pause
      ? { time, mapPoint: pause.point }
      : playbackSampleAt(this.positions, this.samples, time, this.estimates, true);
    this.highlight(this.playbackSample, keepVisible);
    this.updatePlayback();
  }
  seekChapter(chapter) {
    this.pause();
    this.seek(chapter.stamp, true);
    if (chapter.point) {
      this.playbackSample = { ...this.playbackSample, mapPoint: chapter.point };
      this.highlight(this.playbackSample, true);
    }
  }
  play(rate) {
    if (this.positions.length < 2 || !this.detailActive) return;
    if (this.playing) cancelAnimationFrame(this.frame);
    const begin = this.positions[0].time,
      end = this.positions.at(-1).time;
    if (this.playhead == null || this.playhead >= end) this.seek(begin);
    this.playing = true;
    let origin = this.playhead;
    const started = performance.now();
    let previous = origin;
    const tick = (now) => {
      let time = Math.min(end, origin + (now - started) * rate);
      if (this.skipPauses) {
        for (const pause of this.chapters) {
          const until = pause.stamp + pause.duration * 1000;
          if (pause.kind === "pause" && time >= pause.stamp && previous < until && time < until) {
            origin += until - time;
            time = Math.min(end, until);
          }
        }
      }
      previous = time;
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
    for (const card of this.cards) if (card.active !== false) card.map?.updatePlayback();
  }
  highlight(sample, follow = false) {
    if (this.hover === sample && !follow) return;
    this.hover = sample;
    for (const c of this.cards)
      if (c.active !== false && c.kind !== "spotreba") c.highlight(sample, follow);
  }
  async load(offset = this.requestedOffset ?? this.offset, selectLast = false) {
    if (this.busy || !this.active) return;
    clearTimeout(this.timer);
    this.timer = this.due = null;
    this.dirty = false;
    this.busy = true;
    const id = ++this.listId;
    const size = this.pageSize;
    const { filter, minimum, tag, requestedDate } = this;
    const pageChanging =
      !!requestedDate || filter !== this.shownFilter || tag !== this.shownTag ||
      offset !== this.offset || minimum !== this.shownMinimum;
    this.pageChanging = pageChanging;
    this.requestedOffset = offset;
    if (pageChanging) this.cancelSelection();
    let complete = this.complete;
    const params = { limit: size, completed_only: true, offset };
    if (
      !pageChanging &&
      size === this.requestedSize &&
      this.pageKey &&
      !this.historyError &&
      !this.pendingTrip &&
      !this.resumeTrip &&
      !this.liveItem?.finishing
    )
      params.known_key = this.pageKey;
    if (requestedDate) params.focus_date = requestedDate;
    if (minimum) params.min_km = minimum;
    if (tag) params.tag = tag;
    if (filter) params.period = filter.period === "month" ? filter.key.slice(0, 7) : filter.key;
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
      const page = result.response?.[this.entity];
      if (!page) throw new Error("Chybí odpověď služby");
      if (tag && Array.isArray(page.trips) && !page.tags?.some(({ id }) => id === tag)) {
        this.setTag(undefined);
        return;
      }
      if (requestedDate && Number.isInteger(page.offset)) offset = page.offset;
      complete = page.complete;
      const status = {
        complete,
        online: page.online,
        sync_error: page.sync_error,
        import_error: page.import_error,
        write_error: page.write_error,
        last_sync: page.last_sync,
        error: false,
        pending: false,
        requestedOffset: null,
        requestedDate: null,
      };
      const statusChanged = Object.keys(status).some(
        (k) =>
          k !== "requestedOffset" && k !== "requestedDate" &&
          (k !== "last_sync" || status.sync_error || status.import_error) &&
          this[k] !== status[k],
      );
      const records = page.trips;
      // Zápis jiného měření změní revizi vozu, ale zobrazená stránka
      // se svými detaily může zůstat úplně stejná.
      const identical =
        params.known_key &&
        Array.isArray(records) &&
        records.length === this.trips.length &&
        page.more === this.more &&
        page.total === this.total &&
        JSON.stringify(page.tags ?? []) === JSON.stringify(this.tags) &&
        records.every((t, i) => t.history_key && t.history_key === this.trips[i].history_key);
      if ((params.known_key && page.unchanged && page.key === params.known_key) || identical) {
        Object.assign(this, status);
        this.pageKey = page.key;
        if (this.detailActive && !this.historyRequested && this.current) this.select(this.current);
        else if (statusChanged) this.notify();
        return;
      }
      if (!Array.isArray(records)) throw new Error("Chybí seznam jízd");
      const next = tripsFrom(records);
      const liveItem = this.liveItem;
      const liveEntry = this.liveForPage(filter, offset, minimum);
      const finished = !filter && offset === 0 && this.completedLiveTrip(next);
      const acceptPage = () => {
        Object.assign(this, {
          trips: next,
          offset,
          shownFilter: filter,
          shownTag: tag,
          tags: page.tags ?? [],
          shownMinimum: minimum,
          more: page.more,
          total: page.total,
          ...status,
          loaded: true,
          requestedSize: size,
          pageKey: page.key,
          pageChanging: false,
        });
        if (finished && this.liveItem === liveItem) this.liveItem = null;
        // Na starších stránkách ani ve filtru období se živý řádek
        // nezobrazuje. Samostatná živá karta si drží svůj odběr.
        if (filter || offset) this.liveItem?.track.suspendIfIdle();
        else if (pageChanging && this.detailActive) {
          queueMicrotask(() => {
            if (this.liveActive && this.listId === id) this.syncLive(this.driving, this.average);
          });
        }
      };
      const target = this.pendingTrip ?? this.resumeTrip ?? this.current;
      const matching =
        target &&
        next.find((t) =>
          target.trip_id ? t.trip_id === target.trip_id : t.start === target.start,
        );
      const retain =
        this.resumeTrip ||
        (!pageChanging &&
          (this.pendingTrip || this.playhead != null || liveEntry || target !== this.trips[0]));
      const preferred = this.preferredTrip && next.find((t) => t.trip_id === this.preferredTrip);
      this.preferredTrip = null;
      const selected = preferred || (
        !pageChanging && target === liveEntry && liveEntry
          ? finished || liveEntry
          : (retain && matching) ||
            (selectLast ? next.at(-1) : next[0]) ||
            (!finished && liveEntry) ||
            null);
      const same =
        selected &&
        target &&
        selected.trip_id === target.trip_id &&
        selected.start === target.start &&
        selected.end === target.end &&
        selected.polyline === target.polyline &&
        selected.history_key === target.history_key;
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
        (selected.history_key ||
          ((!page.key || page.key === this.pageKey) && Date.now() - selected.end > 360000))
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
        const wait = this.dirty
          ? 0
          : this.error
            ? 30000
            : this.pageSize > size
              ? 0
              : (complete === false && !this.import_error) ||
                  (this.liveEntry?.finishing && Date.now() - this.liveEntry.finishedAt < 300000)
                ? 10000
                : 120000;
        if (this.active) this.plan(wait);
      }
    }
  }
  async select(trip, acceptPage) {
    this.cancelSelection();
    this.resumeTrip = null;
    const requested = Boolean(trip && this.detailActive);
    const show = (detail) => {
      acceptPage?.();
      this.clearHistory();
      this.current = trip;
      this.historyRequested = requested;
      if (trip?.active) this.showLiveEntry(trip);
      else Object.assign(this, detail);
      this.notify();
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
      const result = await history(
        this.hass,
        this.entity,
        trip,
        false,
        undefined,
        () => id === this.historyId,
      );
      if (id !== this.historyId) return;
      Object.assign(detail, result.parts ? journeyDetail(result.parts) : trackDetail(trip, result));
      if (result.writeError) detail.historyError = true;
      detail.chapters = result.chapters
        .map((chapter) => ({
          ...chapter,
          stamp: Date.parse(chapter.time),
          point: Number.isFinite(chapter.latitude) && Number.isFinite(chapter.longitude)
            ? [chapter.latitude, chapter.longitude] : null,
        }))
        .filter((chapter) => Number.isFinite(chapter.stamp) &&
          chapter.stamp >= trip.start && chapter.stamp < trip.end)
        .sort((a, b) => a.stamp - b.stamp);
      if (!detail.route.length) {
        detail.route = detail.chapters.map((chapter) => chapter.point).filter(Boolean);
        detail.segments = [];
      }
    } catch {
      if (id !== this.historyId) return;
      detail.historyError = true;
    }
    show(detail);
  }
}
