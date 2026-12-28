import { subscribe, related, vehicles, available, checkTripEnd } from "./feed.js";
import {
  overview,
  graph,
  consumption,
  distance,
  book,
  chapters,
  formatter,
  sampleSpeed,
  driveClock,
} from "./views.js";
import {
  DEFAULT_SPEED_MAX,
  estimateAt,
  playbackSampleAt,
  sampleAt,
  sampleColor,
  speedGapAt,
} from "./measurements.js";
import { styles } from "./styles.js";
import { VisibleCard } from "./activity.js";
import { HeatmapCard } from "./heatmap.js";
import { liveView, syncDrive, updateLive } from "./live.js";
import { openTripEditor } from "./trip-editor.js";

const kinds = {
  prehled: [
    "Přehled auta",
    "Rychlost, průběh jízdy, doba parkování, zapalování a baterie.",
    overview,
  ],
  rychlost: ["Rychlost", "Průběh rychlosti vybrané jízdy podle místního archivu.", graph],
  spotreba: ["Spotřeba", "Denní a měsíční průměry a spotřeba jednotlivých jízd.", consumption],
  kilometry: ["Ujeté kilometry", "Denní a měsíční součty vzdáleností z knihy jízd.", distance],
  jizdy: ["Kniha jízd", "Mapa trasy a výběr dokončené jízdy.", book],
  kapitoly: ["Kapitoly jízdy", "Volnoběh a zastávky ve vybrané jízdě.", chapters],
  heatmap: ["Heatmapa jízd", "Nejčastější trasy, starty a cíle podle místního archivu."],
  zive: ["Živá jízda", "Poloha zaparkovaného vozu a živá trasa během jízdy.", liveView],
};

const isSummaryCard = (kind) => kind === "spotreba" || kind === "kilometry";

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
          limit: isSummaryCard(this.kind) ? "Počet sloupců" : "Počet jízd",
          limit_days: "Omezit na poslední dny",
          days: "Počet dní včetně dneška",
          period: "Výchozí zobrazení",
          min_km: "Jízdy delší než (km)",
          speed_scale: "Stupnice rychlosti",
          speed_scale_max: "Maximum barevné stupnice (km/h)",
          speed_limit:
            this.kind === "rychlost"
              ? "Limit bez Knihy jízd (km/h)"
              : "Výchozí rychlostní limit (km/h)",
        })[field.name];
      this.form.addEventListener("value-changed", (e) => {
        const config = { ...this.config, ...e.detail.value };
        if (e.detail.value.speed_limit == null) delete config.speed_limit;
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
    this.form.hass = this._hass;
    if (this.formConfig === this.config) return;
    this.formConfig = this.config;
    const kind = this.config.type.split("-").at(-1);
    const scaleMode = this.config.speed_scale ?? "fixed";
    const limitDays = kind === "heatmap" && this.config.limit_days !== false;
    const schema = [
      {
        name: "entity",
        required: true,
        selector: {
          entity: { filter: [{ domain: "device_tracker", integration: "chytre_auto" }] },
        },
      },
    ];
    if (["prehled", "zive"].includes(kind)) schema.push({ name: "name", selector: { text: {} } });
    if (kind === "heatmap") {
      schema.push({ name: "limit_days", selector: { boolean: {} } });
      if (limitDays)
        schema.push({
          name: "days",
          selector: { number: { min: 1, step: 1, mode: "box" } },
        });
    }
    if (kind === "jizdy" || isSummaryCard(kind))
      schema.push({
        name: "limit",
        selector: { number: { min: 1, max: 50, step: 1, mode: "box" } },
      });
    if (["jizdy", "zive", "rychlost"].includes(kind))
      schema.push({
        name: "speed_limit",
        selector: { number: { min: 0, max: 999, step: 1, mode: "box" } },
      });
    if (kind === "jizdy" || kind === "zive") {
      schema.push({
        name: "speed_scale",
        selector: {
          select: {
            options: [
              { value: "fixed", label: "Pevné maximum" },
              { value: "dynamic", label: "Dynamická stupnice podle jízdy" },
            ],
          },
        },
      });
      if (scaleMode === "fixed")
        schema.push({
          name: "speed_scale_max",
          selector: { number: { min: 1, max: 999, step: 1, mode: "box" } },
        });
    }
    if (isSummaryCard(kind)) {
      const options = [
        { label: "Dny", value: "day" },
        { label: "Měsíce", value: "month" },
      ];
      if (kind === "spotreba") options.push({ label: "Jízdy", value: "trip" });
      schema.push({ name: "period", selector: { select: { options } } });
    }
    if (kind === "jizdy" || kind === "spotreba")
      schema.push({
        name: "min_km",
        selector: { number: { min: 0, max: 10000, step: 0.1, mode: "box" } },
      });
    if (this.kind !== kind || this.scaleMode !== scaleMode || this.limitDays !== limitDays) {
      this.kind = kind;
      this.scaleMode = scaleMode;
      this.limitDays = limitDays;
      this.form.schema = schema;
    }
    this.form.data =
      kind === "jizdy" || kind === "zive"
        ? {
            ...(kind === "jizdy" ? { min_km: 0 } : {}),
            speed_scale: "fixed",
            speed_scale_max: DEFAULT_SPEED_MAX,
            ...this.config,
          }
        : kind === "heatmap"
          ? { limit_days: true, days: 30, ...this.config }
          : this.config;
  }
}

