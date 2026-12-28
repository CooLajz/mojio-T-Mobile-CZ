import {
  MAX_GAP,
  DEFAULT_SPEED_MAX,
  scaledSpeedStops,
  speedMinimum,
  speedRatio,
  speedColor,
  economy,
  OVER_LIMIT_COLOR,
  sampleColor,
  overLimitRuns,
} from "./measurements.js";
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
export function sampleSpeed(s, limit = null) {
  if (s.speedEstimate) return "Odhad z GPS · " + speed(s.v);
  const prefix = s.interpolated ? "≈ " : "";
  if (limit != null && s.v > limit && Math.round(s.v) === limit) {
    // Po zaokrouhlení na celé km/h by překročení vypadalo jako rovnost.
    return (
      prefix + (Math.round(s.v * 100) > limit * 100 ? number(s.v, 2, " km/h") : "> " + speed(limit))
    );
  }
  return prefix + speed(s.v);
}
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
  const calendar = new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
  });
  const label = (d) => {
    const value = full.format(d),
      today = new Date();
    if (value === full.format(today)) return "Dnes";
    today.setDate(today.getDate() - 1);
    return value === full.format(today) ? "Včera" : date.format(d);
  };
  const period = (trip, separator, includeYear) => {
    const start = full.format(trip.start);
    const end = full.format(trip.end);
    const endDate = start === end ? "" : (includeYear ? end : date.format(trip.end)) + " ";
    return `${includeYear ? start : label(trip.start)}${separator}${time.format(trip.start)} – ${endDate}${time.format(trip.end)}`;
  };
  return {
    time: time.format,
    seconds: seconds.format,
    date: date.format,
    calendarDate: calendar.format,
    label,
    period: (trip, separator = " ") => period(trip, separator, false),
    periodWithYear: (trip) => period(trip, " ", true),
  };
}

