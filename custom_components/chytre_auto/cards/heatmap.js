import { vehicles } from "./feed.js";
import { TripMap } from "./map.js";
import { styles } from "./styles.js";
import { formatter, vehicleName } from "./views.js";

const layers = {
  routes: ["Trasy", "jízda", "jízdy", "jízd"],
  starts: ["Starty", "odjezd", "odjezdy", "odjezdů"],
  ends: ["Cíle", "příjezd", "příjezdy", "příjezdů"],
};
const colors = [
  [65, 140, 255],
  [24, 208, 236],
  [79, 230, 163],
  [254, 211, 76],
  [247, 66, 105],
];
const gradient =
  "linear-gradient(to right," + colors.map((rgb) => "rgb(" + rgb.join(",") + ")").join(",") + ")";
const sprites = new Map();
const EARTH_METERS = 40030229;

function tabs(select) {
  const panel = document.createElement("nav");
  panel.className = "period-switch heat-layers";
  panel.setAttribute("aria-label", "Vrstva heatmapy");
  for (const [layer, [label]] of Object.entries(layers)) {
    const button = document.createElement("button");
    button.dataset.layer = layer;
    button.textContent = label;
    button.onclick = () => select(layer);
    panel.append(button);
  }
  return panel;
}
function markLayer(panel, layer) {
  for (const button of panel?.children ?? [])
    button.setAttribute("aria-pressed", String(button.dataset.layer === layer));
}

function legend(panel, layer, maximum) {
  const key = layer + "/" + maximum;
  if (panel.dataset.key === key) return;
  panel.dataset.key = key;
  if (!maximum) {
    panel.removeAttribute("aria-label");
    panel.textContent = "Pro tuto vrstvu nejsou v období k dispozici údaje.";
    return;
  }
  const unit = layers[layer][maximum === 1 ? 1 : maximum <= 4 ? 2 : 3];
  panel.innerHTML =
    '<div class="heat-ramp" style="background:' +
    (maximum === 1 ? "rgb(65,140,255)" : gradient) +
    '"></div><div class="heat-labels"><span>' +
    (maximum > 1 ? "1" : "") +
    "</span><span>" +
    maximum.toLocaleString("cs-CZ") +
    " " +
    unit +
    "</span></div>";
  panel.setAttribute("aria-label", "Nejvyšší četnost " + maximum + " " + unit);
}

function colorAt(index) {
  const position = (index / 32) * (colors.length - 1);
  const left = Math.min(colors.length - 2, Math.floor(position));
  return colors[left]
    .map((value, i) => Math.round(value + (colors[left + 1][i] - value) * (position - left)))
    .join(",");
}

