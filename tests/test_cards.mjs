import { journeyDetail } from "../custom_components/chytre_auto/cards/feed.js";
import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeRoute,
  economy,
  measurements,
  matchRoute,
  matchReplay,
  liveFuel,
  recordedRoute,
  speedColor,
  speedSections,
  overLimitRuns,
  sampleColor,
  OVER_LIMIT_COLOR,
  timeline,
  sampleAt,
  speedGapAt,
  playbackSampleAt,
  speedStops,
  scaledSpeedStops,
  measuredPeak,
  tripsFrom,
  positionAt,
  estimateSpeedGaps,
  speedGaps,
} from "../custom_components/chytre_auto/cards/measurements.js";
import {
  subscribe,
  related,
  PeriodFeed,
  checkTripEnd,
  available,
} from "../custom_components/chytre_auto/cards/feed.js";
import {
  litres,
  fuelSummary,
  sampleSpeed,
  legend,
  speedLegendTicks,
  graph,
  periodStats,
  distance,
  driveClock,
  overview,
  formatter,
  book as bookView,
} from "../custom_components/chytre_auto/cards/views.js";
import { TripMap, pickTrack } from "../custom_components/chytre_auto/cards/map.js";
import { liveView, updateLive } from "../custom_components/chytre_auto/cards/live.js";
import { LiveTrack } from "../custom_components/chytre_auto/cards/live-track.js";

const start = Date.parse("2026-03-29T01:58:00+01:00"),
  trip = { start, end: start + 240000 };
const iso = (s) => new Date(start + s * 1000).toISOString();
const row = (s, v, lon, delta = 0) => ({
  state: "not_home",
  last_updated: iso(s + 90),
  attributes: {
    position_time: iso(s + delta),
    speed_time: iso(s),
    speed_kmh: v,
    latitude: 50,
    longitude: lon,
  },
});
function stored(id, rows) {
  return {
    response: {
      [id]: {
        samples: rows.map(({ attributes: a }) => [
          Date.parse(a.speed_time ?? a.fuel_time),
          a.speed_kmh,
          a.latitude,
          a.longitude,
          a.gps_accuracy,
          a.fuel_total_l,
          a.odometer_km,
        ]),
      },
    },
  };
}
const record = (date, dist, cons) => ({
  completed: true,
  trip_start: iso(date),
  trip_end: iso(date + 60),
  trip_distance: dist,
  trip_consumption: cons,
});

test("Dokončené jízdy, přísná délka a spotřeba v pořadí podle času", () => {
  const results = tripsFrom([
    record(120, 1, 6),
    record(0, 8, 7.2),
    record(360, 2, 6),
    record(240, 9, null),
    { ...record(480, 4, 8), completed: false },
    { ...record(600, 2, 5), trip_end: null },
  ]);
  assert.equal(results.length, 4);
  assert.deepEqual(
    economy(results, 1, 7).map((t) => t.trip_consumption),
    [7.2, 6],
  );
  assert.equal(economy(results, 1, 1)[0].trip_distance, 2);
});
test("Změna času a pozdní příchod dat, přesné hranice, nuly a duplicity", () => {
  const { samples } = measurements(
    [
      row(-1, 5, 14),
      row(240, 0, 14.01),
      row(0, 4, 14),
      row(0, 0, 14),
      row(241, 1, 14),
      row(150, 10, 14.005, 6),
    ],
    trip,
  );
  assert.deepEqual(
    samples.map((s) => s.time),
    [start, start + 150000, trip.end],
  );
  assert.deepEqual(
    samples.map((s) => s.v),
    [0, 10, 0],
  );
  assert.equal(samples[1].point, undefined);
});
test("Odhad podle staré historie nikdy nebarví trasu", () => {
  const state = row(1, 30, 14);
  delete state.attributes.speed_time;
  const legacy = measurements([state], trip);
  assert.ok(legacy.approximate);
  assert.equal(legacy.samples[0].point, undefined);
  assert.equal(measurements([state, row(10, 45, 14)], trip).samples.length, 1);
});
test("Geometrie, chybné řetězce a rozdělení rychlosti", () => {
  assert.deepEqual(decodeRoute("_p~iF~ps|U_ulLnnqC_mqNvxq`@"), [
    [38.5, -120.2],
    [40.7, -120.95],
    [43.252, -126.453],
  ]);
  assert.deepEqual(decodeRoute("?????"), []);
  assert.equal(new Set([0, 30, 60, 90].map((v) => speedColor(v))).size, 4);
});
test("Odmítnutí vzdáleného GPS bodu, mezer a nereálných přesunů", () => {
  const route = [
    [50, 14],
    [50, 14.001],
    [50, 14.002],
    [50, 14.004],
    [50, 14.02],
  ];
  const { samples } = measurements(
    [
      row(0, 30, 14),
      row(10, 50, 14.002),
      row(20, 40, 13),
      row(30, 60, 14.003),
      row(100, 50, 14.004),
      row(110, 40, 14.02),
    ],
    trip,
  );
  const lines = matchRoute(route, samples);
  assert.equal(lines.length, 1);
  assert.deepEqual([lines[0].from.v, lines[0].to.v], [30, 50]);
  assert.equal(lines[0].points.length, 3);
  assert.equal(samples[2].mapPoint, undefined);
});
test("Sdílení jedné žádosti pro karty vozu, stará odpověď nepřepíše novou", async () => {
  const id = "device_tracker.auto",
    calls = [],
    history = [];
  const hass = {
    connection: {},
    callWS: async (q) => {
      if (q.service === "get_trip_history")
        return new Promise((done) => history.push((rows) => done(stored(id, rows[0]))));
      calls.push(q);
      return { response: { [id]: { trips: [record(120, 12, 8), record(0, 10, 6)] } } };
    },
  };
  const cards = ["jizdy", "rychlost"].map((kind) => ({ hass, kind, render: () => {} }));
  const feed = subscribe(cards[0], id);
  assert.equal(feed, subscribe(cards[1], id));
  try {
    await feed.load();
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].service_data, {
      limit: 10,
      completed_only: true,
      offset: 0,
    });
    history[0]([[row(125, 12, 14)]]);
    await new Promise((resolve) => setImmediate(resolve));
    const previous = feed.current;
    const changed = feed.select(feed.trips[1]);
    assert.equal(feed.current, previous);
    assert.equal(feed.samples[0].v, 12);
    const latest = feed.select(feed.trips[0]);
    history[2]([[row(125, 18, 14)]]);
    await latest;
    history[1]([[row(5, 48, 14)]]);
    await changed;
    assert.equal(feed.samples[0].v, 18);
  } finally {
    cards.forEach((c) => feed.detach(c));
  }
});
test("Živá karta spojí historii s novým bodem a vynechá GPS z předchozí jízdy", async () => {
  const id = "device_tracker.auto",
    states = { [id]: row(20, 40, 14.002) };
  let finish;
  const card = {
    entity: id,
    render: () => {},
    hass: {
      states,
      callWS: async (q) =>
        q.service === "get_trip_history"
          ? new Promise((done) => (finish = (rows) => done(stored(id, rows[0]))))
          : {
              response: {
                [id]: { trips: [{ active: true, completed: false, trip_start: iso(0) }] },
              },
            },
    },
  };
  const live = (card.feed = new LiveTrack(card.hass, id, { last_changed: iso(10) }));
  const loading = live.open();
  await Promise.resolve();
  live.update();
  states[id] = row(30, 50, 14.003);
  live.update();
  finish([[row(-100, 0, 13), row(0, 20, 14), row(10, 35, 14.001), row(20, 40, 14.002)]]);
  await loading;
  assert.equal(live.route.length, 4);
  assert.equal(live.start, start);
  assert.equal(live.v, 50);
  live.detach();
});

test("Přejmenované entity se párují jen k vlastnímu vozu a čtou aktuální stavy", () => {
  const id = "device_tracker.poloha";
  const status = (device_id, entity_id) => ({
    translation_key: "driving",
    platform: "chytre_auto",
    device_id,
    entity_id,
  });
  const hass = {
    entities: {
      [id]: { device_id: "a" },
      probe: status("a", "probe"),
      other: status("b", "other"),
    },
    states: { probe: { state: "off" }, other: { state: "on" } },
  };
  assert.equal(related(hass, id).driving.state, "off");
  hass.states.probe = { state: "on" };
  assert.equal(related(hass, id).driving.state, "on");
  hass.entities = { ...hass.entities, probe: status("a", "new_id") };
  hass.states.new_id = { state: "off" };
  assert.equal(related(hass, id).driving.state, "off");
});

test("Živá mapa po probuzení doplní chybějící část a ignoruje starou otevřenou cestu", async () => {
  const id = "device_tracker.auto",
    states = { [id]: row(20, 40, 14.002) };
  let count = 0;
  const card = {
    entity: id,
    render: () => {},
    hass: {
      states,
      callWS: async (q) =>
        q.service === "get_trip_history"
          ? stored(id, [row(10, 30, 14.001), ...(++count === 2 ? [row(50, 50, 14.005)] : [])])
          : {
              response: {
                [id]: { trips: [record(-100, 8, 6), { completed: false, trip_start: iso(-600) }] },
              },
            },
    },
  };
  const live = (card.feed = new LiveTrack(card.hass, id, { last_changed: iso(10) }));
  try {
    await live.open();
    assert.equal(live.start, start + 10000);
    assert.equal(live.route.length, 2);
    states[id] = row(80, 40, 14.008);
    live.update();
    assert.equal(live.segments.length, 2);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(count, 2);
    assert.equal(live.route.length, 4);
    assert.equal(live.segments.length, 1);
  } finally {
    live.detach();
  }
});

test("Stejná silnice v opačném směru zachová správné pořadí barev i přerušení", () => {
  const { positions, samples } = measurements(
    [row(0, 20, 14), row(10, 20, 14.001), row(20, 50, 14), row(70, 50, 14.001), row(80, 85, 14)],
    trip,
  );
  const track = recordedRoute(positions, samples);
  assert.equal(track.segments.length, 2);
  assert.deepEqual(
    track.lines.map(({ from, to }) => [from.v, to.v]),
    [
      [20, 20],
      [20, 50],
      [50, 85],
    ],
  );
  assert.deepEqual(track.lines[1].points, [
    [50, 14.001],
    [50, 14],
  ]);
});

function liveCard() {
  const entity = "device_tracker.vozidlo";
  const entries = {
    [entity]: "location",
    trip: "driving",
    parking: "parked",
  };
  const entities = Object.fromEntries(
    Object.entries(entries).map(([id, key]) => [
      id,
      { entity_id: id, platform: "chytre_auto", device_id: "car", translation_key: key },
    ]),
  );
  const states = {
    [entity]: row(0, 0, 14),
    trip: { state: "off" },
    parking: { state: "on" },
  };
  return {
    entity,
    config: { name: "Vůz" },
    hass: { entities, states },
    render() {
      this.html = liveView(this);
    },
    fmt: { time: () => "10:00", seconds: () => "10:00:24" },
  };
}

test("Parkování ukáže jeden bod bez trasy, časů, rychlosti a stahování historie", () => {
  const card = liveCard();
  let requests = 0;
  card.hass.callWS = () => {
    requests++;
  };
  updateLive(card);
  assert.match(card.html, /Zaparkováno/);
  assert.match(card.html, /map-slot/);
  assert.doesNotMatch(card.html, /GPS|legend|km\/h|10:00/);
  assert.deepEqual(card.feed.route, [[50, 14]]);
  const original = card.feed.route;
  const feed = card.feed;
  const html = card.html;
  let renders = 0;
  const render = card.render.bind(card);
  card.render = () => {
    renders++;
    render();
  };
  card.hass.states[card.entity] = row(1, 0, 14);
  updateLive(card);
  assert.equal(card.feed, feed);
  assert.equal(card.feed.tracker, card.hass.states[card.entity]);
  assert.equal(card.feed.route, original);
  assert.equal(card.html, html);
  assert.equal(renders, 0);
  card.hass.states[card.entity] = row(2, 0, 14.01);
  updateLive(card);
  assert.deepEqual(card.feed.route, [[50, 14.01]]);
  assert.equal(renders, 1);
  assert.equal(requests, 0);
});

test("Bez stavu jízdy zůstane známá poloha, neplatné souřadnice se nezobrazí", () => {
  const card = liveCard();
  card.hass.states.trip.state = "unknown";
  card.hass.states.parking.state = "unknown";
  updateLive(card);
  assert.match(card.html, /Poslední známá poloha/);
  assert.doesNotMatch(card.html, /Zaparkováno/);
  for (const [latitude, longitude] of [
    [0, 0],
    [null, 15],
    [50, 184],
    [89, 10],
    [50, undefined],
  ]) {
    card.hass.states[card.entity] = { state: "unknown", attributes: { latitude, longitude } };
    updateLive(card);
    assert.match(card.html, /Poloha vozu není dostupná/);
    assert.doesNotMatch(card.html, /map-slot/);
  }
});

