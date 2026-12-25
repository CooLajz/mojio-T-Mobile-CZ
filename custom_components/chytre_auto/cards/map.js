// Web Mercator nad rastrovým podkladem Home Assistantu. Souřadnice zůstávají v kartě.
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
function project([lat, lon]) {
  const phi = (lat * Math.PI) / 180;
  return [(lon + 180) / 360, (1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2];
}

export class TripMap {
  constructor(node, card) {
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
    this.tiles = node.querySelector(".tiles");
    this.svg = node.querySelector(".route");
    this.error = node.querySelector(".tile-error");
    this.observer = new ResizeObserver(() => this.fit());
    this.observer.observe(node);
    for (const button of node.querySelectorAll("button")) {
      button.onclick = () => {
        const d = Number(button.dataset.zoom);
        if (!d) return this.fit();
        this.z = clamp(this.z + d, 1, 19);
        this.draw();
      };
    }
    node.onpointerdown = (e) => {
      if (e.target.closest("button,a") || !e.isPrimary || e.button !== 0) return;
      node.setPointerCapture(e.pointerId);
      this.drag = [e.clientX, e.clientY, ...this.center];
    };
    node.onpointermove = (e) => {
      if (!e.isPrimary) return;
      if (this.drag) {
        const [x, y, a, b] = this.drag;
        this.center = [
          clamp(a + (x - e.clientX) / this.scale, 0, 1),
          clamp(b + (y - e.clientY) / this.scale, 0, 1),
        ];
        this.draw();
      } else if (e.pointerType === "mouse") this.inspect(e);
    };
    node.onpointerup = (e) => {
      if (!this.drag || !e.isPrimary) return;
      if (Math.hypot(e.clientX - this.drag[0], e.clientY - this.drag[1]) < 5) this.inspect(e);
      this.drag = null;
    };
    node.onlostpointercapture = node.onpointercancel = () => {
      this.drag = null;
    };
    node.onpointerleave = (e) => {
      if (e.pointerType === "mouse") card.feed?.highlight?.(null);
    };
  }

  update(feed) {
    const changed = this.trip !== feed.current || this.route !== feed.route;
    this.trip = feed.current;
    this.route = feed.route;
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
    const scale = Math.min(
      (this.node.clientWidth - 90) / (right - left),
      (this.node.clientHeight - 58) / (bottom - top),
    );
    this.z = clamp(Math.log2(Math.max(1, scale) / 256), 1, 17);
    this.center = [(left + right) / 2 + 18 / (256 * 2 ** this.z), (top + bottom) / 2];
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
    this.observer.disconnect();
    for (const key of this.images.keys()) this.drop(key);
  }
}