function sprite(index) {
  if (sprites.has(index)) return sprites.get(index);
  const color = colorAt(index);
  const image = document.createElement("canvas");
  image.width = image.height = 40;
  const ctx = image.getContext("2d");
  const glow = ctx.createRadialGradient(20, 20, 0, 20, 20, 20);
  glow.addColorStop(0, "rgba(" + color + ",0.95)");
  glow.addColorStop(0.52, "rgba(" + color + ",0.76)");
  glow.addColorStop(1, "rgba(" + color + ",0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 40, 40);
  sprites.set(index, image);
  return image;
}

const touches = (area, box) =>
  area[0] <= box[0] && area[1] <= box[1] && area[2] >= box[2] && area[3] >= box[3];

class HeatMap extends TripMap {
  get heatmap() {
    return true;
  }
  get dialogLabel() {
    return "Heatmapa jízd";
  }
  constructor(node, card, expanded = false) {
    super(node, card, expanded);
    if (expanded) {
      this.tabs = tabs((layer) => card.setLayer(layer));
      this.key.append(this.tabs);
    }
    this.legend = document.createElement("div");
    this.legend.className = "heat-legend";
    this.legend.setAttribute("role", "group");
    this.key.append(this.legend);
    this.points = [];
    this.lines = [];
  }
  update(feed) {
    const layer = this.card.layer;
    const maximum = feed?.maxima?.[layer] ?? 0;
    const bounds = feed?.bounds?.[layer];
    const changedLayer = this.layer !== layer;
    if (changedLayer) {
      this.points = [];
      this.lines = [];
      this.window = null;
    }
    this.layer = layer;
    this.maximum = maximum;
    this.routeMeters = feed?.route_meters ?? 40;
    this.endpointMeters = feed?.endpoint_meters ?? 150;
    this.bounds = bounds;
    markLayer(this.tabs, layer);
    legend(this.legend, layer, maximum);
    if (
      bounds &&
      (!this.center || (!this.manualView && (changedLayer || this.keyId !== feed.key)))
    ) {
      this.keyId = feed.key;
      this.fit();
    } else {
      this.keyId = feed?.key;
      this.draw();
    }
    this.large?.update(feed);
  }
  fit() {
    if (!this.bounds || !this.node.clientWidth) return;
    const [west, north, east, south] = this.bounds;
    const w = Math.max(50, this.node.clientWidth - 68);
    const h = Math.max(40, this.node.clientHeight - (this.expanded ? 158 : 62));
    const scale = Math.min(w / Math.max(1e-8, east - west), h / Math.max(1e-8, south - north));
    this.z = Math.min(16, Math.max(1, Math.log2(scale / 256)));
    this.center = [(west + east) / 2, (north + south) / 2];
    if (this.expanded) this.center[1] += 28 / (256 * 2 ** this.z);
    this.draw();
  }
  draw() {
    if (!this.drawBackground()) return;
    this.paint();
    if (!this.bounds) return;
    const clamp = (v) => Math.min(1, Math.max(0, v));
    const w = this.node.clientWidth / this.scale;
    const h = this.node.clientHeight / this.scale;
    const x = this.left / this.scale;
    const y = this.top / this.scale;
    const view = [clamp(x), clamp(y), clamp(x + w), clamp(y + h)];
    this.visibleBox = view;
    clearTimeout(this.timer);
    const zoom = Math.min(19, Math.max(1, Math.round(this.z)));
    const settings = { key: this.keyId, layer: this.layer, zoom };
    for (const loaded of [this.window, this.pending]) {
      if (
        loaded?.key === settings.key &&
        loaded.layer === settings.layer &&
        loaded.zoom === zoom &&
        touches(loaded.box, view)
      )
        return;
    }
    settings.box = [clamp(x - w * 0.3), clamp(y - h * 0.3), clamp(x + w * 1.3), clamp(y + h * 1.3)];
    this.timer = setTimeout(() => this.loadViewport(settings), 120);
  }
  async loadViewport(view) {
    this.pending = view;
    try {
      const result = await this.card.read({
        known_key: view.key,
        layer: view.layer,
        viewport: view.box,
        zoom: view.zoom,
      });
      if (this.pending !== view || this.keyId !== view.key || this.layer !== view.layer) return;
      if (result.key !== view.key) {
        this.card.refresh();
        return;
      }
      if (touches(view.box, this.visibleBox)) {
        this.points = result.points.sort((a, b) => a[2] - b[2]);
        this.lines = result.lines ?? [];
        this.spacing = result.spacing ?? 0;
        this.window = view;
        this.paint();
      }
    } catch {
      if (this.pending === view) this.card.retrySoon();
    } finally {
      if (this.pending === view) this.pending = null;
    }
  }
  paint() {
    const width = this.node.clientWidth;
    const height = this.node.clientHeight;
    const factor = Math.min(window.devicePixelRatio || 1, 2, 4096 / Math.max(width, height));
    const cw = Math.round(width * factor);
    const ch = Math.round(height * factor);
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    const ctx = this.canvas.getContext("2d");
    ctx.setTransform(factor, 0, 0, factor, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!this.maximum) return;
    if (this.layer === "routes" && this.lines.length) this.paintLines(ctx);
    else this.paintPoints(ctx, width, height);
  }
  colorIndex(hits) {
    return this.maximum <= 1 ? 0 : Math.min(32, Math.round((32 * (hits - 1)) / (this.maximum - 1)));
  }
  pixelsAt(y, meters) {
    return (meters * this.scale * Math.cosh(Math.PI * (1 - 2 * y))) / EARTH_METERS;
  }
  paintLines(ctx) {
    const paths = new Map();
    for (const [hits, points] of this.lines) {
      const index = this.colorIndex(hits);
      if (!paths.has(index)) paths.set(index, new Path2D());
      const path = paths.get(index);
      path.moveTo(points[0] * this.scale - this.left, points[1] * this.scale - this.top);
      for (let i = 2; i < points.length; i += 2)
        path.lineTo(points[i] * this.scale - this.left, points[i + 1] * this.scale - this.top);
    }
    const width = Math.min(9, Math.max(4, 5 + (this.z - 11) * 0.6));
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (const [index, path] of paths) {
      const rgb = colorAt(index);
      ctx.strokeStyle = "rgba(" + rgb + ",0.18)";
      ctx.lineWidth = width + 5;
      ctx.stroke(path);
      ctx.strokeStyle = "rgba(" + rgb + ",0.92)";
      ctx.lineWidth = width;
      ctx.stroke(path);
    }
  }
  paintPoints(ctx, width, height) {
    const routes = this.layer === "routes";
    const routeRadius = Math.max(
      5.5,
      this.pixelsAt(this.center[1], this.routeMeters) * 0.72,
      (this.spacing ?? 0) * this.scale * 1.35,
    );
    for (const [x, y, hits] of this.points) {
      const px = x * this.scale - this.left;
      const py = y * this.scale - this.top;
      const radius = routes ? routeRadius : this.pixelsAt(y, this.endpointMeters);
      const visibleRadius = Math.max(4, radius);
      if (
        px < -visibleRadius ||
        py < -visibleRadius ||
        px > width + visibleRadius ||
        py > height + visibleRadius
      )
        continue;
      const color = this.colorIndex(hits);
      ctx.globalAlpha = routes ? 1 : 0.48;
      ctx.drawImage(sprite(color), px - radius, py - radius, radius * 2, radius * 2);
      ctx.globalAlpha = 1;
      if (!routes) {
        const rgb = colorAt(color);
        if (radius >= 8) {
          ctx.beginPath();
          ctx.arc(px, py, radius, 0, 2 * Math.PI);
          ctx.lineWidth = 1;
          ctx.strokeStyle = "rgba(" + rgb + ",0.35)";
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(px, py, 3.5, 0, 2 * Math.PI);
        ctx.fillStyle = "rgb(" + rgb + ")";
        ctx.fill();
      }
    }
  }
  destroy() {
    clearTimeout(this.timer);
    this.pending = null;
    super.destroy();
  }
}

const date = new Intl.DateTimeFormat("cs-CZ", { dateStyle: "medium", timeZone: "UTC" });
function periodLabel(first, last) {
  const label = (day) => date.format(new Date(day + "T00:00:00Z"));
  return first === last ? label(first) : label(first) + " – " + label(last);
}

export class HeatmapCard extends HTMLElement {
  static getConfigElement() {
    return document.createElement("chytre-auto-editor");
  }
  static getStubConfig(hass) {
    return { entity: vehicles(hass)[0]?.entity_id ?? "", limit_days: true, days: 30 };
  }
  constructor() {
    super();
    this.kind = "heatmap";
    this.layer = "routes";
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML =
      "<style>" +
      styles +
      "</style>" +
      '<ha-card><div class="content heatmap"><header><div><h2>Heatmapa jízd</h2><span></span></div></header>' +
      '<div class="heat-body"></div><div class="note heat-status" aria-live="polite"></div></div></ha-card>';
    this.range = root.querySelector("header span");
    this.body = root.querySelector(".heat-body");
    this.status = root.querySelector(".heat-status");
    this.tabs = tabs((layer) => this.setLayer(layer));
    this.tabs.hidden = true;
    this.body.before(this.tabs);
    markLayer(this.tabs, this.layer);
  }
  setConfig(config) {
    if (config.entity && !/^device_tracker\.[a-z0-9_]+$/.test(config.entity))
      throw new Error("Zvolte entitu polohy vozidla.");
    const days = config.limit_days === false ? null : (config.days ?? 30);
    if (days !== null && (!Number.isSafeInteger(days) || days < 1))
      throw new Error("Zadejte kladný celý počet dní.");
    if (this.entity === config.entity && this.days === days) return;
    if (this.entity !== config.entity) this.reset();
    else this.feed = undefined;
    this.entity = config.entity;
    this.days = days;
    this.refresh();
  }
  set hass(value) {
    const previous = this._hass;
    const changed =
      previous?.connection !== value.connection || previous?.user?.id !== value.user?.id;
    const available =
      !!value.states[this.entity] && value.states[this.entity].state !== "unavailable";
    if (changed) this.reset();
    this._hass = value;
    this.toggleAttribute(
      "light",
      !(value.themes?.darkMode ?? matchMedia("(prefers-color-scheme: dark)").matches),
    );
    if (changed || available !== this.available) {
      this.available = available;
      this.refresh();
    }
  }
  get hass() {
    return this._hass;
  }
  getCardSize() {
    return 8;
  }
  getGridOptions() {
    return { rows: "auto", min_rows: 5, columns: 12, min_columns: 6 };
  }
  connectedCallback() {
    this.refresh();
  }
  disconnectedCallback() {
    this.reset();
  }
  reset() {
    clearTimeout(this.timer);
    this.request = null;
    this.feed = undefined;
    this.range.textContent = "";
    this.map?.destroy();
    this.map = null;
    this.body.replaceChildren();
  }
  setLayer(layer) {
    if (this.layer === layer) return;
    this.layer = layer;
    markLayer(this.tabs, layer);
    this.draw();
  }
  retrySoon() {
    clearTimeout(this.timer);
    if (this.isConnected) this.timer = setTimeout(() => this.refresh(), 5000);
  }
  async read(params) {
    const reply = await this.hass.callWS({
      type: "call_service",
      domain: "chytre_auto",
      service: "get_heatmap",
      service_data: { days: this.days, ...params },
      target: { entity_id: this.entity },
      return_response: true,
    });
    const data = reply.response?.[this.entity];
    if (!data || typeof data.key !== "string") throw new Error("Chybí odpověď heatmapy.");
    return data;
  }
  async refresh() {
    clearTimeout(this.timer);
    if (!this.isConnected || !this.hass || this.days === undefined) return;
    const tracker = this.hass.states[this.entity];
    if (!tracker || tracker.state === "unavailable") {
      this.request = null;
      this.status.textContent = this.entity
        ? "Poloha vozu není dostupná."
        : "V nastavení vyberte vozidlo.";
      return;
    }
    const request = {};
    this.request = request;
    if (!this.feed) this.status.textContent = "Načítání heatmapy…";
    try {
      const data = await this.read(this.feed?.key ? { known_key: this.feed.key } : {});
      if (this.request !== request) return;
      this.feed = { ...this.feed, ...data };
      let period = periodLabel(data.first, data.last);
      if (this.days === null) period = data.updated ? "Celá historie · " + period : "Celá historie";
      this.range.innerHTML = vehicleName(this.hass, this.entity, {}) + " · " + period;
      this.draw();
      const wait = data.running ? 3000 : data.updated ? 30000 : 7000;
      this.timer = setTimeout(() => this.refresh(), wait);
    } catch {
      if (this.request !== request) return;
      this.status.textContent = "Heatmapu se nepodařilo načíst. Další pokus proběhne automaticky.";
      this.retrySoon();
    }
  }
  draw() {
    const data = this.feed;
    if (!data) return;
    const hasLayer = !!data.bounds?.[this.layer];
    const hasPoints = Object.keys(data.bounds ?? {}).length > 0;
    this.tabs.hidden = !hasPoints;
    if (hasPoints && !this.map) {
      const node = document.createElement("div");
      node.className = "map";
      node.setAttribute("aria-label", "Četnost jízd na mapě");
      this.map = new HeatMap(node, this);
      this.body.append(node, this.map.key);
    }
    if (this.map) {
      this.body.hidden = !hasPoints;
      this.map.update(data);
    }
    const note = [];
    if (!data.updated) {
      note.push(
        data.running ? "Počítá se první heatmapa." : "Spusťte akci Přepočítat heatmapu jízd.",
      );
    } else {
      if (!hasLayer) note.push("V této vrstvě nejsou údaje za vybrané období.");
      const clock = formatter(this.hass);
      const time = Date.parse(data.updated);
      note.push("Přepočet " + clock.label(time).toLowerCase() + " v " + clock.time(time) + ".");
      if (data.running) note.push("Probíhá další přepočet.");
      else if (data.pending) note.push("Archiv obsahuje změny k dalšímu přepočtu.");
    }
    if (data.failed) note.push("Přepočet se nezdařil.");
    if (data.incomplete) note.push("Import archivu ještě probíhá.");
    const message = note.join(" ");
    if (this.status.textContent !== message) this.status.textContent = message;
  }
}