test("Po dojezdu nevrátí opožděná historie starou trasu a nová jízda začne znovu", async () => {
  const card = liveCard(),
    states = card.hass.states;
  let finish;
  let wait = true;
  card.hass.callWS = async (q) =>
    q.service === "get_trip_history"
      ? wait
        ? new Promise((done) => (finish = (rows) => done(stored(card.entity, rows[0]))))
        : stored(card.entity, [])
      : {
          response: {
            [card.entity]: { trips: [{ active: true, trip_start: states.trip.last_changed }] },
          },
        };

  updateLive(card);
  states.trip = { state: "on", last_changed: iso(5) };
  states.parking = { state: "off" };
  states[card.entity] = row(10, 25, 14.002);
  updateLive(card);
  await Promise.resolve();
  assert.match(card.html, /Živá jízda/);
  const first = card.feed;
  states[card.entity] = row(20, 0, 14.003);
  updateLive(card);
  assert.equal(card.feed, first);
  assert.equal(card.feed.route.length, 2);
  states.trip = { state: "off" };
  states.parking = { state: "on" };
  updateLive(card);
  finish([[row(5, 12, 14.001)]]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(card.feed.route, [[50, 14.003]]);
  assert.match(card.html, /Zaparkováno/);
  states.trip = { state: "on", last_changed: iso(30) };
  states.parking = { state: "off" };
  wait = false;
  updateLive(card);
  assert.notEqual(card.feed, first);
  assert.deepEqual(card.feed.route, []);
  states[card.entity] = row(35, 21, 14.005);
  updateLive(card);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(card.feed.route, [[50, 14.005]]);
  card.feed.detach(card);
});

test("Přiblížení drží bod pod kurzorem a tažení posouvá o stejný počet pixelů", () => {
  const view = Object.assign(Object.create(TripMap.prototype), {
    node: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) },
    z: 10,
    center: [0.5, 0.5],
    frame: 1,
  });
  const world = ([x, y]) => [
    view.center[0] + (x - 400) / (256 * 2 ** view.z),
    view.center[1] + (y - 300) / (256 * 2 ** view.z),
  ];
  const anchor = [300, 211],
    target = [490, 319],
    point = world(anchor);
  view.move(anchor, anchor, 1);
  assert.equal(view.z, 11);
  assert.deepEqual(world(anchor), point);
  view.move(anchor, target, 0);
  assert.deepEqual(world(target), point);
  view.move(target, target, 12);
  assert.equal(view.z, 19);
  view.move(target, target, -25);
  assert.equal(view.z, 1);
});

const counters = (s, fuel, km, offset = 0) => ({
  state: "not_home",
  attributes: {
    fuel_total_l: fuel,
    fuel_time: iso(s),
    odometer_km: km,
    odometer_time: iso(s + offset),
  },
});
const now = start + 120000;
test("Živé litry odečtou počáteční hodnotu včetně pozdních zpráv a nul", () => {
  const data = [
    counters(-90, 36, 1100),
    counters(120, 39.25, 1105),
    counters(-5, 39, 1100),
    counters(100, 39.1, 1103),
    counters(125, 40, 1110),
  ];
  const res = liveFuel(data, start, now, null, start - 10000, 9);
  assert.equal(res.source, "counter");
  assert.equal(res.litres, 0.25);
  assert.equal(res.average, 5);
  assert.equal(liveFuel([counters(0, 0, 0), counters(100, 0.25, 5)], start, now).litres, 0.25);
  const delayed = liveFuel([counters(-1, 10, 5), counters(120, 10.5, 10, -70)], start, now);
  assert.equal(delayed.litres, 0.5);
  assert.equal(delayed.average, null);
});
test("Reset čítače a data z předchozí cesty nezpůsobí chybný součet", () => {
  const first = counters(-120, 10, 100);
  const last = counters(120, 11, 101);
  assert.equal(liveFuel([first, counters(10, 0.01, 100), last], start, now), null);
  assert.equal(liveFuel([first, last], start, now, null, start - 5000), null);
  assert.equal(liveFuel([counters(20, 10, 100), last], start, now), null);
  assert.equal(liveFuel([first, last], start, now + 180000), null);
  assert.equal(liveFuel([last], start, now, { start_odometer_km: 0 }, undefined, 8), null);
});
test("Bez čítače má přednost aktuální cesta, dlouhodobý průměr je označený odhad", () => {
  const data = [counters(100, null, 105)];
  const t = { trip_distance: 4.5, trip_consumption: 6, trip_fuel_used: 0.27 };
  assert.equal(liveFuel([], start, now, t, null, 8).litres, 0.27);
  const fromTrip = liveFuel(data, start, now, { ...t, start_odometer_km: 100 }, null, 8);
  assert.deepEqual(fromTrip, { litres: 0.3, average: 6, source: "trip" });
  const estimate = liveFuel(data, start, now, { start_odometer_km: 100 }, null, 8);
  assert.match(fuelSummary(estimate), /Odhad za jízdu/);
  assert.match(fuelSummary(estimate), /0,40 l/);
  assert.match(fuelSummary(estimate), /Průměr vozu/);
  assert.equal(liveFuel([], start, now, null, null, 8), null);
  assert.equal(litres(null), "—");
  assert.equal(litres(0.002), "&lt; 0,01 l");
  assert.equal(litres(1.247), "1,25 l");
});
test("Po otevření během jízdy použije archiv stav před startem, parkování palivo skryje", async () => {
  const card = liveCard();
  const states = card.hass.states;
  let request;
  states.trip = { state: "on", last_changed: iso(0) };
  states.parking = { state: "off" };
  const startMs = Date.now() - 120000;
  const state = (dt, fuel, km) => ({
    state: "not_home",
    attributes: {
      fuel_total_l: fuel,
      odometer_km: km,
      fuel_time: new Date(startMs + dt).toISOString(),
      odometer_time: new Date(startMs + dt).toISOString(),
    },
  });
  states[card.entity] = state(115000, 102.5, 4005);
  card.hass.callWS = async (q) => {
    if (q.service === "get_trip_history") {
      request = q.service_data;
      return stored(card.entity, [state(-5000, 102, 4000)]);
    }
    return {
      response: {
        [card.entity]: { trips: [{ active: true, trip_start: new Date(startMs).toISOString() }] },
      },
    };
  };
  updateLive(card);
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(request.live, true);
    assert.match(card.html, /0,50 l/);
    assert.match(card.html, /10,0 l\/100 km/);
  } finally {
    states.trip = { state: "off" };
    states.parking = { state: "on" };
    updateLive(card);
  }
  assert.doesNotMatch(card.html, /trip-fuel|Palivo za jízdu/);
});

test("Stupnice má 180 odstínů a rychlosti mimo rozsah zůstávají číselně zachované", () => {
  assert.equal(new Set(Array.from({ length: 180 }, (_, i) => speedColor(i + 1))).size, 180);
  assert.equal(speedColor(0), speedColor(1));
  assert.equal(speedColor(205), speedColor(180));
  assert.equal(sampleSpeed({ v: 205 }), "205 km/h");
  assert.doesNotMatch(legend(0), /gradient/);
  assert.match(legend(0), /class="legend spectrum"/);
  assert.match(legend(0), /Trasa bez časově spárované rychlosti/);
  assert.match(legend(0, 130), />130<\/span>/);
  const t = { ...trip },
    card = {
      width: 400,
      pad: 15,
      fmt: { period: () => "", time: () => "", seconds: () => "" },
      feed: {
        trips: [t],
        current: t,
        samples: [
          { time: start, v: 10 },
          { time: start + 10000, v: 200 },
        ],
      },
    };
  const chart = graph(card);
  for (const [v, c] of speedStops) {
    assert.equal(speedColor(v), c);
    assert.ok(legend(1).includes(c));
    assert.ok(chart.includes(c));
  }
});