const overviewKeys = [
  "driving",
  "parked",
  "parked_since",
  "trip_end",
  "ignition",
  "battery",
  "virtual_consumption",
];

class AutoCard extends VisibleCard {
  static getConfigElement() {
    return document.createElement("chytre-auto-editor");
  }
  static getStubConfig(hass) {
    const entity = vehicles(hass)[0]?.entity_id ?? "";
    const config = { entity };
    if (this.kind === "jizdy") config.limit = 10;
    if (isSummaryCard(this.kind)) Object.assign(config, { limit: 7, period: "day" });
    if (this.kind === "spotreba") config.min_km = 1;
    return config;
  }
  constructor() {
    super();
    this.kind = this.constructor.kind;
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${styles}</style><ha-card><div class="content ${this.kind}"></div></ha-card>`;
    this.content = root.querySelector(".content");
    this.resize = new ResizeObserver(() => {
      if (!this.active || !this.clientWidth || this.map?.large) return;
      const graph = this.content.querySelector(".chart");
      if (
        this.width !== this.clientWidth ||
        (graph && (this.chart.w !== graph.clientWidth || this.chart.h !== graph.clientHeight))
      )
        this.render();
    });
    this.content.addEventListener("click", (e) => this.clickControl(e));
    this.content.addEventListener("change", (e) => {
      const key = e.target.dataset.action;
      if (key === "tag") {
        (this.feed?.book ?? this.feed)?.setTag(e.target.value || undefined);
        return;
      }
      if (key === "minimum" || key === "count") {
        this[key] = Number(e.target.value);
        if (key === "minimum" && this.period !== "trip") this.feed?.load();
        else if (key === "count" && this.feed?.pageSize > this.feed?.requestedSize)
          this.feed.load();
        else this.render();
      }
    });
  }
  changePeriod(period) {
    const previous = this.feed;
    this.period = period;
    // Zachová sdílený filtr i bez další otevřené karty pro toto vozidlo.
    this.feed = subscribe(this, this.entity);
    previous?.detach(this);
    this.refresh(true);
    this.content.querySelector(`[data-period="${period}"]`)?.focus({ preventScroll: true });
  }
  setConfig(config) {
    if (config.entity && !/^device_tracker\.[a-z0-9_]+$/.test(config.entity))
      throw new Error("Zvolte entitu polohy vozidla.");
    if (
      config.limit != null &&
      (!Number.isInteger(config.limit) || config.limit < 1 || config.limit > 50)
    )
      throw new Error("Zvolte počet od 1 do 50.");
    if (
      config.min_km != null &&
      (!Number.isFinite(config.min_km) || config.min_km < 0 || config.min_km > 10000)
    )
      throw new Error("Zadejte délku jízdy od 0 do 10 000 km.");
    if (
      this.kind === "spotreba" &&
      config.period != null &&
      !["day", "month", "trip"].includes(config.period)
    )
      throw new Error("Zvolte denní či měsíční přehled nebo jednotlivé jízdy.");
    if (
      this.kind === "kilometry" &&
      config.period != null &&
      !["day", "month"].includes(config.period)
    )
      throw new Error("Zvolte denní nebo měsíční přehled.");
    if (
      config.speed_limit != null &&
      (!Number.isInteger(config.speed_limit) || config.speed_limit < 0 || config.speed_limit > 999)
    )
      throw new Error("Zadejte celé číslo od 0 do 999 km/h.");
    if (this.kind === "jizdy" || this.kind === "zive") {
      if (config.speed_scale != null && !["fixed", "dynamic"].includes(config.speed_scale))
        throw new Error("Zvolte pevnou nebo dynamickou stupnici rychlosti.");
      const maximum = config.speed_scale_max;
      if (maximum != null && (!Number.isInteger(maximum) || maximum < 1 || maximum > 999))
        throw new Error("Zadejte maximum stupnice od 1 do 999 km/h.");
    }
    const summary = isSummaryCard(this.kind);
    const period =
      summary &&
      this.config &&
      this.config.entity === config.entity &&
      this.config?.period === config.period
        ? this.period
        : (config.period ?? "day");
    if (this.entity !== config.entity || (summary && this.period !== period)) this.release();
    if (
      !this.config ||
      this.entity !== config.entity ||
      this.config.speed_limit !== config.speed_limit
    ) {
      this.speedLimit = config.speed_limit ?? null;
      if (this.kind === "jizdy") this.feed?.useBookLimit(this);
    }
    this.period = period;
    this.entity = config.entity;
    this.config = config;
    const minimum = config.min_km ?? (this.kind === "jizdy" ? 0 : 1);
    const changedMinimum = this.minimum !== minimum;
    this.minimum = minimum;
    if (this.kind === "jizdy" && changedMinimum) this.feed?.useBookMinimum(this);
    const count = config.limit ?? (summary ? 7 : 10);
    const changedCount = this.count !== count;
    this.count = count;
    if (summary && period !== "trip" && (changedCount || changedMinimum)) this.feed?.load();
    if (changedCount && this.feed?.pageSize > this.feed?.requestedSize) this.feed.load();
    if (this.kind === "jizdy" || this.kind === "zive") {
      const mode = config.speed_scale ?? "fixed";
      const maximum = config.speed_scale_max ?? DEFAULT_SPEED_MAX;
      const changed = this.speedScale?.mode !== mode || this.speedScale?.maximum !== maximum;
      this.speedScale = { mode, maximum };
      if (changed && this.kind === "jizdy") this.feed?.useBookScale(this);
    }
    this.prepareBook();
    this.refresh(true);
  }
  set hass(value) {
    if (this._hass?.connection !== value.connection || this._hass?.user?.id !== value.user?.id)
      this.release();
    this._hass = value;
    if (!this.active) {
      this.prepareBook();
      return;
    }
    this.refresh();
  }
  get hass() {
    return this._hass;
  }
  connectedCallback() {
    super.connectedCallback();
    this.prepareBook();
  }
  prepareBook() {
    // I pod spodním okrajem obrazovky určuje kniha filtr a stupnici
    // viditelného grafu. Připojení samotné skryté knihy nic nenačte.
    if (
      !this.active &&
      this.kind === "jizdy" &&
      this.isConnected &&
      !this.feed &&
      this.hass &&
      this.entity &&
      available(this.hass, this.entity)
    ) {
      this.feed = subscribe(this, this.entity);
    }
  }
  resume() {
    this.resize.observe(this);
    const chart = this.content.querySelector(".chart");
    if (chart) this.resize.observe(chart);
    if (this.feed?.resume && this.hass && available(this.hass, this.entity)) {
      this.feed.hass = this.hass;
      this.feed.resume();
    }
    this.refresh(true);
  }
  suspend() {
    this.cancelRender();
    this.resize.disconnect();
    clearInterval(this.driveTimer);
    this.driveTimer = null;
    this.feed?.suspend?.();
    this.feed?.suspendIfIdle?.();
  }
  release() {
    this.cancelRender();
    this.resize.disconnect();
    if (this.active) this.resize.observe(this);
    clearInterval(this.driveTimer);
    this.driveTimer = null;
    this.feed?.detach?.(this);
    this.feed = null;
    this.map?.destroy();
    this.map = null;
    this.last = null;
    this.lastBody = null;
    this.overviewData = this.previousTracker = null;
    this.message = null;
    const graph = this.content.querySelector(".chart");
    if (graph) this.resize.unobserve(graph);
    this.content.replaceChildren();
  }
  getCardSize() {
    return { prehled: 4, rychlost: 5, spotreba: 6, kilometry: 6, jizdy: 12, kapitoly: 4, zive: 7 }[this.kind];
  }
  getGridOptions() {
    const minRows = { prehled: 3, rychlost: 3, spotreba: 6, kilometry: 6, jizdy: 7, kapitoly: 3, zive: 5 };
    return {
      rows: this.kind === "rychlost" ? 4 : "auto",
      min_rows: minRows[this.kind],
      columns: 12,
      min_columns: 6,
    };
  }
  refresh(force = false) {
    if (!this.active || !this.hass || !this.config) return;
    const dark = this.hass.themes?.darkMode ?? matchMedia("(prefers-color-scheme: dark)").matches;
    this.toggleAttribute("light", !dark);
    const tz = this.hass.locale?.time_zone + "/" + this.hass.config?.time_zone;
    if (this.zone !== tz) {
      this.zone = tz;
      this.fmt = formatter(this.hass);
      force = true;
    }
    if (!available(this.hass, this.entity)) {
      const message = this.entity ? "Poloha vozu není dostupná." : "V nastavení vyberte vozidlo.";
      if (this.feed || this.message !== message) {
        this.release();
        this.content.textContent = this.message = message;
      }
      return;
    }
    this.message = null;
    if (this.kind === "zive") {
      updateLive(this, force);
      return;
    }
    if (this.kind === "prehled") {
      const tracker = this.hass.states[this.entity];
      const data = (this.overviewData = related(this.hass, this.entity, overviewKeys));
      const observed = [
        tracker.state,
        tracker.attributes?.speed_kmh,
        tracker.attributes?.friendly_name,
        data.driving?.state,
        data.parked?.state,
        data.parked_since?.state,
        data.trip_end?.state,
        data.ignition?.state,
        data.battery?.state,
        this.hass.devices?.[this.hass.entities?.[this.entity]?.device_id],
      ];
      const changed = force || observed.some((v, i) => v !== this.last?.[i]);
      if (data.driving?.state === "on") {
        syncDrive(
          this,
          data.driving,
          Number(data.virtual_consumption?.state),
          changed,
          this.previousTracker,
        );
        this.driveTimer ??= setInterval(() => {
          const clock = this.content.querySelector(".drive-clock");
          if (clock) clock.textContent = driveClock(this.feed?.start);
        }, 1000);
      } else {
        this.previousTracker = tracker;
        this.feed?.detach(this);
        this.feed = null;
        clearInterval(this.driveTimer);
        this.driveTimer = null;
        if (changed) this.render();
      }
      this.last = observed;
      return;
    }
    if (!this.feed) {
      this.feed = subscribe(this, this.entity);
      force = true;
    }
    this.feed.hass = this.hass;
    const { driving, virtual_consumption, trip_end } = related(
      this.hass,
      this.entity,
      this.feed.detailActive ? ["driving", "virtual_consumption", "trip_end"] : ["trip_end"],
    );
    this.feed.syncLive?.(driving, Number(virtual_consumption?.state));
    checkTripEnd(this.feed, trip_end?.state);
    if (force) this.render();
  }
  // V jedné aktualizaci HA se může ozvat sdílená trasa i vlastní
  // senzor karty. Před vykreslením necháme doběhnout oba zdroje.
  requestRender() {
    if (!this.active || this.renderFrame != null) return;
    this.renderFrame = requestAnimationFrame(() => {
      this.renderFrame = null;
      this.render();
    });
  }
  cancelRender() {
    if (this.renderFrame != null) cancelAnimationFrame(this.renderFrame);
    this.renderFrame = null;
  }
  render() {
    this.cancelRender();
    if (!this.active || !this.hass || !this.config || this.message) return;
    if (!available(this.hass, this.entity) || (this.kind !== "prehled" && !this.feed)) return;
    if (this.map?.large && this.feed?.route?.length) {
      this.map.update(this.feed);
      return;
    }
    this.width = this.clientWidth || 380;
    const previousChart = this.content.querySelector(".chart");
    if (this.kind === "rychlost") {
      const { paddingLeft, paddingRight } = getComputedStyle(this.content);
      this.plotWidth =
        this.content.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
      this.plotHeight = previousChart?.clientHeight;
    }
    const feed = this.feed,
      html = kinds[this.kind][2];
    let body;
    if (this.kind === "prehled" || this.kind === "zive") body = html(this);
    else if (
      (feed.pending || feed.loading) &&
      !feed.current &&
      !(this.kind === "jizdy" && (feed.filter || feed.liveEntry))
    )
      body = (isSummaryCard(this.kind) ? html(this) : "") +
        '<div class="empty loading">Načítání jízd…</div>';
    else {
      body =
        feed.current || isSummaryCard(this.kind) || this.kind === "jizdy"
          ? html(this)
          : feed.error
            ? ""
            : feed.filter
              ? '<div class="empty">Pro vybrané období nejsou k dispozici jízdy.</div>'
              : '<div class="empty">Zatím není k dispozici dokončená jízda.</div>';
      if (feed.error || (feed.historyError && !isSummaryCard(this.kind))) {
        const message = feed.error
          ? isSummaryCard(this.kind)
            ? "Souhrn se nepodařilo aktualizovat."
            : "Knihu jízd se nepodařilo aktualizovat."
          : "Nelze načíst historii polohy z archivu.";
        body += `<div class="note">${message}
          <button class="retry" data-action="retry">Zkusit znovu</button></div>`;
      }
    }
    if (this.lastBody === body) {
      const slot = !this.map && this.content.querySelector(".map-slot");
      if (slot) this.mountMap(slot);
      else this.map?.update(feed);
      if (this.kind === "rychlost") this.highlight(feed.hover);
      return;
    }
    this.lastBody = body;
    const scroll = this.content.querySelector(".entries")?.scrollTop ?? 0;
    const bars = this.content.querySelector(".bars")?.scrollLeft;
    const active = this.shadowRoot.activeElement;
    const focused = active?.dataset;
    if (previousChart) this.resize.unobserve(previousChart);
    this.updateContent(body);
    if (["clear-period", "live-trip", "back", "next", "tag", "trip-date"].includes(focused?.action))
      this.content
        .querySelector(`[data-action="${focused.action}"]`)
        ?.focus({ preventScroll: true });
    if (focused?.period)
      this.content.querySelector(`[data-period="${focused.period}"]`)?.focus({ preventScroll: true });
    if (focused?.index !== undefined)
      this.content.querySelector(`[data-index="${focused.index}"]`)?.focus({ preventScroll: true });
    const slot = this.content.querySelector(".map-slot");
    if (slot) {
      this.mountMap(slot);
    } else if (this.map && !this.content.contains(this.map.node)) {
      this.map.destroy();
      this.map = null;
    }
    if (this.map && !slot) this.map.update(feed);
    const entries = this.content.querySelector(".entries");
    if (entries) {
      entries.scrollTop = scroll;
      const selected = entries.querySelector('.row[aria-pressed="true"]');
      const row = selected?.closest(".trip-record") ?? selected;
      if (row) {
        const top = row.getBoundingClientRect().top - entries.getBoundingClientRect().top;
        if (top < 0 || top + row.offsetHeight > entries.clientHeight + 1) entries.scrollTop += top;
      }
    }
    const columns = this.content.querySelector(".bars");
    if (columns) {
      columns.scrollLeft = bars ?? columns.scrollWidth;
      if (focused?.periodKey)
        [...columns.querySelectorAll("button")]
          .find((b) => b.dataset.periodKey === focused.periodKey)
          ?.focus({ preventScroll: true });
    }
    const graph = this.content.querySelector(".chart");
    if (graph) {
      this.resize.observe(graph);
      this.bindChart(graph);
      if (active?.classList.contains("chart")) graph.focus({ preventScroll: true });
    }
    if (feed?.hover) this.highlight(feed.hover);
  }
  mountMap(slot) {
    if (!this.mapClass) {
      this.loadMap(slot);
      return;
    }
    if (!this.map) {
      const node = document.createElement("div");
      node.className = "map";
      node.setAttribute("aria-label", "Mapa trasy vozidla");
      this.map = new this.mapClass(node, this);
    }
    slot.replaceWith(this.map.node, this.map.key);
    this.map.update(this.feed);
  }
  updateContent(body) {
    if (!this.map) {
      this.content.innerHTML = body;
      return;
    }
    const next = document.createElement("template");
    next.innerHTML = body;
    const slot = next.content.querySelector(".map-slot");
    const { node, key } = this.map;
    if (slot?.parentNode !== next.content || node.parentNode !== this.content) {
      this.content.replaceChildren(next.content);
      return;
    }

    // Mapa i její ovládání zůstanou připojené. Obnovíme jen obsah kolem nich.
    for (const child of [...this.content.childNodes]) {
      if (child !== node && child !== key) child.remove();
    }
    const before = document.createDocumentFragment();
    while (next.content.firstChild !== slot) before.append(next.content.firstChild);
    slot.remove();
    node.before(before);
    key.after(next.content);
  }
  bindChart(svg) {
    const { feed, chart } = this;
    const atTime = (time) => {
      const estimates = feed.estimates ?? [];
      return speedGapAt(feed.samples, time) || estimateAt(estimates, time)
        ? playbackSampleAt(feed.positions, feed.samples, time, estimates, true)
        : sampleAt(feed.samples, time);
    };
    const pick = (e) => {
      const rect = svg.getBoundingClientRect();
      const f = (((e.clientX - rect.left) * chart.w) / rect.width - chart.l) / (chart.r - chart.l);
      const t =
        feed.current.start + Math.max(0, Math.min(1, f)) * (feed.current.end - feed.current.start);
      return atTime(t);
    };
    const select = (sample) => {
      if (!sample) return;
      this.pinned = true;
      const { positions, current } = feed;
      if (
        !current.active &&
        positions.length >= 2 &&
        sample.time >= positions[0].time &&
        sample.time <= positions.at(-1).time
      ) {
        feed.pause();
        feed.seek(sample.time, true);
      } else {
        feed.highlight(sample, true);
      }
    };
    let press = null;
    this.pinned = false;
    svg.onpointermove = (e) => {
      if (press?.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5)
        press = null;
      if (feed.playing) return;
      const sample = pick(e) ?? feed.playbackSample;
      if (sample !== feed.hover) feed.highlight(sample, true);
    };
    svg.onpointerdown = (e) => {
      if (e.isPrimary && e.button === 0) press = { id: e.pointerId, x: e.clientX, y: e.clientY };
    };
    svg.onpointerup = (e) => {
      if (press?.id !== e.pointerId) return;
      const click = Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 5;
      press = null;
      if (click) select(pick(e));
    };
    svg.onpointercancel = () => {
      press = null;
    };
    svg.onpointerleave = (e) => {
      press = null;
      if (e.pointerType === "mouse" && !feed.playing && (!this.pinned || feed.playbackSample))
        feed.highlight(feed.playbackSample);
    };
    svg.onkeydown = (e) => {
      if (e.key === "Escape") {
        this.pinned = false;
        feed.highlight(feed.playbackSample);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (feed.hover) select(atTime(feed.hover.time));
        return;
      }
      const d = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity }[e.key];
      if (!d) return;
      e.preventDefault();
      const first = feed.samples[0].time,
        last = feed.samples.at(-1).time;
      const time = Math.max(first, Math.min(last, (feed.hover?.time ?? first - 1000) + d * 1000));
      feed.highlight(atTime(time), true);
    };
  }
  highlight(s, follow = false) {
    if (!this.active) return;
    if (this.map) return this.map.highlight(s, follow);
    const g = this.content.querySelector(".cursor");
    if (!g) return;
    const visible = Number.isFinite(s?.time);
    g.setAttribute("visibility", visible ? "visible" : "hidden");
    if (!visible) return;
    const { x, y, l, r, w, half, limit, colorMaximum } = this.chart;
    const a = Math.max(l, Math.min(r, x(s.time)));
    const hasSpeed = Number.isFinite(s.v);
    const gap = hasSpeed ? null : speedGapAt(this.feed.samples, s.time);
    const line = g.querySelector("line"),
      dot = g.querySelector("circle");
    line.setAttribute("x1", a);
    line.setAttribute("x2", a);
    line.setAttribute("y1", 30);
    const color = hasSpeed && !s.speedEstimate ? sampleColor(s.v, limit, colorMaximum) : "var(--muted)";
    if (hasSpeed || (gap && !gap.after.breakBefore)) {
      let b = y(s.v);
      if (gap) {
        const { before, after } = gap;
        const ratio = (s.time - before.time) / (after.time - before.time);
        b = y(before.v + (after.v - before.v) * ratio);
      }
      dot.setAttribute("cx", a);
      dot.setAttribute("cy", b);
      dot.setAttribute("fill", color);
      dot.style.display = "";
    } else {
      dot.style.display = "none";
    }
    g.querySelector("rect").setAttribute("stroke", color);
    g.querySelector(".bubble").setAttribute(
      "transform",
      "translate(" + Math.max(half + 44, Math.min(w - half - 1, a)) + " 29)",
    );
    const text =
      this.fmt.seconds(s.time) + " · " + (hasSpeed ? sampleSpeed(s, limit) : "Bez rychlosti");
    g.querySelector("text").textContent = text;
    g.ownerSVGElement.setAttribute("aria-valuetext", text);
    const first = this.feed.samples[0].time,
      last = this.feed.samples.at(-1).time;
    const t = Math.max(first, Math.min(last, s.time));
    g.ownerSVGElement.setAttribute("aria-valuenow", Math.round((t - first) / 1000));
  }
  openTripDate(trigger) {
    const dialog = document.createElement("dialog");
    dialog.className = "trip-editor trip-date-dialog";
    dialog.setAttribute("aria-label", "Přejít na datum");
    dialog.innerHTML = `<form>
      <header><h2>Přejít na datum</h2></header>
      <label>Datum jízdy <input type="date" required autofocus></label>
      <div class="edit-actions">
        <button type="button" data-cancel>Zrušit</button><button type="submit">Přejít</button>
      </div>
    </form>`;
    const form = dialog.querySelector("form");
    const input = form.querySelector("input");
    input.value = this.fmt.calendarDate(this.feed.current?.start ?? Date.now());
    form.onsubmit = (event) => {
      event.preventDefault();
      this.feed?.setFilter(null, input.value);
      dialog.close();
    };
    form.querySelector("[data-cancel]").onclick = () => dialog.close();
    dialog.addEventListener("close", () => {
      dialog.remove();
      trigger.focus({ preventScroll: true });
    }, { once: true });
    this.shadowRoot.append(dialog);
    dialog.showModal();
  }
  clickControl(e) {
    const button = e.target.closest("button");
    if (!button || button.disabled) return;
    const { action, index, tag, chapter, namePause } = button.dataset;
    if (action === "trip-date") {
      this.openTripDate(button);
      return;
    }
    if (action === "edit-book") {
      openTripEditor(this);
      return;
    }
    if (tag) {
      this.feed.setTag(this.feed.tag === tag ? undefined : tag);
      return;
    }
    if (chapter !== undefined) {
      this.feed.seekChapter(this.feed.chapters[Number(chapter)]);
      return;
    }
    if (namePause !== undefined) {
      openTripEditor(this, { chapter: this.feed.chapters[Number(namePause)] });
      return;
    }
    if (button.dataset.period) {
      if (this.period !== button.dataset.period) this.changePeriod(button.dataset.period);
      return;
    }
    if (button.dataset.periodKey) {
      this.feed.togglePeriod(button.dataset.periodKey);
      return;
    }
    if (action === "clear-period") {
      this.feed.setFilter(null);
      return;
    }
    if (action === "older" || action === "newer") {
      this.feed.load(
        Math.max(0, this.feed.offset + (action === "older" ? this.count : -this.count)),
      );
      return;
    }
    if (action === "where") {
      this.dispatchEvent(
        new CustomEvent("hass-more-info", {
          detail: { entityId: this.entity },
          bubbles: true,
          composed: true,
        }),
      );
    } else if (action === "live-trip") {
      if (!this.feed.pageChanging && this.feed.liveEntry) this.feed.select(this.feed.liveEntry);
    } else if (action === "retry") this.feed.load();
    else if (index !== undefined || ["back", "next"].includes(action)) {
      const feed = this.feed;
      if (feed.pageChanging) return;
      const t =
        index !== undefined
          ? feed.trips[Number(index)]
          : feed.graphTrips[
              feed.graphTrips.indexOf(feed.pendingTrip ?? feed.current) +
                (action === "back" ? 1 : -1)
            ];
      if (!t) {
        if (index !== undefined) return;
        const size = feed.pageSize;
        if (action === "back" && feed.more) feed.load(feed.offset + size);
        if (action === "next" && feed.offset) feed.load(Math.max(0, feed.offset - size), true);
        return;
      }
      feed.select(t);
      const note = this.content.querySelector(".chosen");
      if (note)
        note.textContent =
          this.fmt.period(t) +
          " · " +
          (t.trip_distance ?? 0).toLocaleString("cs-CZ", { maximumFractionDigits: 1 }) +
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
    kind === "heatmap"
      ? HeatmapCard
      : class extends AutoCard {
          static kind = kind;
        },
  );
  window.customCards.push({
    type,
    name: "Chytré auto – " + name,
    description,
    preview: true,
  });
}
