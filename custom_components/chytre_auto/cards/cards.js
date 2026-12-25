import { subscribe, related, vehicles } from "./feed.js";
import { overview, graph, consumption, book, formatter, speed } from "./views.js";
import { styles } from "./styles.js";
import { TripMap } from "./map.js";
import { LiveTrack, liveView } from "./live.js";

const kinds = {
  prehled: ["Přehled auta", "Rychlost, parkování, tachometr, zapalování a baterie.", overview],
  rychlost: ["Rychlost", "Průběh rychlosti vybrané jízdy podle historie HA.", graph],
  spotreba: ["Spotřeba", "Porovnání posledních jízd podle jejich délky.", consumption],
  jizdy: ["Kniha jízd", "Mapa trasy a výběr dokončené jízdy.", book],
  zive: ["Živá jízda", "Poloha a trasa během probíhající jízdy.", liveView],
};

class Editor extends HTMLElement {
  setConfig(config) {
    this.config = config;
    this.update();
  }
  set hass(v) {
    this._hass = v;
    this.update();
  }
  update() {
    if (!this.config || !this._hass) return;
    if (!this.form) {
      this.form = document.createElement("ha-form");
      this.form.computeLabel = (field) =>
        ({
          entity: "Poloha vozidla",
          name: "Název vozidla",
          limit: "Počet jízd",
          min_km: "Jízdy delší než (km)",
        })[field.name];
      this.form.addEventListener("value-changed", (e) => {
        const config = { ...this.config, ...e.detail.value };
        if (this.kind === "zive" && config.entity !== this.config.entity) {
          const old = related(this._hass, this.config.entity).driving;
          const drive = related(this._hass, config.entity).driving;
          if (drive && old && config.visibility) {
            config.visibility = config.visibility.map((rule) =>
              rule.entity === old.entity_id && rule.state === "on"
                ? { ...rule, entity: drive.entity_id }
                : rule,
            );
          }
        }
        this.dispatchEvent(
          new CustomEvent("config-changed", {
            detail: { config },
            bubbles: true,
            composed: true,
          }),
        );
      });
      this.append(this.form);
    }
    const kind = this.config.type.split("-").at(-1);
    const schema = [
      {
        name: "entity",
        required: true,
        selector: { entity: { filter: [{ domain: "device_tracker", integration: "chytre_auto" }] } },
      },
    ];
    if (["prehled", "zive"].includes(kind)) schema.push({ name: "name", selector: { text: {} } });
    if (["jizdy", "spotreba"].includes(kind))
      schema.push({ name: "limit", selector: { number: { min: 1, max: 50, step: 1, mode: "box" } } });
    if (kind === "spotreba")
      schema.push({
        name: "min_km",
        selector: { number: { min: 0, max: 10000, step: 0.1, mode: "box" } },
      });
    this.form.hass = this._hass;
    if (this.kind !== kind) {
      this.kind = kind;
      this.form.schema = schema;
      if (kind === "zive") {
        const help = document.createElement("p");
        help.textContent =
          "Karta se zobrazí pouze při zapnuté entitě Probíhá jízda. U zaparkovaného vozu zůstane náhled prázdný.";
        this.append(help);
      }
    }
    this.form.data = this.config;
  }
}