test("Dynamická barva skončí na naměřeném maximu a pevná nad ním zůstane červená", () => {
  const red = speedStops.at(-1)[1];
  assert.equal(speedColor(86.75, 86.75), red);
  assert.notEqual(speedColor(49, 86.75), red);
  assert.equal(speedColor(125, 75), red);
  assert.equal(speedColor(75, 75), red);
  assert.equal(speedColor(0, 0.5), speedStops[0][1]);
  assert.equal(speedColor(0.5, 0.5), red);
  assert.equal(sampleColor(125, 110, 75), OVER_LIMIT_COLOR);
  assert.deepEqual(scaledSpeedStops(86.75).at(-1), [86.75, red]);
  assert.match(legend(true, 86.75), />87<\/span>/);
  assert.match(legend(true, 135.97), /do 136"/);
  assert.doesNotMatch(legend(true, 135.97), /135,97/);
  const wide = speedLegendTicks(135.97, 900);
  const narrow = speedLegendTicks(135.97, 210);
  assert.deepEqual(wide.slice(0, 4), [1, 10, 20, 30]);
  assert.ok(narrow.length < wide.length);
  assert.ok(narrow.slice(1, -1).every((tick) => tick % 10 === 0));
  assert.equal(narrow.at(-1), 135.97);
  assert.doesNotMatch(legend(true, 135.97, 900), />23</);
  assert.equal(measuredPeak([{ v: 8 }, { v: 86.75 }, { v: 26 }, { v: NaN }]), 86.75);
});

test("Živá mapa používá vlastní pevnou stupnici nebo průběžné maximum", () => {
  const card = { kind: "zive", feed: { speedPeak: 89.35, trip: { trip_max_speed: 113 } } };
  const map = Object.assign(Object.create(TripMap.prototype), { card });
  assert.equal(map.colorMaximum, 180);
  card.speedScale = { mode: "fixed", maximum: 90 };
  assert.equal(map.colorMaximum, 90);
  assert.equal(speedColor(99, map.colorMaximum), speedStops.at(-1)[1]);
  card.speedScale = { mode: "dynamic" };
  assert.equal(map.colorMaximum, 89.35);
  card.feed.speedPeak = 135.97;
  assert.equal(speedColor(135.97, map.colorMaximum), speedStops.at(-1)[1]);
  assert.match(legend(true, map.colorMaximum), />136<\/span>/);
});

test("Graf používá stupnici Knihy jízd stejného vozu a vykreslí i rychlost nad maximem stupnice", () => {
  const id = "device_tracker.poloha",
    hass = { connection: {} };
  const book = { kind: "jizdy", hass, speedScale: { mode: "fixed", maximum: 75 }, render() {} };
  const chart = {
    kind: "rychlost",
    hass,
    width: 390,
    pad: 14,
    fmt: { period: () => "", time: () => "", seconds: () => "" },
    render() {
      if (this.feed?.current) this.html = graph(this);
    },
  };
  const other = { ...chart };
  const feed = subscribe(book, id);
  chart.feed = subscribe(chart, id);
  other.feed = subscribe(other, "device_tracker.jiny");
  try {
    feed.current = { ...trip, trip_max_speed: 128 };
    feed.trips = [feed.current];
    feed.samples = [
      { time: start, v: 10 },
      { time: start + 10000, v: 86.75 },
    ];
    feed.speedPeak = measuredPeak(feed.samples);
    chart.render();
    assert.equal(feed.colorMaximum, 75);
    assert.equal(other.feed.colorMaximum, 180);
    assert.equal(chart.chart.colorMaximum, 75);
    assert.ok(chart.chart.y(86.75) >= 36);
    assert.ok(chart.chart.y(86.75) < chart.chart.y(75));
    book.speedScale = { mode: "dynamic", maximum: 75 };
    feed.useBookScale(book);
    assert.equal(chart.chart.colorMaximum, 86.75);
    assert.match(chart.html, /87 km\/h/);
    assert.match(chart.html, new RegExp('y2="' + chart.chart.y(86.75) + '"'));
    feed.speedPeak = 45;
    chart.render();
    assert.equal(chart.chart.colorMaximum, 45);
    feed.detach(book);
    assert.equal(chart.chart.colorMaximum, 180);
  } finally {
    feed.detach(book);
    feed.detach(chart);
    other.feed.detach(other);
  }
});
test("Po sekundách mezi měřeními, bez zkrácení zatáčky a bez změny uložených dat", () => {
  const { samples } = measurements([row(0, 20, 14), row(10, 80, 14.001)], trip);
  const route = [
    [50, 14],
    [50.0004, 14],
    [50.0004, 14.001],
    [50, 14.001],
  ];
  const lines = matchRoute(route, samples);
  const saved = structuredClone(samples);
  const values = timeline(samples, lines);
  assert.deepEqual(samples, saved);
  assert.equal(values.length, 11);
  assert.equal(values[0], samples[0]);
  assert.equal(values[10], samples[1]);
  assert.equal(sampleSpeed(values[0]), "20 km/h");
  assert.equal(sampleSpeed(values[5]), "≈ 50 km/h");
  assert.equal(values[5].time, start + 5000);
  assert.ok(Math.abs(values[5].mapPoint[0] - 50.0004) < 1e-8);
  assert.ok(Math.abs(values[5].mapPoint[1] - 14.0005) < 1e-8);
  assert.equal(sampleAt(values, start + 4999), values[5]);
  assert.equal(sampleAt(values, start + 13000), null);
});
test("Graf využije přidělenou výšku a zachová vodorovnou osu i rychlostní limit", () => {
  const card = {
    width: 460,
    plotWidth: 420,
    plotHeight: 90,
    fmt: formatter({}),
    feed: {
      current: trip,
      trips: [trip],
      samples: [
        { time: start, v: 50 },
        { time: start + 10000, v: 100 },
      ],
    },
    speedLimit: 80,
  };
  assert.match(graph(card), /viewBox="0 0 420 90"/);
  const x = card.chart.x(start + 10000);
  const low = card.chart.y(0);
  card.plotHeight = 250;
  assert.match(graph(card), /viewBox="0 0 420 250"/);
  assert.equal(card.chart.x(start + 10000), x);
  assert.equal(card.chart.y(0) - low, 160);
  assert.equal(card.chart.limit, 80);
});

test("Graf protne limit ve stejném čase jako trasa, přesná rovnost je v pořádku", () => {
  const { samples, positions } = measurements(
    [
      row(0, 70, 14),
      row(10, 110, 14.001),
      row(20, 90, 14.002),
      row(30, 90, 14.003),
      row(40, 90.01, 14.004),
      row(50, 89.99, 14.005),
    ],
    trip,
  );
  const { lines } = recordedRoute(positions, samples);
  const before = structuredClone(samples);
  const runs = overLimitRuns(samples, 90);
  assert.deepEqual(
    runs.map((run) => run.map((s) => [(s.time - start) / 1000, s.v])),
    [
      [
        [5, 90],
        [10, 110],
        [20, 90],
      ],
      [
        [30, 90],
        [40, 90.01],
        [45, 90],
      ],
    ],
  );
  const sections = speedSections(lines, samples, 90);
  assert.equal(sections.count, runs.length);
  assert.equal(runs[0][0].time, start + sections.lines[0].fractions[0] * 10000);
  assert.equal(runs[1].at(-1).time, start + 40000 + sections.lines.at(-1).fractions.at(-1) * 10000);
  assert.deepEqual(samples, before);
  assert.equal(sampleColor(90, 90), speedColor(90));
  assert.equal(sampleColor(90.01, 90), OVER_LIMIT_COLOR);
  assert.equal(sampleColor(110, null), speedColor(110));
  assert.deepEqual(overLimitRuns(samples, 110), []);
  assert.deepEqual(overLimitRuns(samples, 0), [samples]);
});

test("Graf zohlední rychlost bez GPS, mezeru přes 45 s nezabarví a ukáže i limit nad maximem", () => {
  const samples = [
    [0, 100],
    [10, 110],
    [60, 120],
    [70, 90],
    [80, 90],
    [140, 95],
  ].map(([sec, v]) => ({ time: start + 1000 * sec, v }));
  const card = {
    width: 320,
    pad: 14,
    fmt: { period: () => "", time: () => "", seconds: () => "" },
    feed: { trips: [trip], current: trip, samples: timeline(samples, []) },
    speedLimit: 90,
  };
  const html = graph(card);
  assert.match(html, /class="speed-threshold"/);
  assert.equal(html.match(/class="speed-gap"/g)?.length, 2);
  assert.equal(html.match(/fill="url\(#fade\)"/g)?.length, 2);
  assert.match(html, /limit 90 km\/h/);
  assert.equal(html.match(/class="over-limit"/g)?.length, 2);
  assert.ok(html.includes('r="2.6" fill="' + OVER_LIMIT_COLOR + '"'));
  assert.equal(card.chart.limit, 90);
  card.feed.bookLimit = 180;
  const high = graph(card);
  assert.ok(card.chart.y(180) >= 36);
  assert.match(high, /limit 180 km\/h/);
  assert.doesNotMatch(high, /class="over-limit"/);
  card.feed.bookLimit = null;
  assert.doesNotMatch(graph(card), /speed-threshold|over-limit/);
  card.feed.bookLimit = 0;
  assert.match(graph(card), /limit 0 km\/h/);
});

test("Kniha sdílí limit jen s grafy svého vozu, bez načítání historie", () => {
  const hass = { connection: {}, callWS: () => assert.fail("Změna limitu nesmí načítat data") };
  const book = {
    kind: "jizdy",
    hass,
    speedLimit: 90,
    render() {
      assert.fail("Mapa se při psaní nepřekresluje celá");
    },
  };
  const chart = {
    kind: "rychlost",
    hass,
    render() {
      this.value = this.feed.bookLimit;
    },
  };
  const other = { ...chart };
  const id = "device_tracker.poloha";
  const feed = (chart.feed = subscribe(chart, id));
  other.feed = subscribe(other, "device_tracker.jiny");
  try {
    subscribe(book, id);
    assert.equal(chart.value, 90);
    book.speedLimit = 0;
    feed.useBookLimit(book);
    assert.equal(chart.value, 0);
    book.speedLimit = null;
    feed.useBookLimit(book);
    assert.equal(chart.value, null);
    assert.equal(other.value, undefined);
    assert.equal(other.feed.bookLimit, undefined);
    feed.detach(book);
    assert.equal(chart.value, undefined);
  } finally {
    if (feed.cards.has(book)) feed.detach(book);
    feed.detach(chart);
    other.feed.detach(other);
  }
});

test("Limit 90 akceptuje přesně 90 a rozhoduje před zaokrouhlením", () => {
  const values = [82, 90, 90, 89.99, 90.01, 91, 90, 90, 90.4, 90];
  const { samples, positions } = measurements(
    values.map((v, i) => row(10 * i, v, 14 + i * 0.001)),
    trip,
  );
  const { lines } = recordedRoute(positions, samples);
  const all = timeline(samples, lines);
  const before = structuredClone({ lines, all });
  const result = speedSections(lines, all, 90);
  assert.equal(result.count, 2);
  assert.equal(result.lines.length, 5);
  assert.equal(result.isolated.length, 0);
  assert.equal(result.lines[0].fractions[0], 0.5);
  assert.ok(Math.abs(result.lines[0].points[0][1] - 14.0035) < 1e-10);
  assert.equal(result.lines.at(-1).to.v, 90);
  assert.equal(sampleSpeed(samples[4], 90), "90,01 km/h");
  assert.equal(sampleSpeed(samples[1], 90), "90 km/h");
  assert.equal(sampleSpeed({ v: 90.0001 }, 90), "> 90 km/h");
  assert.deepEqual(speedSections(lines, all, 91), { count: 0, lines: [], isolated: [] });
  assert.deepEqual({ lines, all }, before);
});

test("Zvýraznění začíná i končí v zatáčce na správném místě původní trasy", () => {
  const route = [
    [50, 14],
    [50.0004, 14],
    [50.0004, 14.001],
    [50, 14.001],
  ];
  for (const [a, b] of [
    [80, 100],
    [100, 80],
  ]) {
    const { samples } = measurements([row(0, a, 14), row(10, b, 14.001)], trip);
    const lines = matchRoute(route, samples);
    const section = speedSections(lines, timeline(samples, lines), 90);
    assert.equal(section.count, 1);
    const { points, fractions } = section.lines[0];
    const index = a > 90 ? points.length - 1 : 0;
    assert.equal(fractions[index], 0.5);
    assert.ok(Math.abs(points[index][0] - 50.0004) < 1e-8);
    assert.ok(Math.abs(points[index][1] - 14.0005) < 1e-8);
    assert.ok(points.some((p) => p[0] === 50.0004 && p[1] === (a > 90 ? 14 : 14.001)));
  }
});

test("Výpadek GPS nezaloží úsek, osamocená rychlost se zvýrazní jen s polohou", () => {
  const { samples, positions } = measurements(
    [
      row(0, 90, 14),
      row(10, 110, 14.001),
      row(20, 105, 14.002, 7),
      row(30, 99, 14.003),
      row(90, 115, 14.005),
      row(100, 120, 14.006),
    ],
    trip,
  );
  const { lines } = recordedRoute(positions, samples);
  const selected = speedSections(lines, timeline(samples, lines), 90);
  assert.equal(selected.count, 2);
  assert.equal(selected.lines.length, 2);
  assert.deepEqual(selected.isolated, [samples[3]]);
  assert.equal(selected.lines[0].fractions[0], 0);
  assert.equal(selected.lines[1].from, samples[4]);
  assert.deepEqual(speedSections([], samples, 110).isolated, [samples[4], samples[5]]);
  const same = measurements([row(0, 90, 14), row(10, 91, 14)], trip);
  const fixed = recordedRoute(same.positions, same.samples);
  assert.deepEqual(speedSections(fixed.lines, same.samples, 90), {
    count: 0,
    lines: [],
    isolated: [same.samples[1]],
  });
});

test("Zastavení, překročení limitu nad 180 a samostatné průjezdy", () => {
  const { samples, positions } = measurements(
    [row(0, 0, 14), row(10, 190, 14.001), row(20, 180, 14.002), row(30, 200, 14.003)],
    trip,
  );
  const { lines } = recordedRoute(positions, samples);
  assert.equal(speedSections(lines, samples, 0).count, 1);
  assert.equal(speedSections(lines, samples, 180).count, 2);
  assert.equal(speedSections(lines, samples, 190).count, 1);
  assert.equal(speedSections(lines, samples, 200).count, 0);
});

test("Ukazatel rychlosti používá stupnici a barvu auta a při chybějícím údaji zmizí", () => {
  const marker = { style: {} };
  const map = Object.assign(Object.create(TripMap.prototype), {
    card: { kind: "jizdy", feed: { colorMaximum: 101 }, speedLimit: 80 },
    speedMarker: marker,
  });
  const point = [50, 14];
  map.updateSpeedMarker({ mapPoint: point, v: 51 });
  assert.equal(marker.hidden, false);
  assert.equal(marker.style.left, "50%");
  assert.equal(marker.style.backgroundColor, speedColor(51, 101));
  map.updateSpeedMarker({ mapPoint: point, v: 0 });
  assert.equal(marker.style.left, "0%");
  map.updateSpeedMarker({ mapPoint: point, v: 130 });
  assert.equal(marker.style.left, "100%");
  assert.equal(marker.style.backgroundColor, OVER_LIMIT_COLOR);
  for (const sample of [null, { mapPoint: point }, { v: 51 }]) {
    map.updateSpeedMarker(sample);
    assert.equal(marker.hidden, true);
  }
});

test("Ukazatel rychlosti při přehrávání postupuje i mezi sekundovými vzorky", () => {
  const marker = { style: {} };
  const map = Object.assign(Object.create(TripMap.prototype), {
    card: { kind: "jizdy", feed: { colorMaximum: 101 }, speedLimit: 61 },
    speedMarker: marker,
  });
  const { samples, positions } = measurements([row(0, 51, 14), row(10, 91, 14.001)], trip);
  const values = timeline(samples, recordedRoute(positions, samples).lines);
  for (const [offset, expected] of [
    [2250, 60],
    [2500, 61],
    [2750, 62],
  ]) {
    const sample = playbackSampleAt(positions, values, start + offset);
    map.updateSpeedMarker(sample);
    assert.equal(sample.v, expected);
    assert.equal(marker.style.left, expected - 1 + "%");
    assert.equal(marker.style.backgroundColor, sampleColor(expected, 61, 101));
  }
});

test("Zvětšená mapa vrací stejnou sekundu i uprostřed dlouhého úseku", () => {
  const { samples, positions } = measurements([row(0, 40, 14), row(10, 60, 14.001)], trip);
  const values = timeline(samples, recordedRoute(positions, samples).lines);
  const edges = [[[-200, 80], [800, 80], start, start + 10000]];
  assert.equal(pickTrack([], edges, values, 300, 85, 15).selected, values[5]);
  assert.equal(pickTrack([], edges, values, 300, 105, 15).selected, null);
  assert.equal(pickTrack([[50, 150, values[0]]], edges, values, 51, 150, 15).selected, values[0]);
  assert.equal(values[5].v, 50);
  assert.ok(Math.abs(values[5].mapPoint[1] - 14.0005) < 1e-8);
});
test("Kurzor vybírá nejbližší úsek i 29 pixelů od trasy", () => {
  const samples = [
    { time: start, v: 50 },
    { time: start + 10000, v: 90 },
  ];
  let picked;
  const map = Object.assign(Object.create(TripMap.prototype), {
    node: { getBoundingClientRect: () => ({ left: 100, top: 100 }) },
    card: { kind: "jizdy", feed: { highlight: (sample) => (picked = sample) } },
    points: [],
    edges: [
      [[0, 0], [100, 0], start, start],
      [[0, 44], [100, 44], start + 10000, start + 10000],
    ],
    pickSamples: samples,
  });
  const pointAt = (y, pointerType = "mouse") => {
    map.inspect({
      pointerType,
      clientX: 150,
      clientY: 100 + y,
      target: { closest: () => null },
    });
    return picked;
  };
  assert.equal(pointAt(-29), samples[0]);
  assert.equal(pointAt(-31), null);
  assert.equal(pointAt(26), samples[1]);
  assert.equal(pointAt(-25, "touch"), null);
});

test("Kliknutí nastaví čas na trase přehrávání i bez rychlosti a nepřemostí výpadek GPS", () => {
  const calls = [];
  const positions = [
    {
      time: start,
      point: [0, 0],
      path: {
        points: [
          [0, 0],
          [100, 0],
          [100, 100],
        ],
        fractions: [0, 0.4, 1],
      },
    },
    { time: start + 10000, point: [100, 100] },
    { time: start + 61000, point: [250, 100] },
  ];
  const playbackSample = { time: start + 6000 };
  const map = Object.assign(Object.create(TripMap.prototype), {
    node: { getBoundingClientRect: () => ({ left: 10, top: 20 }) },
    screen: (point) => point,
    card: {
      kind: "jizdy",
      followVehicle: true,
      feed: {
        positions,
        playing: true,
        playbackSample,
        pause: () => calls.push("pause"),
        seek: (time) => calls.push(time),
      },
    },
    points: [],
    edges: [],
    pickSamples: [],
  });
  const clickAt = (x, y) => ({
    pointerType: "mouse",
    clientX: x + 10,
    clientY: y + 20,
    target: { closest: () => null },
  });
  map.inspect(clickAt(100, 50));
  map.inspect(clickAt(175, 100), true);
  assert.deepEqual(calls, []);
  map.inspect(clickAt(100, 50), true);
  assert.deepEqual(calls, ["pause", start + 7000]);
});

test("Pohyb po šedém úseku zachová průběžný čas z GPS a ponechá rychlost neznámou", () => {
  const positions = Array.from({ length: 9 }, (_, i) => ({
    time: start + i * 10000,
    point: [50, i * 10],
  }));
  const samples = [
    { time: start, v: 20, mapPoint: positions[0].point },
    { time: start + 80000, v: 60, mapPoint: positions.at(-1).point },
  ];
  assert.equal(speedGapAt(samples, start), null);
  assert.ok(speedGapAt(samples, start + 500));
  assert.equal(speedGapAt(samples, start + 80000), null);
  assert.equal(playbackSampleAt(positions, samples, start + 500).v, undefined);
  assert.equal(
    playbackSampleAt([positions[0], positions.at(-1)], samples, start + 40000).mapPoint,
    undefined,
  );

  let hover;
  const map = Object.assign(Object.create(TripMap.prototype), {
    node: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
    screen: ([, lon]) => [lon, 0],
    card: {
      kind: "jizdy",
      speedLimit: 50,
      feed: { positions, samples, highlight: (sample) => (hover = sample) },
    },
    points: [[80, 0, samples[1]]],
    edges: [],
    pickSamples: [samples[1]],
  });
  for (const x of [51, 63, 76]) {
    map.inspect({
      pointerType: "mouse",
      clientX: x,
      clientY: 0,
      target: { closest: () => null },
    });
    assert.equal(hover.time, start + x * 1000);
    assert.deepEqual(hover.mapPoint, [50, x]);
    assert.equal(hover.v, undefined);
  }
});

test("Mezera přes 45 sekund nepřidá žádné rychlosti, chybějící GPS nevytvoří polohu", () => {
  const { samples, positions } = measurements(
    [row(0, 20, 14), row(10, 30, 14.001, 7), row(56, 60, 14.003)],
    trip,
  );
  const values = timeline(samples, recordedRoute(positions, samples).lines);
  assert.equal(values.length, 12);
  assert.equal(values[5].v, 25);
  assert.equal(values[5].mapPoint, undefined);
  assert.equal(sampleAt(values, start + 27000), null);
  assert.equal(sampleAt([], start), null);
});
test("Karty sdílejí bod v obou směrech jen pro stejnou entitu a po změně jízdy jej smažou", async () => {
  const id = "device_tracker.poloha";
  const hass = {
    connection: {},
    callWS: async () => stored(id, [row(0, 10, 14), row(10, 30, 14.001)]),
  };
  const card = (kind) => ({
    hass,
    kind,
    render() {},
    highlight(s, follow) {
      this.value = s;
      this.follow = follow;
    },
  });
  const map = card("jizdy"),
    chart = card("rychlost"),
    other = card("jizdy");
  const feed = subscribe(map, id),
    chartFeed = subscribe(chart, id),
    second = subscribe(other, "device_tracker.druhy");
  try {
    await feed.select(trip);
    chartFeed.highlight(chartFeed.samples[5], true);
    assert.equal(map.value.v, 20);
    assert.equal(map.follow, true);
    assert.equal(other.value, undefined);
    feed.highlight(feed.samples[9]);
    assert.equal(chart.value.time, start + 9000);
    assert.equal(chart.follow, false);
    await feed.select({ ...trip, start: start + 300000, end: start + 400000 });
    assert.equal(feed.hover, null);
    assert.equal(feed.samples.length, 0);
  } finally {
    feed.detach(map);
    feed.detach(chart);
    second.detach(other);
  }
});

test("Přehled nahradí tachometr dobou jízdy a kilometry nebo časem zaparkování", () => {
  const id = "device_tracker.vuz";
  const states = {
    [id]: { state: "home", attributes: {} },
    "binary_sensor.jede": { state: "on" },
    "binary_sensor.parkuje": { state: "off" },
    "sensor.zaparkoval": { state: "unknown" },
    "sensor.konec": { state: "2026-03-29T11:00:00Z" },
    "sensor.tachometr": { state: "56280" },
  };
  const entities = Object.fromEntries(
    [
      [id, "location"],
      ["binary_sensor.jede", "driving"],
      ["binary_sensor.parkuje", "parked"],
      ["sensor.zaparkoval", "parked_since"],
      ["sensor.konec", "trip_end"],
      ["sensor.tachometr", "odometer"],
    ].map(([entity_id, translation_key]) => [
      entity_id,
      { entity_id, device_id: "a", platform: "chytre_auto", translation_key },
    ]),
  );
  const hass = { states, entities, config: { time_zone: "Europe/Prague" } };
  const card = {
    hass,
    entity: id,
    config: {},
    fmt: formatter(hass),
    feed: {
      start: Date.now() - 15000,
      distance: 4.5,
      distanceEstimated: true,
    },
  };
  assert.equal(driveClock(0, 4323000), "1:12:03");
  const active = overview(card);
  assert.match(active, /Čas a vzdálenost/);
  assert.match(active, /class="drive-clock">0:\d{2}/);
  assert.match(active, /≈ 4,5 km/);
  assert.doesNotMatch(active, /Tachometr|56280/);
  states["binary_sensor.jede"] = { state: "off" };
  states["binary_sensor.parkuje"] = { state: "on" };
  states["sensor.zaparkoval"] = { state: "2026-03-29T11:15:00Z" };
  assert.match(overview(card), /Zaparkováno od<\/span><b>[^<]+ 13:15/);
  states["sensor.zaparkoval"] = { state: "unavailable" };
  assert.match(overview(card), /Konec poslední jízdy<\/span><b>[^<]+ 13:00/);
});

test("Přehled období váží kilometry a nepočítá prázdné dny jako nulu", () => {
  const empty = { count: 0, distance: null, litres: null, missing: 1 };
  assert.equal(periodStats([empty]).average, null);
  assert.deepEqual(
    periodStats([
      empty,
      { count: 2, distance: 20, litres: 2 },
      { count: 1, distance: 80, litres: 4 },
    ]),
    { count: 3, distance: 100, litres: 6, average: 6, missing: 1 },
  );
});
test("Měsíční karta používá souhrny z archivu bez načtení knihy a odmítne opožděný výsledek", async () => {
  const id = "device_tracker.poloha",
    calls = [],
    replies = [];
  const card = {
    kind: "spotreba",
    period: "month",
    entity: id,
    count: 12,
    minimum: 2.5,
    render() {},
    hass: {
      callWS: (q) => {
        calls.push(q);
        return new Promise((done) => replies.push((data) => done({ response: { [id]: data } })));
      },
    },
  };
  const feed = subscribe(card, id);
  assert.ok(feed instanceof PeriodFeed);
  try {
    const first = feed.load(),
      next = feed.load(12);
    assert.equal(calls[0].service, "get_consumption");
    assert.deepEqual(calls[1].service_data, {
      period: "month",
      min_km: 2.5,
      limit: 12,
      offset: 12,
    });
    const expected = { periods: [{ count: 5 }] };
    replies[1](expected);
    await next;
    replies[0]({ periods: [{ count: 3 }] });
    await first;
    assert.equal(feed.current, expected);
    assert.equal(feed.offset, 12);
  } finally {
    feed.detach();
  }
});
test("Archivované měření jde otevřít bez historie HA i Mojio", async () => {
  const id = "device_tracker.poloha",
    requests = [];
  const card = {
    kind: "jizdy",
    render() {},
    hass: {
      connection: {},
      callWS: async (q) => {
        requests.push(q.service);
        return {
          response: {
            [id]: {
              samples: [
                [start + 2000, 40, 50, 14, 5],
                [start + 12000, 60, 50, 14.001, 4],
              ],
            },
          },
        };
      },
    },
  };
  const feed = subscribe(card, id);
  try {
    await feed.select({ ...trip, trip_start: iso(0) });
    assert.deepEqual(requests, ["get_trip_history"]);
    assert.equal(feed.samples[5].v, 50);
    assert.equal(feed.route.length, 2);
    assert.equal(feed.historyError, false);
  } finally {
    feed.detach(card);
  }
});

test("Kilometry načtou archivní součty a filtrují všechny dokončené jízdy období", async () => {
  const id = "device_tracker.vuz";
  const calls = [];
  const hass = {
    connection: {},
    callWS: async (q) => {
      calls.push(q);
      const data =
        q.service === "get_distance"
          ? {
              periods: [
                { start: "2026-03-28", count: 0, missing: 1, distance: null },
                { start: "2026-03-29", count: 0, missing: 0, distance: 0 },
                { start: "2026-03-30", count: 2, missing: 0, distance: 20.6 },
              ],
              complete: true,
              online: false,
            }
          : { trips: [], total: 0 };
      return { response: { [id]: data } };
    },
  };
  const card = { kind: "kilometry", entity: id, period: "day", count: 3, hass, render() {} };
  const book = { kind: "jizdy", hass, render() {} };
  const feed = subscribe(book, id);
  const summary = subscribe(card, id);
  try {
    await summary.load();
    card.feed = summary;
    assert.equal(calls[0].service, "get_distance");
    assert.deepEqual(calls[0].service_data, { period: "day", limit: 3, offset: 0 });
    const markup = distance(card);
    assert.match(markup, /Celkem za období<\/span><b>20,6/);
    assert.match(markup, /Počet jízd bez údaje o vzdálenosti je 1/);
    assert.match(markup, /Mojio je offline/);
    summary.togglePeriod("2026-03-28");
    assert.match(distance(card), /28\. 3\. 2026<\/span><b>—/);
    assert.equal(calls.at(-1).service, "get_trips");
    assert.equal(calls.at(-1).service_data.period, "2026-03-28");
    assert.ok(!("consumption_min_km" in calls.at(-1).service_data));
    assert.deepEqual(feed.filter, { source: summary, key: "2026-03-28", period: "day" });
    summary.togglePeriod("2026-03-28");
    assert.equal(feed.filter, null);
  } finally {
    summary.detach();
    feed.detach(book);
  }
});

test("Změna minimální délky obnoví první stránku knihy a zachová vybrané období", async () => {
  const id = "device_tracker.vuz";
  const calls = [];
  const hass = {
    connection: {},
    callWS: async ({ service, service_data: params }) => {
      if (service === "get_trip_history") return stored(id, []);
      calls.push(params);
      return { response: { [id]: { trips: [], complete: true } } };
    },
  };
  const book = { kind: "jizdy", hass, minimum: 0.1, count: 10, render() {} };
  const feed = subscribe(book, id);
  book.feed = feed;
  try {
    await feed.load();
    assert.equal(calls.at(-1).min_km, 0.1);
    assert.equal(calls.at(-1).consumption_min_km, undefined);
    assert.doesNotMatch(bookView(book), /Jízdy delší než/);
    assert.match(bookView(book), /Žádná dokončená jízda nevyhovuje filtru/);
    feed.setFilter({ key: "2026-03-01", period: "month" });
    await Promise.resolve();
    await feed.load(10);
    assert.equal(calls.at(-1).offset, 10);
    book.minimum = 0.2;
    feed.useBookMinimum(book);
    await Promise.resolve();
    assert.equal(calls.at(-1).offset, 0);
    assert.equal(calls.at(-1).period, "2026-03");
    assert.equal(calls.at(-1).min_km, 0.2);
    assert.equal(calls.at(-1).consumption_min_km, undefined);
    book.minimum = 0;
    feed.useBookMinimum(book);
    await Promise.resolve();
    assert.equal(calls.at(-1).min_km, undefined);
  } finally {
    feed.detach(book);
  }
});

test("Sloupec spotřeby předá knize stejného vozu jen období", async () => {
  const id = "device_tracker.vuz",
    calls = [],
    consumptionRequests = [];
  const hass = {
    connection: {},
    callWS: async ({ service, service_data: params, target }) => {
      const entity = target.entity_id;
      let result;
      if (service === "get_consumption") {
        consumptionRequests.push(params);
        result = { periods: [{ start: params.period === "day" ? "2026-03-29" : "2026-03-01" }] };
      } else if (service === "get_trip_history") {
        result = { samples: [] };
      } else {
        calls.push({ entity, ...params });
        result = {
          trips: [record(120, 12, 8)],
          total: params.period ? 63 : undefined,
          more: !params.offset,
        };
      }
      return { response: { [entity]: result } };
    },
  };
  const card = {
    kind: "spotreba",
    period: "day",
    entity: id,
    count: 7,
    minimum: 1.5,
    hass,
    render() {},
  };
  const day = subscribe(card, id),
    month = subscribe({ ...card, period: "month" }, id);
  const book = { kind: "jizdy", hass, minimum: 0.1, count: 10, render() {} };
  const other = subscribe(book, "device_tracker.druhy");
  let feed;
  try {
    await Promise.all([day.load(), month.load(), other.load()]);
    day.togglePeriod("2026-03-29");
    assert.equal(calls.length, 1);
    assert.equal(other.filter, null);
    feed = subscribe(book, id);
    await feed.load();
    assert.deepEqual(calls.at(-1), {
      entity: id,
      limit: 10,
      offset: 0,
      completed_only: true,
      period: "2026-03-29",
      min_km: 0.1,
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(feed.total, 63);
    const numberOfTripRequests = calls.length;
    assert.equal(consumptionRequests[0].min_km, 1.5);
    card.minimum = 5;
    await day.load();
    assert.equal(consumptionRequests.at(-1).min_km, 5);
    assert.equal(day.selectedPeriod, "2026-03-29");
    assert.equal(calls.length, numberOfTripRequests);
    await feed.load(50);
    assert.equal(calls.at(-1).period, "2026-03-29");
    assert.equal(calls.at(-1).min_km, 0.1);
    assert.equal(calls.at(-1).consumption_min_km, undefined);
    assert.equal(calls.at(-1).offset, 50);
    month.togglePeriod("2026-03-01");
    await Promise.resolve();
    assert.equal(day.selectedPeriod, null);
    assert.equal(month.selectedPeriod, "2026-03-01");
    assert.equal(calls.at(-1).period, "2026-03");
    assert.equal(calls.at(-1).min_km, 0.1);
    assert.equal(calls.at(-1).offset, 0);
    assert.ok(!("consumption_min_km" in calls.at(-1)));
    month.togglePeriod("2026-03-01");
    assert.equal(feed.filter, null);
    assert.ok(!("period" in calls.at(-1)));
    assert.equal(calls.at(-1).min_km, 0.1);
    assert.equal(calls.filter((q) => q.entity !== id).length, 1);
  } finally {
    feed?.detach(book);
    other.detach(book);
    day.detach();
    month.detach();
  }
});

test("Rychlé změny filtru nepřevezmou starý seznam ani pozdní trasu", async () => {
  const id = "device_tracker.poloha",
    lists = [],
    histories = [];
  const hass = {
    callWS: ({ service }) =>
      new Promise((resolve) => {
        (service === "get_trips" ? lists : histories).push((data) =>
          resolve({ response: { [id]: data } }),
        );
      }),
  };
  const book = { kind: "jizdy", hass, render() {} },
    feed = subscribe(book, id);
  const summary = subscribe({ kind: "spotreba", period: "day", minimum: 1, hass, render() {} }, id);
  clearTimeout(summary.timer);
  summary.current = { periods: [{ start: "2026-03-29" }, { start: "2026-03-30" }] };
  try {
    const initial = feed.load();
    lists[0]({ trips: [record(120, 12, 5)], total: 1 });
    await initial;
    histories[0]({ samples: [[start + 120000, 44, 50, 14, 4]] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(feed.current.trip_distance, 12);

    summary.togglePeriod("2026-03-29");
    lists[1]({ trips: [record(0, 8, 7)], total: 1 });
    await Promise.resolve();
    assert.equal(feed.pendingTrip.trip_distance, 8);
    assert.equal(feed.current.trip_distance, 12);
    assert.equal(feed.shownFilter, null);
    summary.togglePeriod("2026-03-30");
    assert.equal(feed.current.trip_distance, 12);
    assert.equal(feed.busy, true);
    lists[2]({ trips: [], total: 0 });
    await Promise.resolve();
    histories[1]({ samples: [[start, 44, 50, 14, 4]] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(feed.trips.length, 0);
    assert.equal(feed.total, 0);
    assert.equal(feed.samples.length, 0);
    assert.equal(feed.pending, false);
    assert.equal(summary.selectedPeriod, "2026-03-30");
    assert.equal(feed.shownFilter.key, "2026-03-30");
    summary.detach();
    assert.equal(feed.filter, null);
    lists[3]({ trips: [record(240, 9, 7)] });
    await Promise.resolve();
    histories[2]({ samples: [] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(feed.current.trip_distance, 9);
  } finally {
    feed.detach(book);
    if (summary.card) summary.detach();
  }
});

test("Směr se v hustém záznamu změní hned při vjezdu do dalšího úseku", () => {
  const moving = (ms, lat, lon, heading) => ({
    attributes: {
      latitude: lat,
      longitude: lon,
      position_time: new Date(start + ms).toISOString(),
      heading,
      heading_time: new Date(start + ms).toISOString(),
    },
  });
  const data = measurements(
    [
      moving(0, 50, 14, 350),
      moving(250, 50.00009, 14.00001, 10),
      moving(500, 50.0001, 14.00015, 90),
      moving(700, 50.0001, 14.00025, 90),
      moving(50000, 50.0002, 14.0003, 190),
    ],
    trip,
  );
  assert.equal(data.positions.length, 5);
  assert.equal(data.samples.length, 0);
  const north = positionAt(data.positions, start).heading;
  const east = positionAt(data.positions, start + 250).heading;
  assert.ok(north < 10);
  assert.ok(east > 80 && east < 90);
  assert.equal(positionAt(data.positions, start + 125).heading, north);
  assert.equal(positionAt(data.positions, start + 375).heading, east);
  assert.equal(positionAt(data.positions, start + 500).heading, 90);
  assert.deepEqual(
    data.positions.map((p) => p.heading),
    [350, 10, 90, 90, 190],
  );
  assert.equal(positionAt(data.positions, start + 1200), null);
  assert.equal(positionAt(data.positions, start - 1), null);
});

test("Bez změřeného směru použije pohyb mezi body a ignoruje jitter v klidu", () => {
  const points = [row(0, 30, 14), row(10, 30, 14.001), row(20, 0, 14.001001)];
  const { positions } = measurements(points, trip);
  assert.equal(positions[0].heading, 90);
  assert.equal(positions[1].heading, 90);
  assert.equal(positions[2].heading, undefined);
});

test("Přehrávání posouvá GPS i bez vzorku rychlosti a jiná jízda zruší přehrávání", () => {
  const id = "device_tracker.poloha";
  let tracked, follow;
  const card = {
    kind: "jizdy",
    hass: {},
    render() {},
    highlight(s, keepVisible) {
      tracked = s;
      follow = keepVisible;
    },
  };
  const feed = subscribe(card, id);
  try {
    feed.positions = [
      { time: start, point: [50, 14], heading: 350 },
      { time: start + 1000, point: [50, 14.01], heading: 10 },
    ];
    feed.seek(start + 500, true);
    assert.equal(follow, true);
    assert.equal(tracked.heading, 90);
    assert.ok(Math.abs(tracked.mapPoint[1] - 14.005) < 1e-10);
    assert.equal(tracked.v, undefined);
    assert.equal(tracked, feed.playbackSample);
    feed.highlight(null);
    assert.equal(feed.playbackSample.time, start + 500);
    feed.clearHistory();
    assert.equal(feed.playbackSample, null);
    assert.equal(feed.playhead, null);
    assert.deepEqual(feed.positions, []);
  } finally {
    feed.detach(card);
  }
});

test("Přehrávání drží zatáčku z Mojio i bez GPS bodu ve vrcholu", () => {
  const shape = [
    [50, 14],
    [50.0004, 14],
    [50.0004, 14.001],
    [50, 14.001],
  ];
  const input = [
    { time: start, point: [50, 14.00001], heading: 5 },
    { time: start + 10000, point: [50, 14.00101], heading: 177 },
  ];
  const original = structuredClone(input);
  const replay = matchReplay(shape, input);
  assert.equal(replay[0].path.points.length, 4);
  const middle = positionAt(replay, start + 5000);
  assert.ok(Math.abs(middle.point[0] - 50.0004) < 1e-8);
  assert.ok(Math.abs(middle.point[1] - 14.0005) < 1e-8);
  assert.equal(middle.heading, 90);
  assert.ok(positionAt(replay, start + 800).heading < 2);
  assert.equal(positionAt(replay, start + 9900).heading, 180);
  assert.deepEqual(input, original);
});

test("Přehrávání nepřeskočí na další průjezd smyčky ani přes výpadek GPS", () => {
  const shape = [
    [50, 14],
    [50, 14.01],
    [50.002, 14.01],
    [50.002, 14.0001],
    [50.00002, 14.0001],
    [50.00002, 13.999],
  ];
  const input = [
    { time: start, point: [50, 14] },
    { time: start + 1000, point: [50.00001, 14.00008] },
    { time: start + 60000, point: [50.002, 14.009] },
    { time: start + 62000, point: [50.1, 14.2] },
  ];
  const replay = matchReplay(shape, input);
  assert.ok(replay[0].path);
  assert.equal(replay[0].path.points.length, 2);
  assert.equal(replay[1].path, undefined);
  assert.equal(replay[2].path, undefined);
  assert.equal(positionAt(replay, start + 1200), null);
  assert.deepEqual(positionAt(replay, start + 62000).point, input[3].point);
});

test("Kniha, graf a živá karta sdílejí jízdu a po dojezdu navážou na archiv", async () => {
  const dedicated = liveCard();
  const { hass, entity } = dedicated;
  const now = Date.now(),
    begin = now - 120000;
  const recent = (when, v, lon) => ({
    attributes: {
      latitude: 50,
      longitude: lon,
      position_time: new Date(when).toISOString(),
      speed_kmh: v,
      speed_time: new Date(when).toISOString(),
    },
  });
  const older = record(0, 20, 6);
  const completed = {
    completed: true,
    trip_start: new Date(begin).toISOString(),
    trip_end: new Date(now).toISOString(),
    trip_distance: 2.5,
    trip_consumption: 7.5,
  };
  let archive = [older];
  let onlineTrips = 0,
    liveHistory = 0;
  hass.callWS = async ({ service, service_data: params }) => {
    if (service === "get_trip_history") {
      if (params.live) {
        liveHistory++;
        return stored(entity, [recent(begin, 24, 14), recent(now - 3000, 54, 14.01)]);
      }
      return stored(
        entity,
        params.trip_start === completed.trip_start ? [recent(begin, 24, 14)] : [],
      );
    }
    if (!params.completed_only) {
      onlineTrips++;
      return {
        response: { [entity]: { trips: [{ active: true, trip_start: completed.trip_start }] } },
      };
    }
    return { response: { [entity]: { trips: archive, complete: true } } };
  };
  const book = { kind: "jizdy", hass, minimum: 0.1, render() {}, highlight() {} };
  const chart = { kind: "rychlost", hass, render() {}, highlight() {} };
  const feed = subscribe(book, entity);
  subscribe(chart, entity);
  try {
    await feed.load();
    await new Promise((resolve) => setImmediate(resolve));
    const previous = feed.current;
    const driving = { state: "on", last_changed: new Date(begin).toISOString() };
    hass.states.trip = driving;
    hass.states.parking = { state: "off" };
    hass.states[entity] = recent(now - 2000, 56, 14.011);
    feed.syncLive(driving, NaN);
    updateLive(dedicated);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(feed.current, previous);
    assert.equal(onlineTrips, 1);
    assert.equal(liveHistory, 1);
    assert.equal(feed.liveEntry, null);
    dedicated.feed.trip.trip_distance = 0.1;
    dedicated.feed.update(true);
    assert.equal(feed.liveEntry, null);
    dedicated.feed.trip.trip_distance = 0.11;
    dedicated.feed.update(true);
    assert.equal(feed.liveEntry.track, dedicated.feed);
    assert.equal(feed.graphTrips[0], feed.liveEntry);
    await feed.select(feed.liveEntry);
    const count = feed.samples.length;
    hass.states[entity] = recent(now - 1000, 61, 14.012);
    feed.syncLive(driving, NaN);
    assert.equal(feed.current.speed, 61);
    assert.ok(feed.samples.length > count);
    assert.deepEqual(feed.livePoint, [50, 14.012]);

    const stopped = { state: "off", last_changed: new Date(now).toISOString() };
    hass.states.trip = stopped;
    feed.syncLive(stopped, NaN);
    updateLive(dedicated);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(feed.current.finishing);
    assert.equal(feed.current.speed, 61);
    assert.equal(feed.liveEntry.track.closed, true);
    archive = [completed, older];
    await feed.load();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(feed.current.start, begin);
    assert.equal(feed.current.active, undefined);
    assert.equal(feed.liveEntry, null);
    assert.equal(feed.samples[0].v, 24);
  } finally {
    feed.detach(book);
    feed.detach(chart);
    dedicated.feed?.detach?.(dedicated);
  }
});

test("Kniha stáhne pouze viditelný seznam a trasu vybrané jízdy, při shodě jen stav", async () => {
  const id = "device_tracker.auto",
    calls = [];
  const hass = {
    callWS: async (q) => {
      calls.push(q);
      const data =
        q.service === "get_trip_history"
          ? { samples: [], polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@" }
          : q.service_data.known_key
            ? { key: "a", unchanged: true, sync_error: true }
            : { key: "a", trips: [{ ...record(0, 10, 6), trip_id: "jizda" }] };
      return { response: { [id]: data } };
    },
  };
  const card = { kind: "jizdy", count: 5, hass, render() {} };
  const feed = subscribe(card, id);
  try {
    await feed.load();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls[0].service_data, { limit: 5, completed_only: true, offset: 0 });
    assert.equal(calls[1].service_data.trip_id, "jizda");
    assert.equal(calls[1].service_data.include_polyline, true);
    assert.equal(feed.route.length, 3);
    const route = feed.route;
    await feed.load();
    assert.equal(calls[2].service_data.known_key, "a");
    assert.equal(calls.length, 3);
    assert.equal(feed.route, route);
    assert.equal(feed.sync_error, true);
  } finally {
    feed.detach(card);
  }
});

test("Živá karta opraví chybu archivu i bez další zprávy a po probuzení doplní jen mezeru", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const id = "device_tracker.auto",
    requests = [];
  const hass = {
    states: { [id]: row(90, 20, 14.01) },
    callWS: async (q) => {
      if (q.service === "get_trips")
        return { response: { [id]: { trips: [{ active: true, trip_start: iso(0) }] } } };
      requests.push(q.service_data);
      if (requests.length === 1) throw Error();
      return stored(id, requests.length === 2 ? [row(1, 10, 14)] : [row(135, 25, 14.02)]);
    },
  };
  const live = new LiveTrack(hass, id, { last_changed: iso(0) });
  try {
    await live.open();
    assert.equal(live.partial, false);
    assert.equal(live.historyError, true);
    t.mock.timers.tick(30000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(live.historyError, false);
    assert.equal(requests.length, 2);
    hass.states[id] = row(180, 30, 14.03);
    live.update();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests[2].since, iso(45));
    assert.deepEqual(
      live.samples.map((s) => s.v),
      [10, 20, 25, 30],
    );
  } finally {
    live.detach();
  }
  t.mock.timers.tick(120000);
  assert.equal(requests.length, 3);
});

test("Průběžný výpočet dlouhé jízdy zachová stejná měření i po zpětné opravě", () => {
  const live = new LiveTrack({}, "auto", { last_changed: iso(0) });
  const rows = Array.from({ length: 300 }, (_, i) => row(i, i % 75, 14 + i / 10000));
  const end = start + 400000;
  const check = () => {
    const actual = live.measure(rows, end, rows.at(-1)),
      expected = measurements(rows, { start, end });
    assert.deepEqual(actual.positions, expected.positions);
    assert.deepEqual(actual.samples, expected.samples);
  };
  check();
  const cached = live.prefix;
  assert.ok(cached);
  rows.push(row(300, 45, 14.03));
  check();
  assert.equal(live.prefix, cached);
  rows.push(row(2, 89, 14.0003));
  check();
  assert.notEqual(live.prefix, cached);
});

test("Neúspěšná dlaždice se obnovuje jen dokud zůstává viditelná", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const before = globalThis.Image;
  globalThis.Image = class {
    remove() {}
  };
  let calls = 0;
  const view = Object.assign(Object.create(TripMap.prototype), {
    card: {
      hass: {
        fetchWithAuth: async () => {
          calls++;
          return { ok: false };
        },
      },
    },
    error: { hidden: true },
    images: new Map(),
    draw() {},
  });
  const key = "9/1/1";
  try {
    await view.load(key);
    t.mock.timers.tick(500);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(view.error.hidden, false);
    t.mock.timers.tick(5000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 3);
    view.drop(key);
    t.mock.timers.tick(120000);
    assert.equal(calls, 3);
    assert.equal(view.error.hidden, true);
  } finally {
    if (before === undefined) delete globalThis.Image;
    else globalThis.Image = before;
  }
});

const settled = () => new Promise((resolve) => setImmediate(resolve));

test("Nedostupný senzor a stejné časy v různých zónách nejsou další dojezd", () => {
  let calls = 0;
  const feed = {
    refreshList() {
      calls++;
    },
  };
  for (const value of [undefined, iso(0), "unavailable", "unknown", "2026-03-29T01:58:00+01:00"])
    checkTripEnd(feed, value);
  assert.equal(calls, 0);
  checkTripEnd(feed, iso(120));
  checkTripEnd(feed, iso(120));
  assert.equal(calls, 1);
});

test("Souhrn čte jen konec jízdy a cizí tracker odmítne i heatmapa", () => {
  const { hass, entity } = liveCard();
  hass.entities.end = { ...hass.entities.trip, entity_id: "end", translation_key: "trip_end" };
  hass.states.end = { state: iso(0) };
  const reads = [];
  hass.states = new Proxy(hass.states, {
    get(o, k) {
      reads.push(k);
      return o[k];
    },
  });
  assert.equal(related(hass, entity, ["trip_end"]).trip_end.state, iso(0));
  assert.deepEqual(reads, ["end"]);
  assert.ok(available(hass, entity));
  hass.entities[entity].platform = "other";
  assert.equal(available(hass, entity), false);
});

test("Náhled nemění filtr, limit ani časovač ostatních karet a pozdní odpověď nepřidá obnovu", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: start });
  const id = "device_tracker.poloha";
  const calls = [];
  const hass = {
    connection: {},
    callWS: async ({ service_data }) => {
      calls.push(service_data);
      await settled();
      return { response: { [id]: { trips: [], complete: true } } };
    },
  };
  const book = { kind: "jizdy", hass, count: 10, minimum: 0, render() {} };
  const feed = subscribe(book, id);
  await feed.load();
  for (let i = 0; i < 3; i++) {
    const preview = { ...book, preview: true, minimum: 1, speedLimit: 90 };
    const temp = subscribe(preview, id);
    assert.notEqual(temp, feed);
    assert.equal(feed.minimum, 0);
    assert.equal(feed.bookLimit, null);
    temp.detach(preview);
    const second = { ...book, minimum: 0.1 };
    subscribe(second, id);
    t.mock.timers.tick(1);
    await settled();
    feed.detach(second);
    await settled();
  }
  const before = calls.length;
  t.mock.timers.tick(120001);
  await settled();
  assert.equal(calls.length, before + 1);
  feed.detach(book);
  t.mock.timers.tick(240000);
  assert.equal(calls.length, before + 1);
});

test("Skrytí poslední karty zachová filtr a výběr, návrat sloučí obnovu", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: start + 100000 });
  const id = "device_tracker.poloha",
    calls = [];
  const hass = {
    connection: {},
    callWS: async ({ service, service_data: p }) => {
      calls.push(service);
      const data =
        service === "get_distance"
          ? { periods: [{ start: "2026-03-29" }], complete: true }
          : service === "get_trip_history"
            ? { samples: [] }
            : p.known_key
              ? { key: "one", unchanged: true, complete: true }
              : {
                  trips: [{ ...record(0, 42, 6), history_key: "trip" }],
                  complete: true,
                  key: "one",
                };
      return { response: { [id]: data } };
    },
  };
  const book = { kind: "jizdy", hass, entity: id, minimum: 1, active: true, render() {} };
  const chart = { kind: "rychlost", hass, entity: id, active: true, render() {} };
  const km = { kind: "kilometry", period: "day", hass, entity: id, active: true, render() {} };
  const feed = subscribe(book, id);
  subscribe(chart, id);
  const summary = subscribe(km, id);
  await summary.load();
  summary.togglePeriod("2026-03-29");
  await settled();
  const current = feed.current;
  calls.length = 0;
  km.active = false;
  summary.suspend();
  book.active = false;
  feed.suspend();
  assert.equal(feed.filter.key, "2026-03-29");
  assert.equal(feed.minimum, 1);
  assert.ok(feed.active);
  chart.active = false;
  feed.suspend();
  t.mock.timers.tick(240000);
  assert.deepEqual(calls, []);
  book.active = chart.active = km.active = true;
  feed.resume();
  feed.resume();
  summary.resume();
  t.mock.timers.tick(1);
  await settled();
  assert.deepEqual(calls.sort(), ["get_distance", "get_trips"]);
  assert.equal(feed.current, current);
  assert.equal(summary.selectedPeriod, "2026-03-29");
  feed.detach(chart);
  feed.detach(book);
  summary.detach();
});

test("Samostatná rychlost má funkční přechod na další i předchozí stránku", async () => {
  const id = "device_tracker.poloha",
    calls = [];
  const hass = {
    callWS: async ({ service, service_data: p }) => {
      if (service === "get_trip_history") return stored(id, []);
      calls.push([p.offset, p.limit]);
      return {
        response: {
          [id]: { trips: [record(p.offset ? 0 : 120, 1, 6)], more: !p.offset, complete: true },
        },
      };
    },
  };
  const chart = { kind: "rychlost", hass, fmt: formatter(hass), render() {} };
  const feed = (chart.feed = subscribe(chart, id));
  try {
    await feed.load();
    await settled();
    assert.doesNotMatch(graph(chart), /data-action="back" disabled/);
    await feed.load(1);
    await settled();
    assert.doesNotMatch(graph(chart), /data-action="next" disabled/);
    assert.match(graph(chart), /data-action="back" disabled/);
    assert.deepEqual(calls, [
      [0, 1],
      [1, 1],
    ]);
  } finally {
    feed.detach(chart);
  }
});

test("Změna jiného záznamu nepřeruší přehrávání, oprava detailu se načte", async () => {
  let historyKey = "detail-a",
    requests = 0,
    revision = 0;
  const id = "device_tracker.car";
  const card = {
    kind: "jizdy",
    render() {},
    highlight() {},
    hass: {
      callWS: async ({ service }) => {
        if (service === "get_trip_history") {
          requests++;
          return stored(id, [row(1, 10, 14), row(10, 20, 14.01)]);
        }
        return {
          response: {
            [id]: {
              trips: [{ ...record(0, 5, 6), trip_id: "a", history_key: historyKey }],
              key: String(++revision),
            },
          },
        };
      },
    },
  };
  const feed = subscribe(card, id);
  try {
    await feed.load();
    await settled();
    feed.seek(start + 5000);
    await feed.load();
    await settled();
    assert.equal(requests, 1);
    assert.equal(feed.playhead, start + 5000);
    historyKey = "detail-b";
    await feed.load();
    await settled();
    assert.equal(requests, 2);
  } finally {
    feed.detach(card);
  }
});

test("Dlouhá trasa zachová návaznost na hranici, mezeru GPS i opravu vzorku", () => {
  const live = new LiveTrack({}, "auto", { last_changed: iso(0) });
  const rows = Array.from({ length: 400 }, (_, i) => row(i, i % 100, 14 + i / 10000));
  for (let i = 100; i < 168; i++) delete rows[i].attributes.latitude;
  for (let i = 302; i < 310; i++) delete rows[i].attributes.speed_kmh;
  const check = () => {
    const options = { start, end: start + 600000 };
    const data = live.measure(rows, options.end, rows.at(-1)),
      all = measurements(rows, options);
    const actual = live.recorded(data.positions, data.samples),
      expected = recordedRoute(all.positions, all.samples);
    assert.deepEqual(actual, expected);
    assert.deepEqual(timeline(data.samples, actual.lines), timeline(all.samples, expected.lines));
    return actual;
  };
  const a = check();
  rows.push(row(400, 42, 14.04));
  const b = check();
  assert.equal(b.lines[0], a.lines[0]);
  rows.push(row(3, 77, 14.0003));
  assert.notEqual(check().lines[0], b.lines[0]);
});

test("Živá trasa se uspí až po posledním odběrateli a nedopočítává geometrii při změně spotřeby", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: start + 120000 });
  const card = liveCard();
  const { hass, entity } = card;
  const second = { ...card };
  let calls = 0;
  hass.states.trip = { state: "on", last_changed: iso(0) };
  hass.states[entity] = row(30, 40, 14.01);
  hass.callWS = async ({ service }) => {
    calls++;
    return service === "get_trips"
      ? { response: { [entity]: { trips: [{ active: true, trip_start: iso(0) }] } } }
      : stored(entity, [row(10, 20, 14)]);
  };
  updateLive(card);
  updateLive(second);
  await settled();
  const live = card.feed,
    route = live.route;
  assert.equal(second.feed, live);
  assert.equal(calls, 2);
  live.sync(hass, 6);
  assert.equal(live.route, route);
  card.active = false;
  live.suspendIfIdle();
  assert.ok(!live.suspended);
  second.active = false;
  live.suspendIfIdle();
  t.mock.timers.tick(240000);
  await settled();
  assert.equal(calls, 2);
  hass.states[entity] = row(350, 62, 14.05);
  card.active = true;
  updateLive(card);
  t.mock.timers.tick(1);
  await settled();
  assert.equal(live.v, 62);
  assert.equal(calls, 4);
  live.detach(card);
  live.detach(second);
});

