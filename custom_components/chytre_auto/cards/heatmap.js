import { available, vehicles } from "./feed.js";
import { VisibleCard } from "./activity.js";
import { styles } from "./styles.js";
import { formatter, vehicleName } from "./views.js";

const date = new Intl.DateTimeFormat("cs-CZ", { dateStyle: "medium", timeZone: "UTC" });
function periodLabel(first, last) {
  const label = (day) => date.format(new Date(day + "T00:00:00Z"));
  return first === last ? label(first) : label(first) + " – " + label(last);
}

export class HeatmapCard extends VisibleCard {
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
  }
  setConfig(config) {
    if (config.entity && !/^device_tracker\.[a-z0-9_]+$/.test(config.entity))
      throw new Error("Zvolte entitu polohy vozidla.");
    const days = config.limit_days === false ? null : (config.days ?? 30);
    if (days !== null && (!Number.isSafeInteger(days) || days < 1))
      throw new Error("Zadejte kladný celý počet dní.");
    if (this.entity === config.entity && this.days === days) return;
    this.release();
    this.entity = config.entity;
    this.days = days;
    this.refresh();
  }
  set hass(value) {
    const previous = this._hass;
    const changed =
      previous?.connection !== value.connection || previous?.user?.id !== value.user?.id;
    if (changed) this.release();
    this._hass = value;
    if (!this.active) return;
    this.theme();
    if (changed || available(value, this.entity) !== this.available) this.refresh();
    else if (
      this.feed &&
      (previous?.locale !== value.locale ||
        previous?.config !== value.config ||
        previous?.devices !== value.devices)
    )
      this.render();
  }
  theme() {
    this.toggleAttribute(
      "light",
      !(this.hass.themes?.darkMode ?? matchMedia("(prefers-color-scheme: dark)").matches),
    );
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
  resume() {
    if (!this.hass) return;
    this.theme();
    if (this.feed && available(this.hass, this.entity)) {
      this.render();
      if (this.due > Date.now()) {
        this.schedule(this.due - Date.now());
        return;
      }
    }
    this.refresh();
  }
  suspend() {
    clearTimeout(this.timer);
    this.request = null;
  }
  release() {
    this.suspend();
    this.feed = this.due = this.signature = undefined;
    this.range.textContent = "";
    this.rangeLabel = null;
    this.status.ariaBusy = "false";
    this.status.textContent = "";
    if (this.tabs) this.tabs.hidden = true;
    this.map?.destroy();
    this.map = null;
    this.body.replaceChildren();
  }
  setLayer(layer) {
    if (this.layer === layer) return;
    this.layer = layer;
    this.mapClass.markLayer(this.tabs, layer);
    this.render();
  }
  schedule(delay) {
    clearTimeout(this.timer);
    if (!this.active) return;
    this.due = Date.now() + delay;
    this.timer = setTimeout(() => this.refresh(), delay);
  }
  retrySoon() {
    this.schedule(5000);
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
    if (!this.active || !this.hass || this.days === undefined) return;
    this.available = available(this.hass, this.entity);
    if (!this.available) {
      this.release();
      this.status.textContent = this.entity
        ? "Poloha vozu není dostupná."
        : "V nastavení vyberte vozidlo.";
      return;
    }
    if (this.request) return;
    this.due = null;
    const request = {};
    this.request = request;
    if (!this.feed) {
      this.status.ariaBusy = "true";
      this.status.textContent = "Načítání heatmapy…";
    }
    try {
      const data = await this.read(this.feed?.key ? { known_key: this.feed.key } : {});
      if (this.request !== request || !this.active) return;
      this.feed = data.unchanged && data.key === this.feed?.key ? { ...this.feed, ...data } : data;
      const signature = JSON.stringify([
        data.key,
        data.running,
        data.pending,
        data.failed,
        data.incomplete,
        data.updated,
      ]);
      if (signature !== this.signature || (this.map?.large ?? this.map)?.needsDraw) this.render();
      this.signature = signature;
      this.schedule(data.running ? 3000 : data.updated ? 30000 : 60000);
    } catch {
      if (this.request !== request) return;
      this.signature = null;
      this.status.ariaBusy = "false";
      this.status.textContent = "Heatmapu se nepodařilo načíst. Další pokus proběhne automaticky.";
      this.retrySoon();
    } finally {
      if (this.request === request) this.request = null;
    }
  }
  render() {
    const data = this.feed;
    if (!this.active || !data) return;
    let period = periodLabel(data.first, data.last);
    if (this.days === null) period = data.updated ? "Celá historie · " + period : "Celá historie";
    const label = vehicleName(this.hass, this.entity, {}) + " · " + period;
    if (this.rangeLabel !== label) this.range.innerHTML = this.rangeLabel = label;
    const hasLayer = !!data.bounds?.[this.layer];
    const hasPoints = Object.keys(data.bounds ?? {}).length > 0;
    if (hasPoints && !this.mapClass) {
      this.loadMap(this.body);
      return;
    }
    if (hasPoints && !this.map) {
      if (!this.tabs) {
        this.tabs = this.mapClass.tabs((layer) => this.setLayer(layer));
        this.body.before(this.tabs);
        this.mapClass.markLayer(this.tabs, this.layer);
      }
      this.body.replaceChildren();
      const node = document.createElement("div");
      node.className = "map";
      node.setAttribute("aria-label", "Četnost jízd na mapě");
      this.map = new this.mapClass(node, this);
      this.body.append(node, this.map.key);
    }
    if (this.tabs && this.tabs.hidden === hasPoints) this.tabs.hidden = !hasPoints;
    if (this.map && !hasPoints) {
      this.map.destroy();
      this.map = null;
      this.body.replaceChildren();
    } else this.map?.update(data);
    const note = [];
    if (!data.updated) {
      note.push(
        data.running ? "Probíhá přepočet heatmapy." : "Spusťte akci Přepočítat heatmapu jízd.",
      );
    } else {
      if (!hasLayer) note.push("V této vrstvě nejsou údaje za vybrané období.");
      const zone = this.hass.locale?.time_zone + "/" + this.hass.config?.time_zone;
      if (zone !== this.zone) {
        this.zone = zone;
        this.clock = formatter(this.hass);
      }
      const clock = this.clock;
      const time = Date.parse(data.updated);
      note.push("Přepočet " + clock.label(time).toLowerCase() + " v " + clock.time(time) + ".");
      if (data.running) note.push("Probíhá další přepočet.");
      else if (data.pending) note.push("Archiv obsahuje změny k dalšímu přepočtu.");
    }
    if (data.failed) note.push("Přepočet se nezdařil.");
    if (data.incomplete) note.push("Import archivu ještě probíhá.");
    const message = note.join(" ");
    if (this.status.textContent !== message) this.status.textContent = message;
    if (this.status.ariaBusy === "true") this.status.ariaBusy = "false";
  }
}