const icons = {
  calendar:
    '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18M8 15h3"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  pin: '<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0z"/><circle cx="12" cy="10" r="2.6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  battery: '<path d="M2 6h20v14H2zM5 6V3h3v3m8 0V3h3v3M5 12h4m-2-2v4m8-2h4"/>',
  power: '<path d="M12 2v10m-5-7a9 9 0 1 0 10 0"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  next: '<path d="m9 5 7 7-7 7"/>',
  down: '<path d="m5 9 7 7 7-7"/>',
  edit: '<path d="m15 6 3 3M5 19l4-1L20 7l-4-4L5 14z"/>',
  filter: '<path d="M4 5h16l-6 7v5l-4 2v-7z"/>',
  skip: '<path d="m6 5 10 7-10 7zM18 5v14"/>',
  car: '<path d="m5 11 2-5h10l2 5m-15 0h16v7H4zm2 7v2m12-2v2m-11-6h2m6 0h2"/>',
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
  const min = Math.round((t.trip_duration ?? (t.end - t.start) / 1000) / 60);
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

export function driveClock(start, now = Date.now()) {
  if (!Number.isFinite(start)) return "—";
  const elapsed = Math.max(0, Math.floor((now - start) / 1000));
  const minutes = Math.floor(elapsed / 60);
  const seconds = String(elapsed % 60).padStart(2, "0");
  if (minutes < 60) return minutes + ":" + seconds;
  return Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0") + ":" + seconds;
}

export function overview(card) {
  const { hass, entity, config, feed, fmt } = card,
    tracker = hass.states[entity],
    data = card.overviewData ?? related(hass, entity);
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
  const start = Date.parse(data.parked_since?.state);
  const hasParkTime = parked && Number.isFinite(start);
  const stopped = hasParkTime ? start : Date.parse(data.trip_end?.state);
  const tripTime = hasParkTime ? "Zaparkováno od" : "Konec poslední jízdy";
  const stoppedValue = Number.isFinite(stopped)
    ? fmt.label(stopped) + " " + fmt.time(stopped)
    : "—";
  const clock = `<time class="drive-clock">${driveClock(feed?.start)}</time>`;
  const km = (feed?.distanceEstimated ? "≈ " : "") + distanceNumber(feed?.distance, " km");
  const progress = active
    ? stat(
        "clock",
        "Čas a vzdálenost",
        `<span class="drive-progress">${clock}<span>${km}</span></span>`,
      )
    : stat("clock", tripTime, stoppedValue);
  const state = (key) => {
    const v = data[key]?.state;
    return v && Number.isFinite(+v) ? +v : null;
  };
  const ignition = { on: "Zapnuto", off: "Vypnuto" }[data.ignition?.state] ?? "—";
  return `<div class="overview"><div class="intro"><h2>${vehicleName(hass, entity, config)}</h2>
    <div><i class="dot" style="--color:${active ? "var(--mint)" : parked ? "var(--green)" : "var(--muted)"}"></i>${status}</div>
    ${zoneButton(tracker)}
    </div>${gauge(parked && !active ? 0 : tracker.attributes.speed_kmh)}</div>
    <div class="stats">${progress}
    ${stat("battery", "Baterie", number(state("battery"), 1, " V"))}${stat("power", "Zapalování", ignition)}</div>`;
}

export function graph(card) {
  const { feed, fmt } = card,
    t = feed.current,
    samples = feed.samples,
    estimates = feed.estimates ?? [],
    colorMaximum = feed.colorMaximum ?? DEFAULT_SPEED_MAX,
    limit = feed.bookLimit === undefined ? (card.speedLimit ?? null) : feed.bookLimit;
  const trips = feed.graphTrips ?? feed.trips;
  const index = trips.indexOf(t);
  const recent = t.disconnected
    ? "Čeká na stav vozidla"
    : t.finishing
      ? "Čeká na dokončení"
      : "Živě";
  const button = (key, title, disabled) =>
    `<button aria-label="${title}" data-action="${key}" ${disabled ? "disabled" : ""}>${icon(key)}</button>`;
  const header = `<header><div><h2>Rychlost</h2><span>${
    t.active
      ? `<span class="live-status"><i class="dot"></i>${recent}</span> · od ${fmt.time(t.start)}`
      : fmt.period(t)
  }</span></div>
    <nav>${button("back", "Starší jízda", index >= trips.length - 1 && !feed.more)}${button("next", "Novější jízda", index <= 0 && !feed.offset)}</nav></header>`;
  const footer = `<footer><span>${t.active ? (t.finishing || t.disconnected ? "Poslední" : "Teď") : "Průměr"} <b>${speed(t.active ? t.speed : t.trip_average_speed)}</b></span>
    <span>Maximum <b>${
      feed.bookScale?.mode === "dynamic" && Number.isFinite(feed.speedPeak)
        ? speed(feed.speedPeak)
        : speed(t.trip_max_speed ?? feed.speedPeak)
    }</b></span></footer>`;
  if (!samples.length) {
    const msg = feed.historyError
      ? "Historie HA není dostupná."
      : t.active
        ? "Čeká se na rychlost z této jízdy…"
        : "Pro tuto jízdu nejsou v archivu záznamy rychlosti.";
    return header + `<div class="empty">${msg}</div>` + footer;
  }
  const w = card.plotWidth > 0 ? card.plotWidth : Math.max(130, card.width - 32),
    h = card.plotHeight || 150;
  const top = h < 125 ? 29 : 36,
    bottom = h - 20,
    l = limit == null ? 33 : 39,
    r = w - (t.end - t.start < 300000 ? 27 : 18);
  const configuredMax =
    feed.bookScale?.mode === "dynamic" || colorMaximum !== DEFAULT_SPEED_MAX ? colorMaximum : 0;
  const peak = estimates.reduce((m, p) => Math.max(m, p.v ?? 0), Math.max(limit ?? 0, configuredMax));
  const max = samples.reduce((m, p) => Math.max(m, p.v), peak);
  const divisions = h < 125 ? 2 : 3;
  const step = Math.max(10, Math.ceil(max / (10 * divisions)) * 10);
  const x = (time) => l + ((r - l) * (time - t.start)) / (t.end - t.start);
  const y = (v) => bottom - ((bottom - top) * v) / (divisions * step);
  const half = Math.min((w - 40) / 2, limit != null ? 97 : 85);
  card.chart = { x, y, l, r, w, h, half, limit, colorMaximum };
  const groups = [];
  for (const s of samples) {
    if (s.interpolated) continue;
    if (!groups.length || s.breakBefore || s.time - groups.at(-1).at(-1).time > MAX_GAP)
      groups.push([]);
    groups.at(-1).push(s);
  }
  let nextEstimate = 0;
  const gaps = groups
    .slice(1)
    .map(([after], i) => {
      const before = groups[i].at(-1);
      if (after.breakBefore) return "";
      while (nextEstimate < estimates.length && estimates[nextEstimate].end <= before.time)
        nextEstimate++;
      const line = (start, end) => {
        const value = (time) => before.v + (after.v - before.v) *
          ((time - before.time) / (after.time - before.time));
        return `<line class="speed-gap" x1="${x(start)}" y1="${y(value(start))}" x2="${x(end)}" y2="${y(value(end))}"
          stroke="var(--muted)" stroke-opacity=".75" stroke-width="2" stroke-dasharray="4 4"/>`;
      };
      let start = before.time, gap = "";
      for (let j = nextEstimate; j < estimates.length && estimates[j].start < after.time; j++) {
        const estimate = estimates[j];
        if (estimate.start > start) gap += line(start, estimate.start);
        start = Math.max(start, estimate.end);
      }
      return gap + (start < after.time ? line(start, after.time) : "");
    })
    .join("");
  const visibleEstimates = estimates.filter(({ conflict }) => !conflict);
  const estimateTrace = visibleEstimates.map(({ start, end, v, breakBefore }, i) => {
    const join = !breakBefore && visibleEstimates[i - 1]?.end === start;
    const prefix = join ? "V" + y(v).toFixed(2) : "M" + x(start).toFixed(2) + " " + y(v).toFixed(2);
    return prefix + "H" + x(end).toFixed(2);
  }).join("");
  const estimated = estimateTrace
    ? `<path class="speed-estimate-trace" d="${estimateTrace}" fill="none" stroke="var(--muted)" stroke-width="2.5" stroke-dasharray="5 3"/>`
    : "";
  const coords = (rows) =>
    rows.map((s) => x(s.time).toFixed(2) + "," + y(s.v).toFixed(2)).join(" ");
  const strokeWidth = 2.7;
  const trace = groups
    .map((group) => {
      if (group.length === 1) {
        const s = group[0];
        return `<circle cx="${x(s.time)}" cy="${y(s.v)}" r="2.6" fill="${sampleColor(s.v, limit, colorMaximum)}"/>`;
      }
      const d = coords(group);
      const over =
        limit == null
          ? ""
          : overLimitRuns(group, limit)
              .map((run) => {
                const points = coords(run);
                return `<polygon points="${x(run[0].time)},${y(limit)} ${points} ${x(run.at(-1).time)},${y(limit)}" fill="${OVER_LIMIT_COLOR}" fill-opacity=".29"/>
        <polyline class="over-limit" stroke="${OVER_LIMIT_COLOR}" stroke-width="${strokeWidth + 0.6}" fill="none" stroke-linecap="round" stroke-linejoin="round" points="${points}"/>`;
              })
              .join("");
      return `<polygon points="${x(group[0].time)},${bottom} ${d} ${x(group.at(-1).time)},${bottom}" fill="url(#fade)"/>
      <polyline stroke="url(#spectrum)" stroke-width="${strokeWidth}" fill="none" stroke-linecap="round" stroke-linejoin="round" points="${d}"/>${over}`;
    })
    .join("");
  const threshold =
    limit == null
      ? ""
      : `<g class="speed-threshold" transform="translate(0 ${y(limit)})">
    <path d="M${l} 0H${r}" stroke="${OVER_LIMIT_COLOR}" stroke-width="1.6" stroke-dasharray="6 4"/>
    <rect x="0" y="-9" width="34" height="18" rx="5" fill="#ba1637"/>
    <text x="17" y="4.4" text-anchor="middle" fill="#fff" font-size="12.5" font-weight="700">${limit}</text>
    </g>`;
  const grid = Array.from({ length: divisions + 1 }, (_, i) => {
    const v = i * step;
    if (limit != null && Math.abs(y(v) - y(limit)) < 19) return "";
    return `<path stroke="var(--line)" d="M${l} ${y(v)}H${r}"/>
    <text x="${l - 7}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  }).join("");
  const ticks = w < 220 ? 1 : w < 360 ? 2 : 4;
  const timeLabel = t.end - t.start < 300000 ? fmt.seconds : fmt.time;
  const times = Array.from({ length: ticks + 1 }, (_, i) => {
    const time = t.start + ((t.end - t.start) * i) / ticks;
    return `<text x="${x(time)}" y="${h - 3}" text-anchor="middle">${timeLabel(time)}</text>`;
  }).join("");
  return (
    header +
    `<svg class="chart" role="slider" tabindex="0" aria-label="Rychlost v čase${limit == null ? "" : ", limit " + limit + " km/h"}" aria-valuemin="0" aria-valuemax="${Math.round((samples.at(-1).time - samples[0].time) / 1000)}" aria-valuenow="0" viewBox="0 0 ${w} ${h}">
    <defs>
    <linearGradient id="spectrum" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${y(speedMinimum(colorMaximum))}" y2="${y(colorMaximum)}">
      ${scaledSpeedStops(colorMaximum)
        .map(([v, c]) => `<stop offset="${speedRatio(v, colorMaximum)}" stop-color="${c}"/>`)
        .join("")}
    </linearGradient>
    <linearGradient id="fade" x2="0" y2="1"><stop stop-color="var(--mint)" stop-opacity=".36"/><stop offset="100%" stop-color="var(--mint)" stop-opacity=".035"/></linearGradient></defs>
    <text x="1" y="14">km/h</text>${grid}${times}${threshold}${gaps}${estimated}${trace}
    <g class="cursor" visibility="hidden"><line y2="${bottom}" stroke="currentColor" stroke-dasharray="4 3"/>
    <circle r="5.5" stroke="var(--panel)" stroke-width="2"/><g class="bubble" font-size="12">
    <rect x="-${half}" y="-28" width="${half * 2}" height="27" rx="7" stroke="var(--mint)" fill="var(--panel)"/>
    <text text-anchor="middle" y="-10" font-weight="600"></text></g></g></svg>` +
    (feed.approximate ? '<div class="note">Orientační průběh podle času zápisu v HA</div>' : "") +
    (visibleEstimates.length ? '<div class="note">Odhad rychlosti z GPS</div>' : "") +
    footer
  );
}

export function periodStats(rows) {
  let distance = 0,
    litres = 0,
    count = 0,
    missing = 0;
  for (const row of rows) {
    missing += row.missing || 0;
    if (!row.count || !(row.distance > 0) || !Number.isFinite(row.litres)) continue;
    count += row.count;
    distance += row.distance;
    litres += row.litres;
  }
  return {
    count,
    distance,
    litres,
    missing,
    average: distance > 0 ? (100 * litres) / distance : null,
  };
}

function archiveNotice(data) {
  if (data.online === false)
    return (
      '<div class="note">Mojio je offline. Zobrazují se uložené jízdy.' +
      (data.complete === false ? " Archiv zatím není úplný." : "") +
      "</div>"
    );
  if (data.write_error)
    return '<div class="note">Poslední měření se nepodařilo uložit. Zápis se zopakuje.</div>';
  if (data.sync_error || data.import_error) {
    const last = data.last_sync
      ? " Poslední synchronizace " + new Date(data.last_sync).toLocaleString("cs-CZ") + "."
      : "";
    return '<div class="note">Archiv se nepodařilo aktualizovat.' + last + "</div>";
  }
  if (data.complete === false)
    return '<div class="note">Import historie ještě není dokončen. Souhrny se mohou změnit.</div>';
  return "";
}

function stepButton(action, enabled, title) {
  return `<button data-action="${action}" aria-label="${title}" ${enabled ? "" : "disabled"}>${icon(action === "older" ? "back" : "next")}</button>`;
}

function bars(rows, byDistance = false) {
  const max = Math.max(0, ...rows.map((row) => row.value ?? 0));
  let step = Math.max(1, Math.ceil(max / 4));
  if (byDistance && max > 0) {
    const target = Math.max(0.01, max / 4);
    const magnitude = 10 ** Math.floor(Math.log10(target));
    step = [1, 2, 5, 10].find((tick) => tick * magnitude >= target) * magnitude;
  }
  const format = byDistance ? distanceNumber : (value) => number(value, 1);
  const labels = [0, 1, 2, 3, 4]
    .map(
      (i) =>
        `<span style="bottom:${i * 25}%">${(step * i).toLocaleString("cs-CZ", { maximumFractionDigits: 2 })}</span>`,
    )
    .join("");
  return `<div class="columns"><div class="scale" aria-hidden="true">${labels}</div><div class="bars">
    ${rows
      .map(
        ({
          action,
          value,
          title,
          label,
          selected,
        }) => `<button ${action} title="${title}" aria-label="${title}" aria-pressed="${selected}">
       ${Number.isFinite(value) ? `<i style="height:${(value / (4 * step)) * 100}%"><b>${format(value)}</b></i>` : '<b class="absent">—</b>'}
       <span>${label}</span></button>`,
      )
      .join("")}</div></div>`;
}

const tripCount = (n) => (n === 1 ? "1 jízda" : n + " " + (n >= 2 && n <= 4 ? "jízdy" : "jízd"));
function periodLabel(key, monthly, short = false, compact = false) {
  // Datum odjezdu již odpovídá časovému pásmu HA.
  const [y, m, d] = key.split("-").map(Number);
  if (monthly)
    return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("cs-CZ", {
      month: short ? "short" : "long",
      year: short ? undefined : "numeric",
      timeZone: "UTC",
    });
  if (short && compact) return d + ".";
  return d + ". " + m + "." + (short ? "" : " " + y);
}
function distanceNumber(value, unit = "") {
  if (value > 0 && value < 0.01) return "&lt; 0,01" + unit;
  return number(value, value > 0 && value < 0.1 ? 2 : 1, unit);
}

function distanceTotals(rows, title) {
  let total = 0,
    count = 0,
    missing = 0;
  for (const row of rows) {
    total += row.distance ?? 0;
    count += row.count;
    missing += row.missing;
  }
  const value = count || !missing ? total : null;
  return `<div class="summary" aria-live="polite">
    <div><span>${title}</span><b>${distanceNumber(value)} <small>km</small></b></div>
    <div class="totals"><span>${tripCount(count + missing)}</span></div>
    </div>
    ${missing ? `<div class="note">Počet jízd bez údaje o vzdálenosti je ${missing}.</div>` : ""}`;
}

function consumptionTotals(rows, title) {
  const stats = periodStats(rows);
  return `<div class="summary" aria-live="polite">
    <div><span>${title}</span><b>${number(stats.average, 2)} <small>l/100 km</small></b></div>
    <div class="totals">${stats.count ? `<span>${tripCount(stats.count)}</span><span>${number(stats.distance, 1, " km")} · ${litres(stats.litres)}</span>` : "Žádná jízda s údaji"}</div>
    </div>
    ${stats.missing ? `<div class="note">Počet jízd bez údajů o spotřebě je ${stats.missing}.</div>` : ""}`;
}

function periodSwitch(options, period, label) {
  const buttons = options
    .map(
      ([key, letter, title]) =>
        `<button type="button" data-period="${key}" aria-pressed="${period === key}" aria-label="${title}" title="${title}">${letter}</button>`,
    )
    .join("");
  return `<div class="period-switch" role="group" aria-label="${label}">${buttons}</div>`;
}

const periodTabs = [
  ["day", "D", "Dny"],
  ["month", "M", "Měsíce"],
];

function periodView(card) {
  const { feed } = card,
    data = feed.current,
    rows = data.periods;
  const monthly = card.period === "month";
  const label = (row, short = false) =>
    periodLabel(row.start, monthly, short, card.width < 380 && rows.length <= 7);
  const selected = rows.find((row) => row.start === feed.selectedPeriod);
  const byDistance = card.kind === "kilometry";
  const displayed = selected ? [selected] : rows;
  const range = rows.length === 1 ? label(rows[0]) : label(rows[0]) + " – " + label(rows.at(-1));
  const periods = rows.map((row) => ({
    action: `data-period-key="${row.start}"`,
    value: byDistance ? row.distance : row.average,
    label: label(row, true),
    title:
      label(row) +
      " · " +
      (byDistance
        ? distanceNumber(row.distance, " km") + " · " + tripCount(row.count + row.missing)
        : number(row.average, 2, " l/100 km") + " · " + tripCount(row.count)),
    selected: selected === row,
  }));
  const summary = byDistance
    ? distanceTotals(displayed, selected ? label(selected) : "Celkem za období")
    : consumptionTotals(displayed, selected ? label(selected) : "Průměr za období");
  return `<nav class="period-nav">
    ${stepButton("older", data.more, "Starší období")}
    <span>${range}</span>
    ${stepButton("newer", feed.offset > 0, "Novější období")}</nav>
    ${bars(periods, byDistance)}
    ${summary}
    ${archiveNotice(data)}`;
}

function tagPicker(feed) {
  const tags = feed.book ? feed.current?.tags ?? feed.book.tags : feed.tags;
  const selected = (feed.book ?? feed).tag;
  if (!tags?.length) return "";
  return `<label class="picker tag-picker" ${selected ? 'data-filtered="true"' : ""}>
    <span class="tag-filter-icon" aria-hidden="true">${icon("filter")}</span>
    <select data-action="tag" aria-label="Filtrovat jízdy podle štítku">
    <option value="">Všechny štítky</option>
    ${tags.map((tag) => `<option value="${escape(tag.id)}" ${tag.id === selected ? "selected" : ""}>${escape(tag.name)}</option>`).join("")}
    </select>${icon("down")}</label>`;
}

function summaryHeading(title, unit, controls) {
  return `<header class="summary-header"><div><h2>${title}</h2><span>${unit}</span></div>
    <div class="header-tools">${controls}</div></header>`;
}

export function consumption(card) {
  const { feed, fmt, minimum, period, count } = card;
  const heading = summaryHeading("Spotřeba", "l/100 km",
    periodSwitch([...periodTabs, ["trip", "J", "Jízdy"]], period, "Zobrazení spotřeby") +
    tagPicker(feed) +
    picker("minimum", "Minimální délka jízdy", [0, 1, 5, 10, 20, 50], minimum,
      (v) => v ? "Nad " + number(v, Number.isInteger(v) ? 0 : 1) + " km" : "Všechny"));
  if (period !== "trip") return feed.current ? heading + periodView(card) : heading;
  if (feed.pending && !feed.current) return heading;
  const rows = economy(feed.trips, minimum, count);
  if (!rows.length)
    return heading + '<div class="empty">Žádná jízda s údajem o spotřebě nevyhovuje filtru.</div>';
  return (
    heading +
    bars(
      rows.map((t) => ({
        action: `data-index="${feed.trips.indexOf(t)}"`,
        value: t.trip_consumption,
        label: fmt.date(t.start),
        selected: t === feed.current,
        title:
          fmt.period(t) +
          " · " +
          number(t.trip_distance, 1) +
          " km · " +
          number(t.trip_consumption, 1) +
          " l/100 km",
      })),
    ) +
    '<div class="note chosen" aria-live="polite"></div>' +
    archiveNotice(feed)
  );
}

export function distance(card) {
  const heading = summaryHeading("Ujeté kilometry", "km",
    periodSwitch(periodTabs, card.period, "Zobrazení ujetých kilometrů") + tagPicker(card.feed));
  return card.feed.current ? heading + periodView(card) : heading;
}

export function speedLegendTicks(maximum, width, font = 12) {
  const minimum = speedMinimum(maximum);
  const position = (v) => speedRatio(v, maximum) * width;
  const halfLabel = (v) => (number(v).length * font * 0.65) / 2;
  const gap = 6;
  const spacing = 2 * halfLabel(maximum) + gap;
  const step = Math.max(10, Math.ceil(((maximum - minimum) * spacing) / width / 10) * 10);
  const ticks = [minimum];
  for (let value = step; value < maximum; value += step) {
    const prev = ticks.at(-1);
    if (
      position(value) - position(prev) >= halfLabel(value) + halfLabel(prev) + gap &&
      width - position(value) >= halfLabel(value) + halfLabel(maximum) + gap
    )
      ticks.push(value);
  }
  if (Math.round(minimum) !== Math.round(maximum)) ticks.push(maximum);
  return ticks;
}

export function legend(colored, maximum = DEFAULT_SPEED_MAX, width = 300, font = 12) {
  const position = (v) => speedRatio(v, maximum) * 100;
  const gradient = colored ? scaledSpeedStops(maximum)
    .map(([v, c]) => c + " " + position(v) + "%").join(",") : "";
  const background = colored ? `linear-gradient(to right,${gradient})` : "#8a939d";
  const label = colored ? `Rychlost v km/h do ${number(maximum)}` : "Trasa bez časově spárované rychlosti";
  const ticks = speedLegendTicks(maximum, width, font);
  return `<div class="legend spectrum" aria-label="${label}" ${colored ? "" : `title="${label}"`}>
    <div><i style="background:${background}"></i>
      <div>${ticks.map((v) => `<span style="left:${position(v)}%">${number(v)}</span>`).join("")}</div>
    </div><span>km/h</span></div>`;
}
function bookFilter(feed) {
  const filter = feed.shownFilter;
  if (!filter) return "";
  const period = periodLabel(filter.key, filter.period === "month");
  const count = Number.isInteger(feed.total) ? " · " + tripCount(feed.total) : "";
  return `<div class="book-filter">
    <strong>${icon("calendar")}${period}${count}</strong>
    <button data-action="clear-period" aria-label="Zrušit filtr období">Zrušit filtr ${icon("close")}</button>
    </div>`;
}

function bookDistance(km) {
  if (Number.isFinite(km) && km >= 0 && km < 1)
    return (km * 1000).toLocaleString("cs-CZ", { maximumFractionDigits: 1 }) + " m";
  return number(km, 1, " km");
}

function timeSpan(seconds) {
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const rest = total % 60;
  const parts = [hours ? hours + " h" : "", minutes ? minutes + " min" : "",
    rest ? rest + " s" : ""].filter(Boolean);
  return parts.length ? parts.join(" ") : "0 s";
}

export function chapterTitle(chapter) {
  return chapter.name || (chapter.kind === "idle" ? "Volnoběh" : "Zastávka");
}

export function chapterJump(chapter, index, fmt) {
  return `<button type="button" data-chapter="${index}">
    <span class="chapter-icon${chapter.kind === "idle" ? " chapter-idle" : ""}">${icon(chapter.kind === "idle" ? "clock" : "pin")}</span>
    <span><strong>${escape(chapterTitle(chapter))}</strong><small>${fmt.label(chapter.stamp)} · ${fmt.seconds(chapter.stamp)}</small></span>
    <b>${timeSpan(chapter.duration)}</b></button>`;
}

export function chapters(card) {
  const { feed, fmt } = card;
  const heading = `<header><div><h2>Kapitoly jízdy</h2>
    ${feed.current ? `<span>${escape(feed.current.journey_name || fmt.period(feed.current))}</span>` : ""}</div></header>`;
  if (!feed.chapters.length) return heading + '<div class="empty">Pro vybranou jízdu nejsou uložené kapitoly.</div>';
  return heading + `<div class="chapter-list">${feed.chapters.map((chapter, i) =>
    `<div class="chapter-row">${chapterJump(chapter, i, fmt)}
      ${chapter.kind === "pause" && card.hass.user?.is_admin ? `<button data-name-pause="${i}" aria-label="Pojmenovat zastávku">Upravit</button>` : ""}</div>`,
  ).join("")}</div>`;
}

function selectedDetails(trip) {
  if (!trip.parts) return "";
  return `<div class="selected-trip">
    <strong>${escape(trip.journey_name)}</strong>
    <span>${trip.visible_parts}/${trip.parts.length} částí · Doba jízdy ${timeSpan(trip.trip_duration)} · Celkem ${timeSpan(trip.elapsed_duration)}</span>
    ${trip.fuel_parts < trip.visible_parts ? `<small>Palivo doloženo u ${trip.fuel_parts}/${trip.visible_parts} částí (${bookDistance(trip.fuel_distance)}).</small>` : ""}
    </div>`;
}

function rowTags(trip, feed) {
  const tags = (feed.tags ?? []).filter(({ id }) => trip.tag_ids?.includes(id));
  if (!tags.length) return "";
  return `<div class="trip-tags">${tags.map((tag) =>
    `<button type="button" class="trip-tag" data-tag="${escape(tag.id)}" aria-pressed="${feed.tag === tag.id}">
      <i class="tag-dot" style="--tag-color:${escape(tag.color)}"></i>${escape(tag.name)}</button>`,
  ).join("")}</div>`;
}

export function book(card) {
  const { feed, fmt, count } = card;
  const heading = `<header class="book-header"><h2>Kniha jízd</h2><div class="header-tools">
    ${card.hass?.user?.is_admin
      ? `<button type="button" data-action="edit-book" aria-label="Upravit" title="Upravit">${icon("edit")}<span>Upravit</span></button>`
      : ""}
    ${tagPicker(feed)}
    <button class="trip-date" type="button" data-action="trip-date" aria-label="Přejít na datum" title="Přejít na datum">${icon("calendar")}</button>
    ${picker("count", "Počet jízd", [5, 10, 15, 20, 30, 50], count, (n) => n + " " + (n === 1 ? "jízda" : n < 5 ? "jízdy" : "jízd"))}
    </div></header>`;
  const filter = bookFilter(feed);
  const minimum = feed.shownMinimum;
  const live = feed.liveEntry;
  const liveRow = live
    ? `<button class="row trip-live" data-action="live-trip" aria-pressed="${feed.current === live}">
    <span><strong class="live-status"><i class="dot"></i>${live.disconnected ? "Čeká na stav vozidla" : live.finishing ? "Čeká na dokončení" : "Probíhající jízda"}</strong>
      <small>Od ${fmt.time(live.start)} · ${speed(live.speed)}</small></span>
    <span>${live.track?.distanceEstimated ? "≈ " : ""}${bookDistance(live.trip_distance)}</span><span>${duration(live)}</span>
    <span>${number(live.trip_consumption, 1)}<small>${Number.isFinite(live.trip_consumption) ? " l/100 km" : ""}</small></span>
    <span>${litres(live.trip_fuel_used)}</span>${icon("next")}</button>`
    : "";
  if (!feed.current) {
    const message = feed.pending
      ? "Načítání jízd…"
      : minimum
        ? "Žádná dokončená jízda nevyhovuje filtru."
        : feed.shownFilter
          ? "V tomto období nejsou žádné dokončené jízdy."
          : "Zatím není k dispozici dokončená jízda.";
    return (
      heading +
      filter +
      (liveRow ? '<div class="log"><div class="entries">' + liveRow + "</div></div>" : "") +
      (feed.error || liveRow ? "" : '<div class="empty">' + message + "</div>") +
      (feed.pending ? "" : archiveNotice(feed))
    );
  }
  const map = feed.route.length
    ? '<div class="map-slot"></div>'
    : `<div class="empty">${
        feed.current.active ? "Čeká se na polohu z této jízdy…" : "Pro tuto jízdu chybí trasa."
      }</div>`;
  const rows = feed.trips
    .slice(0, count)
    .map(
      (t, i) => `<div class="trip-record"><button class="row" data-index="${i}" aria-pressed="${feed.current === t}">
    <span>${t.journey_name ? `<strong>${escape(t.journey_name)}</strong><small>${fmt.period(t)}</small>` : fmt.period(t, '<br class="date-break"> ')}</span><span>${bookDistance(t.trip_distance)}</span><span>${duration(t)}</span>
    <span>${number(t.trip_consumption, 1)}<small>${Number.isFinite(t.trip_consumption) ? " l/100 km" : ""}</small></span>
    <span>${litres(t.trip_fuel_used)}</span>${icon("next")}</button>${rowTags(t, feed)}</div>`,
    )
    .join("");
  return (
    heading +
    filter +
    selectedDetails(feed.current) +
    map +
    `<div class="log"><div class="row labels"><span>Datum a čas</span><span class="trip-tag-label">Štítky</span><span>Délka</span><span>Doba</span><span><span class="rate-title">Spotřeba</span><span class="rate-unit">l/100 km</span></span><span>Palivo</span></div>
    <div class="entries">${liveRow}${rows}</div></div>
    ${
      feed.offset || feed.more || feed.trips.length > count
        ? `<nav class="period-nav">
      ${stepButton("older", feed.more || feed.trips.length > count, "Starší jízdy")}
      <span>Jízdy ${feed.offset + 1} – ${feed.offset + Math.min(feed.trips.length, count)}</span>
      ${stepButton("newer", feed.offset > 0, "Novější jízdy")}</nav>`
        : ""
    }${archiveNotice(feed)}`
  );
}