test("Náhled sdílí pouze živá měření, zprávy GPS nepřekreslí sloupce spotřeby", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: start + 120000 });
  const { hass, entity } = liveCard();
  const driving = (hass.states.trip = { state: "on", last_changed: iso(0) });
  hass.states[entity] = row(30, 40, 14.01);
  const calls = [];
  hass.callWS = async ({ service }) => {
    calls.push(service);
    return service === "get_trips"
      ? { response: { [entity]: { trips: [{ active: true, trip_start: iso(0) }] } } }
      : stored(entity, [row(10, 20, 14)]);
  };
  let columns = 0;
  const book = { kind: "jizdy", hass, render() {} };
  const preview = { ...book, preview: true, speedLimit: 50 };
  const consumption = {
    kind: "spotreba",
    period: "trip",
    hass,
    render() {
      columns++;
    },
  };
  const feed = subscribe(book, entity);
  const demo = subscribe(preview, entity);
  subscribe(consumption, entity);
  try {
    feed.syncLive(driving, NaN);
    demo.syncLive(driving, NaN);
    await settled();
    assert.deepEqual(calls, ["get_trips", "get_trip_history"]);
    assert.notEqual(demo, feed);
    assert.equal(demo.liveEntry.track, feed.liveEntry.track);
    await feed.select(feed.liveEntry);
    assert.equal(columns, 1);
    assert.equal(demo.current, null);
    hass.states[entity] = row(40, 45, 14.02);
    demo.syncLive(driving, NaN);
    feed.syncLive(driving, NaN);
    assert.equal(feed.current.speed, 45);
    assert.equal(columns, 1);
  } finally {
    demo.detach(preview);
    feed.detach(book);
    feed.detach(consumption);
  }
});

