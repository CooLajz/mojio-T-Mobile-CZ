import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeRoute,
  economy,
  measurements,
  matchRoute,
  recordedRoute,
  speedColor,
  tripsFrom,
} from "../custom_components/chytre_auto/cards/measurements.js";
import { subscribe, related } from "../custom_components/chytre_auto/cards/feed.js";
import { TripMap } from "../custom_components/chytre_auto/cards/map.js";
import { LiveTrack, liveView, updateLive } from "../custom_components/chytre_auto/cards/live.js";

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
  assert.equal(new Set([0, 30, 60, 90].map(speedColor)).size, 4);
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
  assert.equal(lines[0].color, speedColor(40));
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
      calls.push(q);
      return { response: { [id]: { trips: [record(120, 12, 8), record(0, 10, 6)] } } };
    },
    callApi: () => new Promise((resolve) => history.push(resolve)),
  };
  const cards = ["jizdy", "rychlost"].map((kind) => ({ hass, kind, render: () => {} }));
  const feed = subscribe(cards[0], id);
  assert.equal(feed, subscribe(cards[1], id));
  try {
    await feed.load();
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].service_data, { limit: 50, include_polyline: true });
    const changed = feed.select(feed.trips[1]);
    history[1]([[row(5, 48, 14)]]);
    await changed;
    history[0]([[row(125, 12, 14)]]);
    await Promise.resolve();
    assert.equal(feed.samples[0].v, 48);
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
      callWS: async () => ({
        response: { [id]: { trips: [{ active: true, completed: false, trip_start: iso(0) }] } },
      }),
      callApi: () => new Promise((resolve) => (finish = resolve)),
    },
  };
  const live = (card.feed = new LiveTrack(card, { last_changed: iso(10) }));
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
    entities: { [id]: { device_id: "a" }, probe: status("a", "probe"), other: status("b", "other") },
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
      callWS: async () => ({
        response: { [id]: { trips: [record(-100, 8, 6), { completed: false, trip_start: iso(-600) }] } },
      }),
      callApi: async () => [[row(10, 30, 14.001), ...(++count === 2 ? [row(50, 50, 14.005)] : [])]],
    },
  };
  const live = (card.feed = new LiveTrack(card, { last_changed: iso(10) }));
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
    track.lines.map((l) => l.color),
    [20, 35, 67.5].map(speedColor),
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
  card.hass.callApi = card.hass.callWS = () => {
    requests++;
  };
  updateLive(card);
  assert.match(card.html, /Zaparkováno/);
  assert.match(card.html, /map-slot/);
  assert.doesNotMatch(card.html, /GPS|legend|km\/h|10:00/);
  assert.deepEqual(card.feed.route, [[50, 14]]);
  const original = card.feed.route;
  card.hass.states[card.entity] = row(1, 0, 14);
  updateLive(card);
  assert.equal(card.feed.route, original);
  card.hass.states[card.entity] = row(2, 0, 14.01);
  updateLive(card);
  assert.deepEqual(card.feed.route, [[50, 14.01]]);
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
  card.hass.callWS = async () => ({
    response: { [card.entity]: { trips: [{ active: true, trip_start: states.trip.last_changed }] } },
  });
  card.hass.callApi = () => new Promise((resolve) => (finish = resolve));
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
  card.hass.callApi = async () => [[]];
  updateLive(card);
  assert.notEqual(card.feed, first);
  assert.deepEqual(card.feed.route, []);
  states[card.entity] = row(35, 21, 14.005);
  updateLive(card);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(card.feed.route, [[50, 14.005]]);
  card.feed.detach();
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
