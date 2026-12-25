import { MAX_GAP, speedStops, speedRatio, speedColor, economy } from "./measurements.js";
import { related } from "./feed.js";

export const escape = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const number = (v, places = 0, unit = "") =>
  Number.isFinite(v)
    ? v.toLocaleString("cs-CZ", { minimumFractionDigits: places, maximumFractionDigits: places }) +
      unit
    : "—";
export function litres(value) {
  if (!Number.isFinite(value) || value < 0) return "—";
  if (value > 0 && value < 0.01) return "&lt; 0,01 l";
  return number(value, 2, " l");
}

export function fuelSummary(fuel) {
  if (!fuel) return '<div class="note">Pro výpočet spotřeby zatím chybí údaje.</div>';
  const estimated = fuel.source === "estimate";
  const label = estimated ? "Odhad za jízdu" : "Palivo za jízdu";
  const average = estimated ? "Průměr vozu" : "Průměr jízdy";
  return `<div class="trip-fuel">
    <div><span>${label}</span><b>${litres(fuel.litres)}</b></div>
    <div><span>${average}</span><b>${number(fuel.average, 1, " l/100 km")}</b></div>
  </div>`;
}

export const speed = (v) => number(v, 0, " km/h");
export const sampleSpeed = (s) => (s.interpolated ? "≈ " : "") + speed(s.v);
const dateFormat = (zone, options) =>
  new Intl.DateTimeFormat("cs-CZ", { timeZone: zone, ...options });