test("Opožděná odpověď souhrnu po uspání nemění obsah a nenastaví časovač", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const entity = "device_tracker.car";
  let resolve,
    calls = 0;
  const card = {
    kind: "spotreba",
    period: "day",
    entity,
    hass: {
      callWS: () => {
        calls++;
        return new Promise((done) => (resolve = done));
      },
    },
    render() {
      assert.fail("skrytý souhrn");
    },
  };
  const summary = subscribe(card, entity);
  const first = summary.load();
  card.active = false;
  summary.suspend();
  resolve({ response: { [entity]: { periods: [{ start: "2026-03-29" }], complete: true } } });
  await first;
  t.mock.timers.tick(240000);
  assert.equal(calls, 1);
  assert.equal(summary.current, undefined);
  summary.detach();
});

test("Při přechodu na starší stránku se zastaví živé dotazy, po návratu pokračují", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: start + 120000 });
  const card = liveCard();
  card.kind = "jizdy";
  card.render = () => {};
  const { hass, entity } = card;
  let liveCalls = 0;
  hass.callWS = async ({ service, service_data: p }) => {
    if (service === "get_trip_history") return stored(entity, []);
    if (!p.completed_only) liveCalls++;
    return {
      response: {
        [entity]: p.completed_only
          ? { trips: [record(p.offset ? -600 : -300, 2, 6)], complete: true }
          : { trips: [{ active: true, trip_start: iso(0) }] },
      },
    };
  };
  const feed = subscribe(card, entity);
  try {
    feed.syncLive({ state: "on", last_changed: iso(0) }, NaN);
    await feed.load();
    await settled();
    assert.equal(liveCalls, 1);
    await feed.load(10);
    await settled();
    t.mock.timers.tick(180000);
    await settled();
    assert.equal(liveCalls, 1);
    await feed.load(0);
    await settled();
    t.mock.timers.tick(1);
    await settled();
    assert.equal(liveCalls, 2);
  } finally {
    feed.detach(card);
  }
});