class AutoCard extends HTMLElement {
  static getConfigElement() {
    return document.createElement("chytre-auto-editor");
  }
  static getStubConfig(hass) {
    const entity = vehicles(hass)[0]?.entity_id ?? "";
    const config = { entity };
    if (this.kind === "jizdy") config.limit = 10;
    if (this.kind === "spotreba") Object.assign(config, { limit: 7, min_km: 1 });
    if (this.kind === "zive") {
      const driving = related(hass, entity).driving;
      if (driving) config.visibility = [{ condition: "state", entity: driving.entity_id, state: "on" }];
    }
    return config;
  }
  constructor() {
    super();
    this.kind = this.constructor.kind;
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${styles}</style><ha-card><div class="content ${this.kind}"></div></ha-card>`;
    this.content = root.querySelector(".content");
    this.resize = new ResizeObserver(() => {
      if (this.width !== this.clientWidth && this.clientWidth) this.render();
    });
    this.content.addEventListener("click", (e) => this.clickControl(e));
    this.content.addEventListener("change", (e) => {
      const key = e.target.dataset.action;
      if (key === "minimum" || key === "count") {
        this[key] = Number(e.target.value);
        this.render();
      }
    });
  }
  setConfig(config) {
    if (config.entity && !/^device_tracker\.[a-z0-9_]+$/.test(config.entity))
      throw new Error("Zvolte entitu polohy vozidla.");
    if (
      config.limit != null &&
      (!Number.isInteger(config.limit) || config.limit < 1 || config.limit > 50)
    )
      throw new Error("Zvolte počet jízd od 1 do 50.");
    if (config.min_km != null && (!Number.isFinite(config.min_km) || config.min_km < 0))
      throw new Error("Délka jízdy musí být nezáporné číslo.");
    if (this.entity !== config.entity) this.release();
    this.entity = config.entity;
    this.config = config;
    this.minimum = config.min_km ?? 1;
    this.count = config.limit ?? 10;
    this.refresh(true);
  }
  set hass(value) {
    if (this._hass?.connection !== value.connection || this._hass?.user?.id !== value.user?.id)
      this.release();
    this._hass = value;
    this.refresh();
  }
  get hass() {
    return this._hass;
  }
  connectedCallback() {
    this.resize.observe(this);
    this.refresh(true);
  }
  disconnectedCallback() {
    this.resize.disconnect();
    this.release();
  }
  release() {
    this.feed?.detach(this);
    this.feed = null;
    this.map?.destroy();
    this.map = null;
    this.last = null;
    this.content.replaceChildren();
  }
  getCardSize() {
    return { prehled: 4, rychlost: 5, spotreba: 4, jizdy: 12, zive: 7 }[this.kind];
  }
  getGridOptions() {
    return { rows: "auto", columns: 12, min_columns: 6 };
  }
  refresh(force = false) {
    if (!this.isConnected || !this.hass || !this.config) return;
    const tracker = this.hass.states[this.entity];
    const dark = this.hass.themes?.darkMode ?? matchMedia("(prefers-color-scheme: dark)").matches;
    this.toggleAttribute("light", !dark);
    const tz = this.hass.locale?.time_zone + "/" + this.hass.config?.time_zone;
    if (this.zone !== tz) {
      this.zone = tz;
      this.fmt = formatter(this.hass);
      force = true;
    }
    if (
      !tracker ||
      tracker.state === "unavailable" ||
      (this.hass.entities?.[this.entity] && this.hass.entities[this.entity].platform !== "chytre_auto")
    ) {
      if (this.feed) this.release();
      this.hidden = this.kind === "zive";
      this.content.textContent = this.entity
        ? "Poloha vozu není dostupná."
        : "V nastavení vyberte vozidlo.";
      return;
    }
    if (this.kind === "zive") {
      const drive = related(this.hass, this.entity).driving;
      this.hidden = drive?.state !== "on";
      if (this.hidden) {
        if (this.feed) this.release();
        return;
      }
      if (!this.feed) {
        this.feed = new LiveTrack(this, drive);
        this.feed.open();
      }
      this.feed.update(force);
      return;
    }
    if (this.kind === "prehled") {
      const data = related(this.hass, this.entity);
      const observed = [
        tracker,
        data.driving,
        data.parked,
        data.ignition,
        data.odometer,
        data.battery,
        this.hass.devices?.[this.hass.entities?.[this.entity]?.device_id],
      ];
      if (force || observed.some((v, i) => v !== this.last?.[i])) this.render();
      this.last = observed;
      return;
    }
    if (!this.feed) {
      this.feed = subscribe(this, this.entity);
      force = true;
    }
    this.feed.hass = this.hass;
    const end = related(this.hass, this.entity).trip_end?.state;
    if (end && this.feed.lastEnd && this.feed.lastEnd !== end) this.feed.load();
    if (end) this.feed.lastEnd = end;
    if (force) this.render();
  }
  render() {
    if (!this.hass || !this.config || this.hidden || !this.isConnected) return;
    if (!this.hass.states[this.entity] || (this.kind !== "prehled" && !this.feed)) return;
    this.width = this.clientWidth || 380;
    this.pad = Math.max(14, Math.min(26, this.width * 0.0355));
    const feed = this.feed,
      html = kinds[this.kind][2];
    let body;
    if (this.kind === "prehled" || this.kind === "zive") body = html(this);
    else if (feed.pending) body = '<div class="empty">Načítání jízd…</div>';
    else {
      body = feed.current
        ? html(this)
        : feed.error
          ? ""
          : '<div class="empty">Zatím není k dispozici dokončená jízda.</div>';
      if (feed.error || (feed.historyError && this.kind !== "spotreba")) {
        body += `<div class="note">${feed.error ? "Knihu jízd se nepodařilo aktualizovat." : "Nelze načíst historii polohy z HA."}
          <button class="retry" data-action="retry">Zkusit znovu</button></div>`;
      }
    }
    const scroll = this.content.querySelector(".entries")?.scrollTop ?? 0;
    const bars = this.content.querySelector(".bars")?.scrollLeft;
    this.content.innerHTML = body;
    const slot = this.content.querySelector(".map-slot");
    if (slot) {
      if (!this.map) {
        const node = document.createElement("div");
        node.className = "map";
        node.setAttribute("aria-label", "Mapa trasy vozidla");
        this.map = new TripMap(node, this);
      }
      slot.replaceWith(this.map.node);
      this.map.update(feed);
    } else if (this.map) {
      this.map.destroy();
      this.map = null;
    }
    const entries = this.content.querySelector(".entries");
    if (entries) {
      entries.scrollTop = scroll;
      const row = entries.querySelector('[aria-pressed="true"]');
      if (row) {
        const top = row.getBoundingClientRect().top - entries.getBoundingClientRect().top;
        if (top < 0 || top + row.offsetHeight > entries.clientHeight + 1) entries.scrollTop += top;
      }
    }
    const columns = this.content.querySelector(".bars");
    if (columns) columns.scrollLeft = bars ?? columns.scrollWidth;
    const graph = this.content.querySelector(".chart");
    if (graph) this.bindChart(graph);
    if (feed?.hover) this.highlight(feed.hover);
  }
  bindChart(svg) {
    const { feed, chart } = this;
    const pick = (e) => {
      const rect = svg.getBoundingClientRect();
      const f = (((e.clientX - rect.left) * chart.w) / rect.width - chart.l) / (chart.r - chart.l);
      const t = feed.current.start + f * (feed.current.end - feed.current.start);
      const nearest = feed.samples.reduce((a, b) =>
        Math.abs(b.time - t) < Math.abs(a.time - t) ? b : a,
      );
      feed.highlight(nearest);
    };
    svg.onpointermove = pick;
    svg.onpointerdown = (e) => {
      this.pinned = true;
      pick(e);
    };
    this.pinned = false;
    svg.onpointerleave = (e) => {
      if (!this.pinned && e.pointerType === "mouse") feed.highlight(null);
    };
    svg.onkeydown = (e) => {
      if (e.key === "Escape") {
        this.pinned = false;
        feed.highlight(null);
        return;
      }
      const d = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity }[e.key];
      if (!d) return;
      e.preventDefault();
      const i = feed.samples.indexOf(feed.hover);
      feed.highlight(feed.samples[Math.max(0, Math.min(feed.samples.length - 1, i + d))]);
    };
  }
  highlight(s) {
    if (this.map) this.map.highlight(s);
    const g = this.content.querySelector(".cursor");
    if (!g) return;
    g.setAttribute("visibility", s ? "visible" : "hidden");
    if (!s) return;
    const { x, y, w, half } = this.chart,
      a = x(s.time),
      b = y(s.v);
    const line = g.querySelector("line"),
      dot = g.querySelector("circle");
    line.setAttribute("x1", a);
    line.setAttribute("x2", a);
    line.setAttribute("y1", b);
    dot.setAttribute("cx", a);
    dot.setAttribute("cy", b);
    g.querySelector(".bubble").setAttribute(
      "transform",
      "translate(" + Math.max(half + 1, Math.min(w - half - 1, a)) + " " + (b - 7) + ")",
    );
    const text = this.fmt.seconds(s.time) + " · " + speed(s.v);
    g.querySelector("text").textContent = text;
    g.ownerSVGElement.setAttribute("aria-valuetext", text);
    g.ownerSVGElement.setAttribute("aria-valuenow", this.feed.samples.indexOf(s));
  }
  clickControl(e) {
    const button = e.target.closest("button");
    if (!button || button.disabled) return;
    const { action, index } = button.dataset;
    if (action === "where") {
      this.dispatchEvent(
        new CustomEvent("hass-more-info", {
          detail: { entityId: this.entity },
          bubbles: true,
          composed: true,
        }),
      );
    } else if (action === "retry") this.feed.load();
    else if (index !== undefined || ["back", "next"].includes(action)) {
      const feed = this.feed;
      const n =
        index !== undefined
          ? Number(index)
          : feed.trips.indexOf(feed.current) + (action === "back" ? 1 : -1);
      const t = feed.trips[n];
      if (!t) return;
      feed.select(t);
      const note = this.content.querySelector(".chosen");
      if (note)
        note.textContent =
          this.fmt.period(t) +
          " · " +
          t.trip_distance.toLocaleString("cs-CZ", { maximumFractionDigits: 1 }) +
          " km";
    }
  }
}

if (!customElements.get("chytre-auto-editor")) customElements.define("chytre-auto-editor", Editor);
window.customCards ??= [];
for (const [kind, [name, description]] of Object.entries(kinds)) {
  const type = "chytre-auto-" + kind;
  if (customElements.get(type)) continue;
  customElements.define(
    type,
    class extends AutoCard {
      static kind = kind;
    },
  );
  window.customCards.push({
    type,
    name: "Chytré auto – " + name,
    description,
    preview: kind !== "zive",
  });
}
