import { legend, speed } from "./views.js";

const distance = ([x, y], [a, b]) => Math.hypot(x - a, y - b);
const midpoint = ([x, y], [a, b]) => [(x + a) / 2, (y + b) / 2];

// Web Mercator nad rastrovým podkladem Home Assistantu. Souřadnice zůstávají v kartě.
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
function project([lat, lon]) {
  const phi = (lat * Math.PI) / 180;
  return [(lon + 180) / 360, (1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2];
}

export class TripMap {
  constructor(node, card, expanded = false) {
    this.node = node;
    this.card = card;
    this.images = new Map();
    node.innerHTML = `<div class="tiles"></div><svg class="route"></svg>
      <div class="zoom">
        <button data-zoom="1" aria-label="Přiblížit">+</button>
        <button data-zoom="-1" aria-label="Oddálit">−</button>
        <button data-zoom="0" aria-label="Zobrazit celou trasu">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6"/></svg>
        </button>
      </div>
      <span class="tile-error" hidden>Podklad mapy není dostupný</span>
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" class="credit">© OpenStreetMap</a>`;
    this.expanded = expanded;
    this.pointers = new Map();
    if (card.kind === "jizdy") {
      const button = document.createElement("button");
      button.className = "map-toggle";
      button.setAttribute("aria-label", expanded ? "Zavřít mapu" : "Otevřít mapu přes celé okno");
      const path = expanded
        ? "M6 6l12 12M6 18L18 6"
        : "M10 4h-6v6M4 4l6 6M14 20h6v-6m0 6-6-6M14 4h6v6M20 4l-6 6M4 14v6h6m-6 0 6-6";
      button.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
      button.onclick = expanded ? () => node.closest("dialog").close() : () => this.openDialog();
      node.prepend(button);
      if (expanded) {
        this.caption = document.createElement("div");
        this.caption.className = "trip-caption";
        this.key = document.createElement("div");
        this.key.className = "map-key";
        node.append(this.caption, this.key);
      }
    }
    this.tiles = node.querySelector(".tiles");
    this.svg = node.querySelector(".route");
    this.error = node.querySelector(".tile-error");
    this.observer = new ResizeObserver(() => this.fit());
    this.observer.observe(node);
    for (const button of node.querySelectorAll("[data-zoom]")) {
      button.onclick = () => {
        const d = Number(button.dataset.zoom);
        if (!d) return this.fit();
        this.z = clamp(this.z + d, 1, 19);
        this.draw();
      };
    }
    node.onpointerdown = (e) => {
      if (e.target.closest("button,a") || e.button !== 0 || !this.center || this.pointers.size >= 2)
        return;
      node.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
      this.tap = this.pointers.size === 1 ? [e.clientX, e.clientY] : null;
    };
    node.onpointermove = (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (!prev) {
        if (e.pointerType === "mouse" && !this.pointers.size) this.inspect(e);
        return;
      }
      const next = [e.clientX, e.clientY];
      if (this.tap && distance(next, this.tap) > 5) this.tap = null;
      const other = [...this.pointers.values()].find((point) => point !== prev);
      this.pointers.set(e.pointerId, next);
      if (other) {
        const ratio = Math.max(1, distance(next, other)) / Math.max(1, distance(prev, other));
        this.move(midpoint(prev, other), midpoint(next, other), Math.log2(ratio));
      } else {
        this.move(prev, next, 0);
      }
    };
    node.onpointerup = (e) => {
      if (this.pointers.delete(e.pointerId) && this.tap) this.inspect(e);
      this.tap = null;
    };
    node.onlostpointercapture = node.onpointercancel = (e) => {
      this.pointers.delete(e.pointerId);
      this.tap = null;
    };
    node.onpointerleave = (e) => {
      if (e.pointerType === "mouse") card.feed?.highlight?.(null);
    };
    // Vložená mapa ponechá kolečko nástěnce. V dialogu přibližujeme kolem kurzoru.
    if (expanded) {
      node.addEventListener(
        "wheel",
        (event) => {
          event.preventDefault();
          const point = [event.clientX, event.clientY];
          const dy = event.deltaY * (event.deltaMode ? 30 : 1);
          this.move(point, point, clamp(-dy / (event.ctrlKey ? 60 : 240), -1, 1));
        },
        { passive: false },
      );
    }
  }

  move(from, to, delta) {
    const rect = this.node.getBoundingClientRect();
    const origin = [rect.left + rect.width / 2, rect.top + rect.height / 2];
    const z = clamp(this.z + delta, 1, 19);
    this.center = this.center.map((value, i) =>
      clamp(
        value + (from[i] - origin[i]) / (256 * 2 ** this.z) - (to[i] - origin[i]) / (256 * 2 ** z),
        0,
        1,
      ),
    );
    this.z = z;
    if (!this.frame)
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        this.draw();
      });
  }

  openDialog() {
    if (this.dialog) return;
    const dialog = document.createElement("dialog");
    dialog.className = "map-dialog";
    dialog.setAttribute("aria-label", "Trasa vybrané jízdy");
    const map = document.createElement("div");
    map.className = "map";
    dialog.append(map);
    // Mimo přepisovaný obsah karty, aby aktualizace seznamu jízd nezavřela dialog.
    this.card.shadowRoot.append(dialog);
    this.dialog = dialog;
    this.large = new TripMap(map, this.card, true);
    dialog.onclose = () => this.closeDialog();
    dialog.onkeydown = (event) => {
      const shift = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[
        event.key
      ];
      if (shift) {
        event.preventDefault();
        this.large.move([0, 0], shift, 0);
      } else if (["+", "-", "0"].includes(event.key) && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        map.querySelector(`[data-zoom="${event.key === "+" ? 1 : event.key === "-" ? -1 : 0}"]`).click();
      }
    };
    dialog.showModal();
    this.large.update(this.card.feed);
  }

  closeDialog() {
    if (!this.dialog) return;
    this.dialog.onclose = null;
    this.dialog.close();
    this.large.destroy();
    this.dialog.remove();
    this.large = this.dialog = null;
  }

  update(feed) {
    const changed = this.trip !== feed.current || this.route !== feed.route;
    const stationary = feed.positionOnly;
    this.node.setAttribute("aria-label", stationary ? "Poloha vozidla" : "Mapa trasy vozidla");
    this.node
      .querySelector('[data-zoom="0"]')
      .setAttribute("aria-label", stationary ? "Vycentrovat na vozidlo" : "Zobrazit celou trasu");
    this.trip = feed.current;
    this.route = feed.route;
    if (this.expanded) this.key.innerHTML = legend(feed.lines.length);
    this.large?.update(feed);
    if (changed) this.fit();
    else this.draw();
  }
  fit() {
    if (!this.route?.length || !this.node.clientWidth) return;
    let left = 1,
      top = 1,
      right = 0,
      bottom = 0;
    for (const p of this.route) {
      const [x, y] = project(p);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    const portrait = this.node.clientHeight > this.node.clientWidth;
    // Na telefonu ponecháme vpravo místo pro tlačítka, vlevo stačí prostor pro značku.
    const inset = this.expanded ? (portrait ? 96 : 144) : 90;
    const scale = Math.min(
      (this.node.clientWidth - inset) / (right - left),
      (this.node.clientHeight - (this.expanded ? 164 : 58)) / (bottom - top),
    );
    this.z = clamp(Math.log2(Math.max(1, scale) / 256), 1, 17);
    const shift = this.expanded ? (portrait ? 22 : 0) : 18;
    const offset = this.card.feed.positionOnly ? 0 : shift / (256 * 2 ** this.z);
    this.center = [(left + right) / 2 + offset, (top + bottom) / 2];
    this.draw();
  }
  screen(point) {
    const [x, y] = project(point);
    return [x * this.scale - this.left, y * this.scale - this.top];
  }
  draw() {
    if (!this.center || !this.node.clientWidth) return;
    this.scale = 256 * 2 ** this.z;
    this.left = this.center[0] * this.scale - this.node.clientWidth / 2;
    this.top = this.center[1] * this.scale - this.node.clientHeight / 2;
    this.updateTiles();
    if (this.card.feed.positionOnly) {
      const [x, y] = this.screen(this.route[0]);
      this.svg.innerHTML = `<g class="vehicle" transform="translate(${x} ${y})">
        <circle r="24" fill="#0878d4" opacity=".22"/>
        <circle r="17" fill="#0878d4" stroke="white" stroke-width="2.5"/>
        <path fill="white" d="M-10 5V-1L-7-8H7L10-1V5H8V8H5V5H-5V8Z"/>
        <path fill="#0878d4" d="M-7-2L-5.5-6H5.5L7-2Z"/>
        <circle cx="-6" cy="1.5" r="1.5" fill="#0878d4"/>
        <circle cx="6" cy="1.5" r="1.5" fill="#0878d4"/>
      </g>`;
      return;
    }
    const poly = (pts, c, w) => `<polyline fill="none" stroke="${c}" stroke-width="${w}"
      stroke-linecap="round" stroke-linejoin="round" points="${pts
        .map((p) =>
          this.screen(p)
            .map((n) => n.toFixed(2))
            .join(","),
        )
        .join(" ")}"/>`;
    const marker = (p, c, label) => `<g transform="translate(${this.screen(p).join(" ")})">
      <circle r="11" stroke="white" stroke-width="2" fill="${c}"/>
      <text y="4.3" text-anchor="middle" fill="#13202a" font-size="12" font-weight="750">${label}</text></g>`;
    const start = this.route[0],
      end = this.route.at(-1);
    const segments = this.card.feed.segments ?? [this.route];
    this.svg.innerHTML =
      segments.map((segment) => poly(segment, "#10252e", 7) + poly(segment, "#a4b4c8", 4)).join("") +
      this.card.feed.lines.map((l) => poly(l.points, l.color, 4.7)).join("") +
      marker(start, "#42e4da", "A") +
      (this.card.kind === "zive"
        ? '<g transform="translate(' +
          this.screen(end).join(" ") +
          ')"><circle r="17" fill="#26b8ff" opacity=".3"/><circle r="8" fill="#1599fa" stroke="#fff" stroke-width="3"/></g>'
        : marker(end, "#ff887d", "B")) +
      '<circle class="active-location" r="7" stroke="white" stroke-width="3" fill="#14202c"/>';
    this.highlight(this.card.feed.hover);
  }
  inspect(event) {
    const rect = this.node.getBoundingClientRect();
    let closest = null,
      min = 24;
    if (this.card.kind === "zive") return;
    for (const s of this.card.feed.samples) {
      if (!s.mapPoint) continue;
      const [x, y] = this.screen(s.mapPoint);
      const delta = Math.hypot(x - event.clientX + rect.left, y - event.clientY + rect.top);
      if (delta < min) {
        closest = s;
        min = delta;
      }
    }
    this.card.feed.highlight(closest);
  }
  highlight(sample) {
    this.large?.highlight(sample);
    if (this.caption && this.trip) {
      this.caption.textContent = sample?.mapPoint
        ? this.card.fmt.seconds(sample.time) + " · " + speed(sample.v)
        : this.card.fmt.period(this.trip);
    }
    const el = this.svg.querySelector(".active-location");
    if (!el) return;
    el.style.display = sample?.mapPoint ? "" : "none";
    if (sample?.mapPoint)
      el.setAttribute("transform", "translate(" + this.screen(sample.mapPoint).join(" ") + ")");
  }
  updateTiles() {
    const visible = new Set(),
      level = Math.round(this.z),
      n = 2 ** level;
    const size = this.scale / n;
    for (let x = Math.floor(this.left / size); x < (this.left + this.node.clientWidth) / size; x++) {
      for (let y = Math.floor(this.top / size); y < (this.top + this.node.clientHeight) / size; y++) {
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        const key = level + "/" + x + "/" + y;
        visible.add(key);
        if (!this.images.has(key)) this.load(key);
        const tile = this.images.get(key);
        tile.img.style.width = tile.img.style.height = size + 0.5 + "px";
        tile.img.style.transform =
          "translate(" + (x * size - this.left) + "px," + (y * size - this.top) + "px)";
      }
    }
    for (const key of this.images.keys()) if (!visible.has(key)) this.drop(key);
  }
  async load(key, retry = true) {
    const img = new Image(256, 256),
      controller = new AbortController();
    img.alt = "";
    this.images.set(key, { img, controller });
    try {
      const response = await this.card.hass.fetchWithAuth("/api/map_tiles/raster/" + key + ".png", {
        signal: controller.signal,
      });
      if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) throw Error();
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      img.src = URL.createObjectURL(blob);
      this.tiles.append(img);
      this.error.hidden = ![...this.images.values()].some((t) => t.failed);
    } catch {
      if (controller.signal.aborted) return;
      if (retry) {
        setTimeout(() => {
          if (!controller.signal.aborted) {
            this.drop(key);
            this.load(key, false);
            this.draw();
          }
        }, 500);
      } else {
        this.images.get(key).failed = true;
        this.error.hidden = false;
      }
    }
  }
  drop(key) {
    const { img, controller } = this.images.get(key);
    controller.abort();
    if (img.src) URL.revokeObjectURL(img.src);
    img.remove();
    this.images.delete(key);
    this.error.hidden = ![...this.images.values()].some((t) => t.failed);
  }
  destroy() {
    this.closeDialog();
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    for (const key of this.images.keys()) this.drop(key);
  }
}