test("Odpojení mapy během přehrávání ponechá Spotřebě výběr bez dalších snímků", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const before = globalThis.cancelAnimationFrame;
  let cancelled;
  globalThis.cancelAnimationFrame = (id) => (cancelled = id);
  const hass = { connection: {} };
  const book = { kind: "jizdy", hass, render() {} };
  const gas = { kind: "spotreba", period: "trip", hass, render() {} };
  const feed = subscribe(book, "car");
  subscribe(gas, "car");
  try {
    feed.current = record(0, 20, 4);
    feed.playing = true;
    feed.frame = 47;
    feed.playhead = start + 1000;
    feed.detach(book);
    assert.equal(cancelled, 47);
    assert.equal(feed.playing, false);
    assert.equal(feed.current.trip_distance, 20);
    assert.equal(feed.playhead, start + 1000);
  } finally {
    feed.detach(gas);
    if (before === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = before;
  }
});

test("Skrytí sekce, záložky a dialog zastavují práci jen dotčených karet", async (t) => {
  const previous = {};
  for (const key of ["HTMLElement", "document", "IntersectionObserver"])
    previous[key] = globalThis[key];
  const doc = (globalThis.document = Object.assign(new EventTarget(), { hidden: false }));
  globalThis.HTMLElement = class {
    isConnected = true;
  };
  globalThis.IntersectionObserver = class {
    constructor(onChange) {
      this.notify = onChange;
    }
    observe() {}
    disconnect() {}
    set(visible) {
      this.notify(
        [
          {
            isIntersecting: visible,
            intersectionRatio: visible ? 1 : 0,
            boundingClientRect: { width: 300 },
          },
        ],
        this,
      );
    }
  };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  const { VisibleCard } = await import("../custom_components/chytre_auto/cards/activity.js");
  class Demo extends VisibleCard {
    events = [];
    suspend() {
      this.events.push("sleep");
    }
    resume() {
      this.events.push("wake");
    }
    release() {
      this.events.push("release");
    }
  }
  const main = new Demo(),
    map = new Demo();
  for (const card of [main, map]) {
    card.connectedCallback();
    card.intersection.set(false);
    assert.deepEqual(card.events, []);
    card.intersection.set(true);
    card.intersection.set(true);
  }
  map.setDialog(true);
  assert.deepEqual(main.events, ["wake", "sleep"]);
  assert.deepEqual(map.events, ["wake"]);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(map.events, ["wake", "sleep"]);
  map.setDialog(false);
  main.intersection.set(false);
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(main.events, ["wake", "sleep"]);
  assert.deepEqual(map.events, ["wake", "sleep", "wake"]);
  const old = main.intersection;
  for (const card of [main, map]) {
    card.isConnected = false;
    card.disconnectedCallback();
  }
  old.set(true);
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(main.events, ["wake", "sleep", "release"]);
  assert.deepEqual(map.events, ["wake", "sleep", "wake", "release"]);
});