export function formatter(hass) {
  const zone = hass.locale?.time_zone === "local" ? undefined : hass.config?.time_zone;
  const time = dateFormat(zone, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const seconds = dateFormat(zone, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const date = dateFormat(zone, { day: "numeric", month: "numeric" });
  const full = dateFormat(zone, { day: "numeric", month: "numeric", year: "numeric" });
  const label = (d) => {
    const value = full.format(d),
      today = new Date();
    if (value === full.format(today)) return "Dnes";
    today.setDate(today.getDate() - 1);
    return value === full.format(today) ? "Včera" : date.format(d);
  };
  return {
    time: time.format,
    seconds: seconds.format,
    date: date.format,
    label,
    period: (t, separator = " ") =>
      label(t.start) +
      separator +
      time.format(t.start) +
      " – " +
      (full.format(t.start) === full.format(t.end) ? "" : date.format(t.end) + " ") +
      time.format(t.end),
  };
}

const icons = {
  pin: '<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0z"/><circle cx="12" cy="10" r="2.6"/>',
  meter:
    '<path d="M2 19a10.5 10.5 0 1 1 20 0M5 10l1 1m6-5v1m7 3-6 6M2 19h2m16 0h2"/><circle cx="12" cy="17" r="1"/>',
  battery: '<path d="M2 6h20v14H2zM5 6V3h3v3m8 0V3h3v3M5 12h4m-2-2v4m8-2h4"/>',
  power: '<path d="M12 2v10m-5-7a9 9 0 1 0 10 0"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  next: '<path d="m9 5 7 7-7 7"/>',
  down: '<path d="m5 9 7 7 7-7"/>',
};
export const icon = (key) =>
  `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[key]}</svg>`;
function picker(key, label, values, current, option) {
  return `<label class="picker"><select data-action="${key}" aria-label="${label}">${[
    ...new Set([...values, current]),
  ]
    .sort((a, b) => a - b)
    .map((n) => `<option value="${n}" ${n === current ? "selected" : ""}>${option(n)}</option>`)
    .join("")}</select>${icon("down")}</label>`;
}
const duration = (t) => {
  const min = Math.round((t.end - t.start) / 60000);
  return min < 1
    ? "&lt; 1 min"
    : min >= 60
      ? Math.floor(min / 60) + "&nbsp;h " + (min % 60) + "&nbsp;min"
      : min + "&nbsp;min";
};
function gauge(v) {
  const max = Math.max(180, Math.ceil((v || 0) / 60) * 60);
  const ticks = Array.from({ length: 7 }, (_, i) => {
    const a = (i * Math.PI) / 6,
      x = -Math.cos(a),
      y = -Math.sin(a);
    return `<line x1="${110 + x * 75}" y1="${106 + y * 75}" x2="${110 + x * 83}" y2="${106 + y * 83}" stroke="currentColor"/>
      <text x="${110 + x * 95}" y="${110 + y * 95}" font-size="12">${(i * max) / 6}</text>`;
  }).join("");
  return `<svg class="gauge" viewBox="0 0 220 119" text-anchor="middle" fill="currentColor" aria-label="${speed(v)}">
    <path d="M31 106a79 79 0 0 1 158 0" fill="none" stroke="var(--line)" stroke-width="7"/>
    ${ticks}<path d="M31 106a79 79 0 0 1 158 0" pathLength="100" stroke-dasharray="${Math.max(0.5, (100 * Math.max(0, v || 0)) / max)} 101"
      stroke-linecap="round" fill="none" stroke="${speedColor(v || 0)}" stroke-width="7"/>
    <text x="110" y="88" font-weight="720" font-size="41">${number(v)}</text>
    <text x="110" y="108" font-size="13">km/h</text></svg>`;
}
export function vehicleName(hass, id, config) {
  const device = hass.devices?.[hass.entities?.[id]?.device_id];
  return escape(
    config.name ||
      device?.name_by_user ||
      device?.name ||
      hass.states[id]?.attributes.friendly_name ||
      id,
  );
}
export function zoneButton(tracker) {
  const zone =
    { home: "Doma", not_home: "Mimo domov", unknown: "Poloha neznámá", unavailable: "Nedostupné" }[
      tracker.state
    ] ?? tracker.state;
  return `<button class="where" data-action="where">${icon("pin")}<span>${escape(zone)}</span></button>`;
}

export function overview(card) {
  const { hass, entity, config } = card,
    tracker = hass.states[entity],
    data = related(hass, entity);
  const active = data.driving?.state === "on",
    parked = data.parked?.state === "on";
  const status = active
    ? "Probíhá jízda"
    : parked
      ? "Zaparkováno"
      : data.driving?.state === "off"
        ? "Stojí"
        : "Stav neznámý";
  const stat = (name, title, value) =>
    `<div class="stat">${icon(name)}<div><span>${title}</span><b>${value}</b></div></div>`;
  const state = (key) => {
    const v = data[key]?.state;
    return v && Number.isFinite(+v) ? +v : null;
  };
  const ignition = { on: "Zapnuto", off: "Vypnuto" }[data.ignition?.state] ?? "—";
  return `<div class="overview"><div class="intro"><h2>${vehicleName(hass, entity, config)}</h2>
    <div><i class="dot" style="--color:${active ? "var(--mint)" : parked ? "var(--green)" : "var(--muted)"}"></i>${status}</div>
    ${zoneButton(tracker)}
    </div>${gauge(tracker.attributes.speed_kmh)}</div>
    <div class="stats">${stat("meter", "Tachometr", number(state("odometer"), 0, " " + escape(data.odometer?.attributes.unit_of_measurement ?? "km")))}
    ${stat("battery", "Baterie", number(state("battery"), 1, " V"))}${stat("power", "Zapalování", ignition)}</div>`;
}

export function graph(card) {
  const { feed, fmt } = card,
    t = feed.current,
    samples = feed.samples;
  const index = feed.trips.indexOf(t);
  const button = (key, title, disabled) =>
    `<button aria-label="${title}" data-action="${key}" ${disabled ? "disabled" : ""}>${icon(key)}</button>`;
  const header = `<header><div><h2>Rychlost</h2><span>${fmt.period(t)}</span></div>
    <nav>${button("back", "Starší jízda", index === feed.trips.length - 1)}${button("next", "Novější jízda", index === 0)}</nav></header>`;
  const footer = `<footer><span>Průměr <b>${speed(t.trip_average_speed)}</b></span><span>Maximum <b>${speed(t.trip_max_speed)}</b></span></footer>`;
  if (!samples.length) {
    const msg = feed.loading
      ? "Načítání průběhu…"
      : feed.historyError
        ? "Historie HA není dostupná."
        : "Pro tuto jízdu nemá HA záznamy rychlosti.";
    return header + `<div class="empty">${msg}</div>` + footer;
  }
  const w = Math.max(225, card.width - 2 * card.pad),
    h = Math.round(Math.max(150, w * 0.295));
  const top = 36,
    bottom = h - 23,
    l = 33,
    r = w - (t.end - t.start < 300000 ? 27 : 18);
  const max = samples.reduce((m, p) => Math.max(m, p.v), 0);
  const step = Math.max(10, Math.ceil(max / 30) * 10);
  const x = (time) => l + ((r - l) * (time - t.start)) / (t.end - t.start);
  const y = (v) => bottom - ((bottom - top) * v) / (3 * step);
  const half = w >= 450 ? 95 : 81;
  card.chart = { x, y, l, r, w, half };
  const groups = [];
  for (const s of samples) {
    if (s.interpolated) continue;
    if (!groups.length || s.time - groups.at(-1).at(-1).time > MAX_GAP) groups.push([]);
    groups.at(-1).push(s);
  }
  const trace = groups
    .map((group) => {
      const d = group.map((s) => x(s.time).toFixed(2) + "," + y(s.v).toFixed(2)).join(" ");
      if (group.length === 1)
        return `<circle cx="${x(group[0].time)}" cy="${y(group[0].v)}" r="2.6" fill="${speedColor(group[0].v)}"/>`;
      return `<polygon points="${x(group[0].time)},${bottom} ${d} ${x(group.at(-1).time)},${bottom}" fill="url(#fade)"/>
      <polyline stroke="url(#spectrum)" stroke-width="${w >= 450 ? 3.6 : 2.7}" fill="none" stroke-linecap="round" stroke-linejoin="round" points="${d}"/>`;
    })
    .join("");
  const grid = [0, 1, 2, 3]
    .map(
      (i) => `<path stroke="var(--line)" d="M${l} ${y(i * step)}H${r}"/>
    <text x="${l - 7}" y="${y(i * step) + 4}" text-anchor="end">${step * i}</text>`,
    )
    .join("");
  const ticks = w < 360 ? 2 : 4;
  const timeLabel = t.end - t.start < 300000 ? fmt.seconds : fmt.time;
  const times = Array.from({ length: ticks + 1 }, (_, i) => {
    const time = t.start + ((t.end - t.start) * i) / ticks;
    return `<text x="${x(time)}" y="${h - 3}" text-anchor="middle">${timeLabel(time)}</text>`;
  }).join("");
  return (
    header +
    `<svg class="chart" role="slider" tabindex="0" aria-label="Rychlost v čase" aria-valuemin="0" aria-valuemax="${samples.length - 1}" aria-valuenow="0" viewBox="0 0 ${w} ${h}">
    <defs>
    <linearGradient id="spectrum" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${y(1)}" y2="${y(180)}">
      ${speedStops.map(([v, c]) => `<stop offset="${speedRatio(v)}" stop-color="${c}"/>`).join("")}
    </linearGradient>
    <linearGradient id="fade" x2="0" y2="1"><stop stop-color="var(--mint)" stop-opacity=".36"/><stop offset="100%" stop-color="var(--mint)" stop-opacity=".035"/></linearGradient></defs>
    <text x="1" y="14">km/h</text>${grid}${times}${trace}
    <g class="cursor" visibility="hidden"><line y2="${bottom}" stroke="currentColor" stroke-dasharray="4 3"/>
    <circle r="5.5" stroke="var(--panel)" stroke-width="2"/><g class="bubble" font-size="${w >= 450 ? 14.5 : 12}">
    <rect x="-${half}" y="-28" width="${half * 2}" height="27" rx="7" stroke="var(--mint)" fill="var(--panel)"/>
    <text text-anchor="middle" y="-10" font-weight="600"></text></g></g></svg>` +
    (feed.approximate ? '<div class="note">Orientační průběh podle času zápisu v HA</div>' : "") +
    footer
  );
}

export function consumption(card) {
  const { feed, fmt, minimum } = card;
  const rows = economy(feed.trips, minimum, card.config.limit ?? 7);
  const header = `<header><div><h2>Spotřeba</h2><span>l/100 km</span></div>${picker("minimum", "Minimální délka jízdy", [0, 1, 5, 10, 20, 50], minimum, (v) => (v ? "Nad " + number(v, Number.isInteger(v) ? 0 : 1) + " km" : "Všechny"))}</header>`;
  if (!rows.length)
    return header + '<div class="empty">Žádná jízda s údajem o spotřebě nevyhovuje filtru.</div>';
  const top = Math.max(4, Math.ceil(Math.max(...rows.map((t) => t.trip_consumption)) / 4) * 4);
  const labels = [0, 1, 2, 3, 4]
    .map((i) => `<span style="bottom:${i * 25}%">${number((top * i) / 4, 1)}</span>`)
    .join("");
  return (
    header +
    `<div class="columns"><div class="scale">${labels}</div><div class="bars">
    ${rows
      .map(
        (
          t,
        ) => `<button data-index="${feed.trips.indexOf(t)}" title="${fmt.period(t)} · ${number(t.trip_distance, 1)} km · ${number(t.trip_consumption, 1)} l/100 km" aria-pressed="${t === feed.current}">
      <i style="height:${(t.trip_consumption / top) * 100}%"><b>${number(t.trip_consumption, 1)}</b></i>
      <span>${fmt.date(t.start)}</span></button>`,
      )
      .join("")}
    </div></div><div class="note chosen" aria-live="polite"></div>`
  );
}

const gradient = speedStops.map(([v, c]) => c + " " + speedRatio(v) * 100 + "%").join(",");
export function legend(colored) {
  if (!colored)
    return '<div class="legend"><span><i class="dot" style="--color:#a4b4c8"></i>Trasa bez časově spárované rychlosti</span></div>';
  return `<div class="legend spectrum" aria-label="Rychlost v km/h">
    <div><i style="background:linear-gradient(to right,${gradient})"></i>
      <div>${speedStops.map(([v]) => `<span style="left:${speedRatio(v) * 100}%">${v}</span>`).join("")}</div>
    </div><span>km/h</span></div>`;
}
export function book(card) {
  const { feed, fmt, count } = card;
  const heading = `<header><h2>Kniha jízd</h2>${picker("count", "Počet jízd", [5, 10, 15, 20, 30, 50], count, (n) => n + " " + (n === 1 ? "jízda" : n < 5 ? "jízdy" : "jízd"))}</header>`;
  const map = feed.route.length
    ? '<div class="map-slot"></div>' + legend(feed.lines.length)
    : `<div class="empty">${feed.loading ? "Načítání trasy…" : "Pro tuto jízdu chybí trasa."}</div>`;
  const rows = feed.trips
    .slice(0, count)
    .map(
      (t, i) => `<button class="row" data-index="${i}" aria-pressed="${feed.current === t}">
    <span>${fmt.period(t, '<br class="date-break"> ')}</span><span>${number(t.trip_distance, 1, " km")}</span><span>${duration(t)}</span>
    <span>${number(t.trip_consumption, 1)}<small>${Number.isFinite(t.trip_consumption) ? " l/100 km" : ""}</small></span>
    <span>${litres(t.trip_fuel_used)}</span>${icon("next")}</button>`,
    )
    .join("");
  return (
    heading +
    map +
    `<div class="log"><div class="row labels"><span>Datum a čas</span><span>Délka</span><span>Doba</span><span><span class="rate-title">Spotřeba</span><span class="rate-unit">l/100 km</span></span><span>Palivo</span></div>
    <div class="entries">${rows}</div></div>`
  );
}