test("Skrytá heatmapa odmítne opožděný výsledek, beze změny klíče nekreslí znovu", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: start });
  if (!globalThis.HTMLElement) {
    globalThis.HTMLElement = class {};
    t.after(() => {
      delete globalThis.HTMLElement;
    });
  }
  const { HeatmapCard } = await import("../custom_components/chytre_auto/cards/heatmap.js");
  const { hass, entity } = liveCard();
  let resolve,
    renders = 0,
    calls = 0;
  hass.callWS = () => {
    calls++;
    return new Promise((done) => (resolve = done));
  };
  const heat = Object.assign(Object.create(HeatmapCard.prototype), {
    _hass: hass,
    entity,
    days: 30,
    active: true,
    status: {},
    render() {
      renders++;
    },
  });
  const reply = (data) =>
    resolve({ response: { [entity]: { key: "one", updated: iso(0), ...data } } });
  const first = heat.refresh();
  heat.active = false;
  heat.suspend();
  reply({});
  await first;
  t.mock.timers.tick(120000);
  assert.equal(heat.feed, undefined);
  assert.equal(calls, 1);
  assert.equal(renders, 0);
  heat.active = true;
  const next = heat.refresh();
  reply({ bounds: { routes: [0, 0, 1, 1] } });
  await next;
  const again = heat.refresh();
  reply({ unchanged: true });
  await again;
  assert.equal(renders, 1);
  assert.ok(heat.feed.bounds.routes);
  const updated = heat.refresh();
  reply({ unchanged: true, pending: true });
  await updated;
  assert.equal(renders, 2);
  heat.suspend();
});

test("spojená jízda neinterpoluje přes krátkou zastávku", () => {
  const part = (seconds, speed, lat) => {
    const start = Date.UTC(2026, 11, 25, 16, 0, seconds);
    const attributes = (i) => ({
      speed_kmh: speed,
      speed_time: new Date(start + i * 1000).toISOString(),
      latitude: lat + i / 10000,
      longitude: 16.6,
      position_time: new Date(start + i * 1000).toISOString(),
    });
    return {
      trip_start: new Date(start).toISOString(),
      trip_end: new Date(start + 3000).toISOString(),
      readings: [0, 3].map((i) => ({ attributes: attributes(i) })),
    };
  };
  const joined = journeyDetail([part(0, 25, 49.2), part(10, 45, 49.203)]);
  const stopped = Date.UTC(2026, 11, 25, 16, 0, 6);
  assert.equal(joined.segments.length, 2);
  assert.ok(speedGapAt(joined.samples, stopped)?.after.breakBefore);
  assert.equal(playbackSampleAt(joined.positions, joined.samples, stopped).v, undefined);
  assert.equal(positionAt(joined.positions, stopped), null);
  assert.equal(playbackSampleAt(joined.positions, joined.samples, stopped + 5000).v, 45);
});

test("Úpravy jízd zobrazí plná data i přes přelom roku v časovém pásmu HA", () => {
  const fmt = formatter({ config: { time_zone: "Europe/Prague" } });
  assert.equal(fmt.periodWithYear({
    start: Date.parse("2025-12-31T22:52:00Z"),
    end: Date.parse("2025-12-31T23:12:00Z"),
  }), "31. 12. 2025 23:52 – 1. 1. 2026 00:12");
  assert.equal(fmt.periodWithYear({
    start: Date.parse("2025-12-31T23:08:00Z"),
    end: Date.parse("2025-12-31T23:12:00Z"),
  }), "1. 1. 2026 00:08 – 00:12");
});

test("Odhad vyplní pouze mezeru uvnitř naměřeného průběhu", () => {
  const part = {
    trip_id: "one", trip_start: iso(0), trip_end: iso(120),
    readings: [
      row(0, undefined, 16), row(10, 40, 16.001), row(30, undefined, 16.003),
      row(60, undefined, 16.006), row(110, 39, 16.009), row(120, undefined, 16.010),
    ],
  };
  const detail = journeyDetail([part]);
  const { positions, samples, estimates } = detail;
  assert.equal(estimates[0].start, start + 10_000);
  assert.equal(estimates.at(-1).end, start + 60_000);
  const known = playbackSampleAt(positions, samples, start + 10_000, estimates);
  assert.equal(known.v, 40);
  assert.equal(known.speedEstimate, undefined);
  const inferred = playbackSampleAt(positions, samples, start + 47_000, estimates);
  assert.ok(inferred.mapPoint[1] > 16.003 && inferred.mapPoint[1] < 16.006);
  assert.equal(inferred.speedEstimate, true);
  assert.match(sampleSpeed(inferred), /Odhad/);

  const missing = playbackSampleAt(positions, samples, start + 75_000, estimates, true);
  assert.deepEqual(missing.mapPoint, [50, 16.006]);
  assert.equal(missing.lastPositionTime, start + 60_000);
  assert.equal(missing.v, undefined);
  assert.equal(playbackSampleAt(positions, samples, start + 5_000, estimates).v, undefined);
  assert.equal(playbackSampleAt(positions, samples, start + 115_000, estimates).v, undefined);
  assert.deepEqual(journeyDetail([{ ...part, readings: part.readings.map((item) =>
    ({ ...item, attributes: { ...item.attributes, speed_kmh: undefined } })) }]).estimates, []);
});

test("Graf vyznačí GPS odhad šedou čarou a nevyhodnotí ho jako překročení limitu", () => {
  const t = { start, end: start + 60_000 };
  const positions = [[50, 16], [50, 16.003], [50, 16.006]]
    .map((point, i) => ({ point, time: start + i * 30_000 }));
  const samples = [{ time: t.start, v: 19 }, { time: t.end, v: 19 }];
  const estimates = estimateSpeedGaps(positions, speedGaps(samples));
  assert.deepEqual(estimates, [{ start: t.start, end: t.end, v: 25.8 }]);
  const card = {
    width: 420,
    feed: { current: t, trips: [t], samples, estimates, bookLimit: 20 },
    fmt: formatter({}),
  };
  const html = graph(card);
  assert.match(html, /speed-estimate-trace/);
  assert.match(html, /Odhad rychlosti z GPS/);
  assert.doesNotMatch(html, /class="over-limit"/);
  assert.doesNotMatch(html, /class="speed-gap"/);
});

const longitudeAt = (meters) => 16 + meters / (111320 * Math.cos(50 * Math.PI / 180));
function timedGps(second, meters, accuracy = 3) {
  const reading = row(second, undefined, longitudeAt(meters));
  reading.attributes.gps_accuracy = accuracy;
  return reading;
}

test("Spojnice při hustším měření rychlosti používá rozestup GPS, který odpovídá pohybu", () => {
  const readings = [
    timedGps(0, 0), timedGps(5, 110), row(2.2, 80), row(2.8, 78),
  ];
  const { samples } = measurements(readings, trip);
  const route = [[50, longitudeAt(0)], [50, longitudeAt(110)]];
  const lines = matchRoute(route, samples);
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].points, route);
  assert.deepEqual(lines.map(({ from, to }) => [from.v, to.v]), [[80, 78]]);
  assert.deepEqual(samples.map(({ time }) => time), [start + 2200, start + 2800]);
});

test("Po zastávce věrohodný posun GPS nahrazuje chybnou interpolaci u auta, měření zůstávají", () => {
  const readings = [
    timedGps(0, 0), timedGps(10, 126), timedGps(20, 265), timedGps(30, 409),
    timedGps(40, 557), timedGps(50, 702),
    row(0, 0), row(4.9, 0.1), row(35.8, 10), row(36.8, 36), row(37.8, 49),
    row(40.9, 52), row(50, 49),
  ];
  const detail = journeyDetail([{ ...record(0, 1, 6), trip_end: iso(50), readings }]);
  const { positions, samples, lines, estimates } = detail;
  const at = (seconds) => playbackSampleAt(positions, samples, start + seconds * 1000, estimates);
  assert.equal(at(11).v, 50);
  assert.equal(at(11).speedEstimate, true);
  assert.match(sampleSpeed(at(11)), /^Odhad z GPS/);
  assert.equal(at(4.9).v, 0.1);
  assert.equal(at(4.9).speedEstimate, undefined);
  assert.equal(at(45).speedEstimate, undefined);
  assert.equal(detail.speedPeak, 52);
  assert.deepEqual(samples.filter((p) => !p.interpolated).map((p) => p.v), [0, 0.1, 10, 36, 49, 52, 49]);
  assert.ok(lines.every(({ from, to }) => to.gpsTime <= start || from.gpsTime >= start + 30_000));
  assert.ok(lines.some(({ from }) => from.gpsTime === start + 40_000));
  assert.equal(speedSections(lines, samples, 53).count, 0);
  const html = graph({
    width: 420,
    feed: { ...detail, current: { start, end: start + 50_000 }, trips: [] },
    fmt: formatter({}),
  });
  assert.doesNotMatch(html, /speed-estimate-trace|NaN/);

  const card = { kind: "jizdy", hass: {}, render() {}, highlight() {} };
  const feed = subscribe(card, "device_tracker.vozidlo");
  card.feed = feed;
  try {
    Object.assign(feed, detail);
    const screen = ([, lon]) => [(lon - 16) * 111320 * Math.cos(50 * Math.PI / 180), 0];
    const map = Object.assign(Object.create(TripMap.prototype), {
      card, screen, node: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
      points: [], edges: [], pickSamples: feed.samples,
    });
    const event = { pointerType: "mouse", clientX: 140, clientY: 0, target: { closest: () => null } };
    map.inspect(event);
    assert.equal(feed.hover.v, 50);
    assert.equal(feed.hover.speedEstimate, true);
    map.inspect(event, true);
    assert.equal(feed.playbackSample.v, 50);
    assert.equal(feed.playbackSample.speedEstimate, true);
  } finally {
    feed.detach(card);
  }
});

test("Pomalá jízda a nepřesná GPS nepřepíšou rychlost při přehrávání", () => {
  for (const [step, accuracy] of [[12, 3], [130, 35]]) {
    const detail = journeyDetail([{
      ...record(0, 1, 6), trip_end: iso(20),
      readings: [
        timedGps(0, 0, accuracy), timedGps(10, step, accuracy), timedGps(20, 2 * step, accuracy),
        row(0, 4), row(10, 4), row(20, 4),
      ],
    }]);
    assert.deepEqual(detail.estimates, []);
    assert.equal(detail.lines.length, 2);
    assert.equal(playbackSampleAt(detail.positions, detail.samples, start + 3000, detail.estimates).v, 4);
  }
});

test("Osamocený skok přes 135 metrů za necelé tři sekundy nezíská smyšlenou rychlost", () => {
  const readings = [
    timedGps(0, 0), timedGps(26.5, 431), timedGps(29.373, 566.7), timedGps(30.373, 574),
    row(0, 81), row(25.8, 81), row(27.1, 81), row(27.934, 77),
    row(28.734, 64), row(29.631, 62), row(30.373, 55),
  ];
  // Stejná přímá geometrie jako v GPS, tentokrát dodaná jako trasa od Mojio.
  const polyline = "_sdpH__t`B?sd@?{J?S";
  const detail = journeyDetail([{ ...record(0, 1, 6), trip_end: iso(31), polyline, readings }]);
  const { positions, samples, estimates } = detail;
  const point = playbackSampleAt(positions, samples, start + 28_000, estimates);
  assert.ok(point.mapPoint);
  assert.equal(point.v, undefined);
  assert.equal(point.speedEstimate, undefined);
  assert.equal(playbackSampleAt(positions, samples, start + 27_934, estimates).v, 77);
  assert.equal(detail.speedPeak, 81);
  assert.ok(detail.lines.every(({ from, to }) => from.gpsTime >= start + 29_373 ||
    to.gpsTime <= start + 26_500));
});

function estimatedLeg(second, longitude, speed, firstSpeed = 18) {
  // Dva stejně dlouhé 30s úseky GPS s jedinou mezerou mezi měřeními rychlosti.
  const step = (speed * 30) / (3.6 * 111320 * Math.cos(50 * Math.PI / 180));
  return {
    trip_start: iso(second),
    trip_end: iso(second + 60),
    readings: [
      row(second, firstSpeed, longitude),
      row(second + 30, undefined, longitude + step),
      row(second + 60, 18, longitude + 2 * step),
    ],
  };
}

function estimateCommands(detail) {
  const current = { start, end: detail.samples.at(-1).time };
  const html = graph({
    width: 500,
    feed: { ...detail, current, trips: [current] },
    fmt: formatter({}),
  });
  return html.match(/class="speed-estimate-trace" d="([^"]+)"/)[1].match(/[MHV]/g);
}

test("Odhady 25 a 40 km/h na hranici dvou jízd mají samostatné SVG cesty", () => {
  const first = estimatedLeg(0, 16, 25);
  const shared = first.readings.at(-1).attributes.longitude;
  const detail = journeyDetail([first, estimatedLeg(60, shared, 40)]);
  const [before, after] = detail.estimates;
  assert.equal(before.end, after.start);
  assert.deepEqual(detail.estimates.map((span) => span.v), [25, 40]);
  assert.deepEqual(estimateCommands(detail), ["M", "H", "M", "H"]);
  assert.equal(after.breakBefore, true);
  assert.equal(detail.speedPeak, 18);
  assert.ok(detail.samples.every((sample) => sample.v === 18 && !sample.speedEstimate));
  assert.deepEqual(speedSections(detail.lines, detail.samples, 20), {
    lines: [], count: 0, isolated: [],
  });
  const above = speedSections(detail.lines, detail.samples, 15);
  assert.deepEqual(above.isolated.map((s) => s.time), [start, start + 60_000, start + 120_000]);
});

test("Uvnitř jedné mezery se sousední odhady nadále vykreslují jako spojité schody", () => {
  const first = estimatedLeg(0, 16, 25);
  const second = estimatedLeg(60, first.readings.at(-1).attributes.longitude, 40);
  const readings = [...first.readings, ...second.readings.slice(1)];
  readings[2].attributes.speed_kmh = undefined;
  const detail = journeyDetail([{ trip_start: iso(0), trip_end: iso(120), readings }]);
  assert.deepEqual(estimateCommands(detail), ["M", "H", "V", "H"]);
  const at = playbackSampleAt(detail.positions, detail.samples, start + 60_000, detail.estimates);
  assert.equal(at.speedEstimate, true);
  assert.equal(at.v, 40);
});

test("Na společném čase přehrávač i výběr na mapě použijí měření a polohu nové části", () => {
  const first = estimatedLeg(0, 16, 25);
  const second = estimatedLeg(60, 17, 40, 21);
  const detail = journeyDetail([first, second]);
  const boundary = start + 60_000;
  const at = (time) => playbackSampleAt(detail.positions, detail.samples, time, detail.estimates, true);
  assert.equal(at(boundary - 1).v, 25);
  assert.equal(at(boundary - 1).speedEstimate, true);
  assert.ok(at(boundary - 1).mapPoint[1] < 16.01);
  assert.deepEqual(at(boundary).mapPoint, [50, 17]);
  assert.equal(at(boundary).v, 21);
  assert.equal(at(boundary).speedEstimate, undefined);
  assert.equal(sampleAt(detail.samples, boundary).v, 21);
  assert.equal(at(boundary + 1).v, 40);
  assert.equal(at(boundary + 1).speedEstimate, true);
  assert.ok(at(boundary + 1).mapPoint[1] > 17);
  const map = Object.assign(Object.create(TripMap.prototype), {
    screen: ([, lon]) => [(lon - 16) * 1000, 0],
  });
  assert.equal(map.pickReplayTime(detail.positions, 500, 0, 30), null);
  assert.equal(map.pickReplayTime(detail.positions, 1000, 0, 30), boundary);
});

test("Pauzu mezi odhady nepřemostí rychlost, poloha ani poslední známý bod", () => {
  const detail = journeyDetail([estimatedLeg(0, 16, 25), estimatedLeg(65, 17, 40)]);
  const time = start + 62_000;
  const paused = playbackSampleAt(detail.positions, detail.samples, time, detail.estimates, true);
  assert.equal(paused.v, undefined);
  assert.equal(paused.speedEstimate, undefined);
  assert.equal(paused.mapPoint, undefined);
  assert.equal(paused.lastPositionTime, undefined);
  assert.deepEqual(estimateCommands(detail), ["M", "H", "M", "H"]);
});

test("Myš, kliknutí i přehrávač na společném bodu ukazují měření nové části", () => {
  const first = estimatedLeg(0, 16, 25);
  const shared = first.readings.at(-1).attributes.longitude;
  const detail = journeyDetail([first, estimatedLeg(60, shared, 40, 21)]);
  const card = { kind: "jizdy", hass: {}, render() {}, highlight() {} };
  const feed = subscribe(card, "device_tracker.vozidlo");
  card.feed = feed;
  try {
    Object.assign(feed, detail);
    const screen = ([, lon]) => [(lon - shared) * 100_000, 0];
    const map = Object.assign(Object.create(TripMap.prototype), {
      card, screen, speedMarker: { style: {} },
      node: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
      points: feed.samples.map((s) => [...screen(s.mapPoint), s]),
      edges: [],
      pickSamples: feed.samples,
    });
    for (const [clientX, speed] of [[-50, 25], [0, 21], [50, 40]]) {
      const event = { pointerType: "mouse", clientX, clientY: 0, target: { closest: () => null } };
      map.inspect(event);
      assert.equal(feed.hover.v, speed);
      map.inspect(event, true);
      assert.equal(feed.playbackSample.v, speed);
      map.updateSpeedMarker(feed.playbackSample);
      assert.equal(map.speedMarker.hidden, clientX !== 0);
    }
  } finally {
    feed.detach(card);
  }
});
