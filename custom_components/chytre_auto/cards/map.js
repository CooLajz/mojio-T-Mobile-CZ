import { chapterJump, chapterTitle, icon, legend, sampleSpeed, speed } from "./views.js";
import {
  canReplaySegment,
  playbackSampleAt,
  sampleAt,
  speedScaleMaximum,
  scaledSpeedStops,
  speedColor,
  speedRatio,
  speedSections,
  sampleColor,
  OVER_LIMIT_COLOR,
} from "./measurements.js";

const distance = ([x, y], [a, b]) => Math.hypot(x - a, y - b);
const midpoint = ([x, y], [a, b]) => [(x + a) / 2, (y + b) / 2];

// Web Mercator nad rastrovým podkladem Home Assistantu. Souřadnice zůstávají v kartě.
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
function project([lat, lon]) {
  const phi = (lat * Math.PI) / 180;
  return [(lon + 180) / 360, (1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2];
}

// Hranu lze vybrat i tehdy, když jsou oba její konce mimo obrazovku.
function closestOnTrack(points, edges, x, y, radius, valueAt) {
  let best = radius * radius,
    selected = null;
  for (const [px, py, s] of points) {
    const d = (px - x) ** 2 + (py - y) ** 2;
    // Ve společném bodu dvou částí vybereme stejně jako přehrávač začátek nové.
    if (d < best || (d === best && s.breakBefore && s.time === selected?.time)) {
      best = d;
      selected = s;
    }
  }
  for (const [a, b, t0, t1] of edges) {
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    const f = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy), 0, 1);
    const d = (a[0] + f * dx - x) ** 2 + (a[1] + f * dy - y) ** 2;
    if (d < best) {
      const value = valueAt(t0 + f * (t1 - t0));
      if (value == null) continue;
      best = d;
      selected = value;
    }
  }
  return { selected, distanceSquared: best };
}

export function pickTrack(points, edges, samples, x, y, radius) {
  return closestOnTrack(points, edges, x, y, radius, (time) => sampleAt(samples, time));
}

function ramp(ctx, a, b, v0, v1, maximum, stops) {
  if (distance(a, b) < 1 || v0 === v1) return speedColor((v0 + v1) / 2, maximum);
  const gradient = ctx.createLinearGradient(...a, ...b);
  gradient.addColorStop(0, speedColor(v0, maximum));
  for (const [v, c] of stops) {
    const f = (v - v0) / (v1 - v0);
    if (f > 0 && f < 1) gradient.addColorStop(f, c);
  }
  gradient.addColorStop(1, speedColor(v1, maximum));
  return gradient;
}

// Ovládání je stejné v obou velikostech mapy. Při psaní se mění jen
// legenda a trasa, takže zůstávají zachovány zaostření, poloha i přiblížení.
function speedControls(card) {
  const box = document.createElement("div");
  box.className = "map-key";
  box.innerHTML = `<div class="speed-controls">
    <label>Limit <input type="number" min="0" max="999" step="1" inputmode="numeric"
      aria-label="Rychlostní limit v km/h" placeholder="—" title="Zvýraznit rychlosti nad zadaným limitem"> km/h</label>
    <div role="group" aria-label="Rychlá volba limitu v km/h">
    ${[50, 90, 130].map((v) => `<button data-speed="${v}">${v}</button>`).join("")}
    </div>
    <button class="speed-clear" aria-label="Zrušit rychlostní limit" title="Zrušit rychlostní limit">${icon("close")}</button>
    </div><div class="speed-info" aria-live="polite"></div>`;
  const input = box.querySelector("input");
  input.oninput = () => {
    if (input.validity.valid) card.map.setLimit(input.value === "" ? null : input.valueAsNumber);
  };
  input.onblur = () => {
    input.value = card.speedLimit ?? "";
  };
  input.onkeydown = (e) => {
    if (e.key === "Enter") input.blur();
  };
  for (const button of box.querySelectorAll("button")) {
    button.onclick = () =>
      card.map.setLimit(button.dataset.speed ? Number(button.dataset.speed) : null);
  }
  return box;
}

function carIcon(color) {
  return `<path class="car-body" fill="${color}" stroke="#fff" stroke-width="1.5"
      d="M-5-12h10q3 0 4 5l1 14q0 5-4 5H-6q-4 0-4-5l1-14q1-5 4-5Z"/>
    <path fill="#102535" d="M-5-7h10l2 5H-7ZM-6 6H6l-1 3H-5Z"/>
    <path stroke="#fff" stroke-width="1.6" stroke-linecap="round" d="M-6-9h2m8 0h2"/>`;
}

function replayControls(card) {
  const box = document.createElement("div");
  box.className = "replay";
  box.hidden = true;
  box.innerHTML = `<button class="replay-play" type="button" aria-label="Přehrát jízdu" title="Přehrát jízdu">▶</button>
    <input class="replay-time" type="range" min="0" step="any" aria-label="Čas přehrávání jízdy">
    <output>0:00</output>
    <select aria-label="Rychlost přehrávání"><option value="1">1×</option><option value="5" selected>5×</option><option value="10">10×</option></select>
    <button class="replay-follow" type="button" aria-label="Sledovat auto" title="Sledovat auto" aria-pressed="false">${icon("car")}</button>
    <label class="skip-pauses" hidden title="Přeskočit zastávky">
      <input type="checkbox" aria-label="Přeskočit zastávky"><span>Přeskočit zastávky</span>${icon("skip")}
    </label>`;
  const button = box.querySelector(".replay-play");
  box.querySelector(".replay-follow").onclick = () => card.map.setFollow(!card.followVehicle);
  box.querySelector(".skip-pauses input").onchange = (event) => {
    card.feed.skipPauses = event.target.checked;
    card.feed.updatePlayback();
  };
  const input = box.querySelector("input");
  const rate = box.querySelector("select");
  button.onclick = () => {
    const { feed } = card;
    if (feed.playing) feed.pause();
    else feed.play(Number(rate.value));
  };
  input.oninput = () => {
    const { feed } = card;
    feed.pause();
    feed.seek(feed.positions[0].time + Number(input.value));
  };
  rate.onchange = () => {
    if (!card.feed.playing) return;
    card.feed.pause();
    card.feed.play(Number(rate.value));
  };
  return box;
}

function sectionLabel(sections, limit, hasData) {
  const { count, isolated } = sections;
  const n = isolated.length;
  const parts = [];
  if (count) parts.push(count === 1 ? "1 úsek" : count + (count < 5 ? " úseky" : " úseků"));
  if (n) parts.push(n === 1 ? "1 bod" : n + (n < 5 ? " body" : " bodů"));
  const summary =
    parts.join(" · ") || (hasData ? "Žádné překročení v záznamu" : "Chybí údaje o rychlosti");
  return `<div class="limit-result"><span>&gt; ${limit} km/h</span>${summary}</div>`;
}

export class TripMap {
  get heatmap() {
    return false;
  }

  get dialogLabel() {
    return this.card.kind === "zive" ? "Živá mapa vozidla" : "Trasa vybrané jízdy";
  }

  constructor(node, card, expanded = false) {
    this.node = node;
    this.card = card;
    this.images = new Map();
    node.innerHTML = `<div class="tiles"></div><canvas class="track"></canvas><svg class="route"></svg>
      <div class="zoom">
        <button data-zoom="1" aria-label="Přiblížit">+</button>
        <button data-zoom="-1" aria-label="Oddálit">−</button>
        <button data-zoom="0" aria-label="${this.heatmap ? "Zobrazit celou oblast" : "Zobrazit celou trasu"}">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6"/></svg>
        </button>
      </div>
      <span class="tile-error" hidden>Podklad mapy není dostupný</span>
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" class="credit">© OpenStreetMap</a>`;
    this.expanded = expanded;
    this.pointers = new Map();
    this.canvas = node.querySelector(".track");
    if (this.heatmap) {
      this.key = document.createElement("div");
      this.key.className = "map-key heat-key";
    } else {
      this.key = speedControls(card);
      this.followControl = document.createElement("label");
      this.followControl.className = "map-follow";
      this.followControl.hidden = true;
      this.followControl.innerHTML = '<input type="checkbox"> Sledovat auto';
      this.followInput = this.followControl.querySelector("input");
      this.followInput.onchange = () => card.map.setFollow(this.followInput.checked);
      this.key.prepend(this.followControl);
      this.keyObserver = new ResizeObserver(([entry]) => {
        const width = entry.contentRect.width;
        if (!this.blocked && width > 0 && width !== this.keyWidth) {
          this.keyWidth = width;
          if (this.card.feed) this.updateLimit();
        }
      });
      this.keyObserver.observe(this.key);
    }
    if (card.kind === "jizdy") {
      this.replay = replayControls(card);
      this.key.prepend(this.replay);
      this.speedMarker = document.createElement("span");
      this.speedMarker.className = "spectrum-marker";
      this.speedMarker.setAttribute("aria-hidden", "true");
      this.tip = document.createElement("div");
      this.tip.className = "map-tip";
      this.tip.hidden = true;
      this.tip.innerHTML = "<b></b><span></span>";
      node.append(this.tip);
    }
    const button = document.createElement("button");
    button.className = "map-toggle";
    button.setAttribute("aria-label", expanded ? "Zavřít mapu" : "Otevřít mapu přes celé okno");
    const path = expanded
      ? "M6 6l12 12M6 18L18 6"
      : "M10 4h-6v6M4 4l6 6M14 20h6v-6m0 6-6-6M14 4h6v6M20 4l-6 6M4 14v6h6m-6 0 6-6";
    button.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
    button.onclick = expanded ? () => node.closest("dialog").close() : () => this.openDialog();
    node.prepend(button);
    if (expanded && !this.heatmap) {
      this.caption = document.createElement("div");
      this.caption.className = "trip-caption";
      if (card.kind === "jizdy") {
        this.tripHeading = document.createElement("div");
        this.tripHeading.className = "map-trip-heading";
        this.tripHeading.append(this.caption);
        node.parentElement.append(this.tripHeading);
      } else {
        node.append(this.caption);
      }
    }
    this.tiles = node.querySelector(".tiles");
    this.svg = node.querySelector(".route");
    this.svg.onclick = (event) => {
      const index = event.target.closest("[data-chapter]")?.dataset.chapter;
      if (index !== undefined) this.card.feed.seekChapter(this.card.feed.chapters[Number(index)]);
    };
    this.svg.onkeydown = (event) => {
      if (!["Enter", " "].includes(event.key)) return;
      const index = event.target.closest("[data-chapter]")?.dataset.chapter;
      if (index === undefined) return;
      event.preventDefault();
      this.card.feed.seekChapter(this.card.feed.chapters[Number(index)]);
    };
    this.error = node.querySelector(".tile-error");
    this.observer = new ResizeObserver(() => {
      if (
        this.blocked ||
        !node.clientWidth ||
        (node.clientWidth === this.drawWidth && node.clientHeight === this.drawHeight)
      )
        return;
      if (this.center && (card.followVehicle || this.manualView)) this.draw();
      else this.fit();
    });
    this.observer.observe(node);
    for (const button of node.querySelectorAll("[data-zoom]")) {
      button.onclick = () => {
        const d = Number(button.dataset.zoom);
        if (!d) {
          this.card.map.setFollow(false);
          this.manualView = false;
          return this.fit();
        }
        this.manualView = true;
        this.z = clamp(this.z + d, 1, 19);
        this.draw();
      };
    }
    node.onpointerdown = (e) => {
      if (e.target.closest("button,a,[data-chapter]") || e.button !== 0 || !this.center || this.pointers.size >= 2)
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
      if (this.tap && distance(next, this.tap) <= 5) return;
      this.tap = null;
      const other = [...this.pointers.values()].find((point) => point !== prev);
      this.pointers.set(e.pointerId, next);
      if (other) {
        const ratio = Math.max(1, distance(next, other)) / Math.max(1, distance(prev, other));
        this.move(midpoint(prev, other), midpoint(next, other), Math.log2(ratio));
      } else {
        this.card.map.setFollow(false);
        this.move(prev, next, 0);
      }
    };
    node.onpointerup = (e) => {
      if (
        this.pointers.delete(e.pointerId) &&
        this.tap &&
        distance([e.clientX, e.clientY], this.tap) <= 5
      )
        this.inspect(e, true);
      this.tap = null;
    };
    node.onlostpointercapture = node.onpointercancel = (e) => {
      this.pointers.delete(e.pointerId);
      this.tap = null;
    };
    node.onpointerleave = (e) => {
      if (e.pointerType === "mouse" && !card.feed?.playing)
        card.feed?.highlight?.(card.feed.playbackSample ?? null);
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
    this.manualView = true;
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
    dialog.setAttribute("aria-label", this.dialogLabel);
    if (this.heatmap) dialog.classList.add("heat-dialog");
    const map = document.createElement("div");
    map.className = "map";
    dialog.append(map);
    // Mimo přepisovaný obsah karty, aby aktualizace seznamu jízd nezavřela dialog.
    this.card.shadowRoot.append(dialog);
    this.suspend();
    this.dialog = dialog;
    this.large = new this.constructor(map, this.card, true);
    dialog.append(this.large.key);
    dialog.onclose = () => this.closeDialog();
    dialog.onkeydown = (event) => {
      if (event.target.closest(".map-key, .map-chapters")) return;
      const shift = {
        ArrowLeft: [80, 0],
        ArrowRight: [-80, 0],
        ArrowUp: [0, 80],
        ArrowDown: [0, -80],
      }[event.key];
      if (shift) {
        event.preventDefault();
        this.setFollow(false);
        this.large.move([0, 0], shift, 0);
      } else if (["+", "-", "0"].includes(event.key) && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        map
          .querySelector(`[data-zoom="${event.key === "+" ? 1 : event.key === "-" ? -1 : 0}"]`)
          .click();
      }
    };
    dialog.showModal();
    this.card.setDialog(true);
    this.large.update(this.card.feed);
  }

  closeDialog() {
    if (!this.dialog) return;
    this.dialog.onclose = null;
    this.dialog.close();
    this.large.destroy();
    this.dialog.remove();
    this.large = this.dialog = null;
    this.card.setDialog(false);
    if (!this.destroyed && this.card.active && this.card.feed) this.card.render();
  }

  get blocked() {
    return this.destroyed || this.card.active === false || !!this.large;
  }

  suspend() {
    this.large?.suspend();
    this.inputs = null;
    this.needsDraw = true;
    cancelAnimationFrame(this.frame);
    this.frame = null;
    this.pointers.clear();
    this.tap = null;
    // Hotové dlaždice zůstanou pro návrat, nedokončené žádosti a opakování zastavíme.
    for (const [key, tile] of this.images) if (!tile.img.src || tile.timer) this.drop(key);
  }

  update(feed) {
    if (this.large) return this.large.update(feed);
    if (this.blocked) return;
    const inputs = [
      feed.current,
      feed.current?.disconnected,
      feed.current?.finishing,
      feed.route,
      feed.lines,
      feed.samples,
      feed.positions,
      feed.chapters,
      feed.heading,
      feed.livePoint,
      feed.positionOnly,
      feed.name,
      feed.status,
      feed.v,
      this.card.speedLimit,
      this.colorMaximum,
      this.card.fmt,
    ];
    if (this.inputs && inputs.every((value, i) => value === this.inputs[i])) return;
    this.inputs = inputs;
    const changed = this.trip !== feed.current || this.route !== feed.route;
    const stationary = !!feed.positionOnly;
    const live = (this.card.kind === "zive" && !stationary) || !!feed.current?.active;
    const sameLiveDrive = live && this.live && this.trip === feed.current;
    this.live = live;
    if (
      stationary !== this.stationary ||
      (this.card.kind === "jizdy" && this.trip !== feed.current)
    )
      this.manualView = false;
    this.stationary = stationary;
    this.node.setAttribute("aria-label", stationary ? "Poloha vozidla" : "Mapa trasy vozidla");
    this.node
      .querySelector('[data-zoom="0"]')
      .setAttribute("aria-label", stationary ? "Vycentrovat na vozidlo" : "Zobrazit celou trasu");
    this.trip = feed.current;
    this.route = feed.route;
    if (this.expanded) {
      if (this.card.kind === "zive") {
        this.caption.textContent = stationary
          ? feed.status
          : Number.isFinite(feed.v)
            ? "Živá jízda · " + speed(feed.v)
            : "Živá jízda";
      } else {
        this.caption.textContent = live
          ? this.trip.disconnected
            ? "Čeká na stav vozidla"
            : this.trip.finishing
              ? "Čeká na dokončení"
              : "Probíhající jízda"
          : this.card.fmt.period(this.trip);
      }
    }
    if (this.expanded && this.card.kind === "jizdy") this.updateChapters(feed.chapters);
    this.updateLimit();
    this.updatePlayback(false);
    this.updateFollowControl();
    const keepView = this.center && sameLiveDrive && (this.card.followVehicle || this.manualView);
    if (changed && !keepView) this.fit();
    else this.draw();
  }
  updateChapters(chapters) {
    if (this.live || !chapters?.length) {
      this.chapterPanel?.remove();
      this.chapterPanel = null;
      this.shownChapters = null;
      return;
    }
    const { fmt } = this.card;
    if (this.shownChapters === chapters && this.chapterFormatter === fmt) return;
    if (!this.chapterPanel) {
      const panel = document.createElement("details");
      panel.className = "map-chapters";
      panel.open = true;
      panel.innerHTML = `<summary>${icon("clock")}<span>Kapitoly jízdy</span><span class="chapter-count"></span>${icon("down")}</summary>
        <div class="chapter-list"></div>`;
      panel.onclick = (event) => {
        const button = event.target.closest("button[data-chapter]");
        if (!button) return;
        const chapter = this.card.feed.chapters[Number(button.dataset.chapter)];
        if (chapter) this.card.feed.seekChapter(chapter);
      };
      this.tripHeading.append(panel);
      this.chapterPanel = panel;
    }
    this.shownChapters = chapters;
    this.chapterFormatter = fmt;
    this.chapterPanel.querySelector(".chapter-count").textContent = chapters.length;
    this.chapterPanel.querySelector(".chapter-list").innerHTML = chapters.map(
      (chapter, index) => `<div class="chapter-row">${chapterJump(chapter, index, fmt)}</div>`,
    ).join("");
  }
  updateFollowControl() {
    const following = !!this.card.followVehicle;
    this.followControl.hidden = !this.live;
    this.followInput.checked = following;
    this.replay?.querySelector(".replay-follow").setAttribute("aria-pressed", following);
  }
  setFollow(enabled) {
    if (!!this.card.followVehicle === enabled) return;
    this.card.followVehicle = enabled;
    (this.large ?? this).updateFollowControl();
    if (!enabled) return;
    const { feed } = this.card;
    if (this.replay && !this.live && feed.positions.length) {
      feed.seek(feed.playhead ?? feed.positions[0].time);
    } else {
      (this.large ?? this).draw();
    }
  }
  followPoint() {
    if (!this.card.followVehicle) return null;
    if (this.live) return this.card.feed.livePoint ?? this.route.at(-1);
    if (this.stationary) return null;
    return this.card.feed.playbackSample?.mapPoint;
  }
  followLift() {
    // V celoobrazovkové mapě ponecháme auto nad panelem přehrávače.
    return this.expanded
      ? Math.min((this.key.offsetHeight + 22) / 2, this.node.clientHeight / 3)
      : 0;
  }
  updatePlayback(includeLarge = true) {
    if (includeLarge && this.large) return this.large.updatePlayback(false);
    if (!this.replay || this.blocked) return;
    const { feed, fmt } = this.card;
    if (this.replay.hidden !== this.live) this.replay.hidden = this.live;
    if (this.live) return;
    const start = feed.positions[0]?.time ?? feed.current?.start,
      end = feed.positions.at(-1)?.time ?? start;
    const canReplay = feed.positions.length > 1 && end > start;
    if (this.canReplay !== canReplay) {
      this.canReplay = canReplay;
      for (const control of this.replay.querySelectorAll("button,input,select"))
        control.disabled = !canReplay;
    }

    const skip = this.replay.querySelector(".skip-pauses");
    skip.hidden = !feed.chapters?.some((chapter) => chapter.kind === "pause");
    skip.querySelector("input").checked = !!feed.skipPauses;
    const button = this.replay.querySelector(".replay-play");
    const action = feed.playing ? "Pozastavit jízdu" : "Přehrát jízdu";
    if (button.getAttribute("aria-label") !== action) {
      button.textContent = feed.playing ? "⏸" : "▶";
      button.setAttribute("aria-label", action);
    }
    const title = canReplay ? action : "Přehrávání vyžaduje časované body trasy";
    if (button.title !== title) button.title = title;

    const input = this.replay.querySelector(".replay-time");
    const elapsed = canReplay ? end - start : 0;
    if (input.max !== String(elapsed)) input.max = elapsed;
    input.value = canReplay ? (feed.playhead ?? start) - start : 0;
    const stamp = feed.playhead ?? start;
    const time = Number.isFinite(stamp) ? fmt.seconds(stamp) : "—:—:—";
    if (input.getAttribute("aria-valuetext") !== time) {
      input.setAttribute("aria-valuetext", time);
      this.replay.querySelector("output").value = time;
    }
  }
  setLimit(value) {
    this.card.speedLimit = value;
    if (this.card.feed.playhead == null) this.card.feed.highlight?.(null);
    if (this.card.kind === "jizdy") this.card.feed.useBookLimit(this.card);
    const map = this.large ?? this;
    map.updateLimit();
    if (map.center) map.drawRoute();
    map.highlight(this.card.feed.hover);
  }
  get colorMaximum() {
    const { feed, kind, speedScale } = this.card;
    if (kind === "jizdy") return feed.colorMaximum;
    return speedScaleMaximum(speedScale, feed.speedPeak ?? feed.trip?.trip_max_speed);
  }
  get selectedSample() {
    const { feed, followVehicle } = this.card;
    return followVehicle && this.replay && !this.live ? feed.playbackSample : feed.hover;
  }
  updateLimit() {
    const { feed, speedLimit: limit } = this.card;
    this.key.hidden = !!feed.positionOnly;
    if (feed.positionOnly) return;
    const active = limit != null;
    const hasData = !!feed.lines.length || feed.samples.some((s) => s.mapPoint && !s.interpolated);
    this.sections = active ? speedSections(feed.lines, feed.samples, limit) : null;
    // Při výběru myší nesmí nejbližší sekunda patřit pomalejšímu průjezdu stejnou cestou.
    this.pickSamples =
      active && this.tip ? feed.samples.filter((s) => s.mapPoint && s.v > limit) : feed.samples;
    const controls = this.key.querySelector(".speed-controls");
    const book = this.card.kind === "jizdy";
    controls.hidden = !book && (this.expanded || (!active && !hasData));
    const input = controls.querySelector("input");
    input.disabled = !hasData;
    if (input.value !== String(limit ?? "")) input.value = limit ?? "";
    controls.querySelector(".speed-clear").disabled = !active || !hasData;
    for (const button of controls.querySelectorAll("[data-speed]")) {
      button.disabled = !hasData;
      button.setAttribute("aria-pressed", Number(button.dataset.speed) === limit);
    }
    const info = this.key.querySelector(".speed-info");
    const width = Math.max(32, (this.keyWidth || this.node.clientWidth || 342) - 46);
    const font = info.querySelector(".spectrum")
      ? parseFloat(getComputedStyle(info.querySelector(".spectrum")).fontSize) || 12
      : 12;
    const showSpectrum = book || (!active && this.expanded);
    info.innerHTML =
      (active ? sectionLabel(this.sections, limit, hasData) : "") +
      (showSpectrum ? legend(hasData, this.colorMaximum, width, font) : "");
    const bar = info.querySelector(".spectrum i");
    if (this.speedMarker && bar) {
      this.updateSpeedMarker(this.selectedSample);
      bar.append(this.speedMarker);
    }
  }
  updateSpeedMarker(sample) {
    const marker = this.speedMarker;
    if (!marker) return;
    marker.hidden = !sample?.mapPoint || !Number.isFinite(sample.v) || !!sample.speedEstimate;
    if (marker.hidden) return;
    const maximum = this.colorMaximum;
    marker.style.left = clamp(speedRatio(sample.v, maximum) * 100, 0, 100) + "%";
    marker.style.backgroundColor = sampleColor(sample.v, this.card.speedLimit, maximum);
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
    const keyHeight = this.expanded ? this.key.offsetHeight : 0;
    const scale = Math.min(
      (this.node.clientWidth - inset) / (right - left),
      (this.node.clientHeight - (this.expanded ? 124 + keyHeight : 58)) / (bottom - top),
    );
    this.z = clamp(Math.log2(Math.max(1, scale) / 256), 1, 17);
    const shift = this.expanded ? (portrait ? 22 : 0) : 18;
    const offset = this.card.feed.positionOnly ? 0 : shift / (256 * 2 ** this.z);
    const lift = this.expanded ? Math.max(0, keyHeight - 40) / (2 * 256 * 2 ** this.z) : 0;
    this.center = [(left + right) / 2 + offset, (top + bottom) / 2 + lift];
    this.draw();
  }
  screen(point) {
    const [x, y] = project(point);
    return [x * this.scale - this.left, y * this.scale - this.top];
  }
  drawBackground() {
    if (this.blocked || !this.center || !this.node.clientWidth || !this.node.clientHeight)
      return false;
    this.drawWidth = this.node.clientWidth;
    this.drawHeight = this.node.clientHeight;
    this.needsDraw = false;
    this.scale = 256 * 2 ** this.z;
    const point = this.followPoint();
    if (point) {
      const [x, y] = project(point);
      this.center = [x, y + this.followLift() / this.scale];
    }
    this.left = this.center[0] * this.scale - this.node.clientWidth / 2;
    this.top = this.center[1] * this.scale - this.node.clientHeight / 2;
    this.updateTiles();
    return true;
  }
  draw() {
    if (!this.drawBackground()) return;
    this.canvas.hidden = !!this.card.feed.positionOnly;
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
    this.drawRoute();
    const marker = (p, c, label) => `<g transform="translate(${this.screen(p).join(" ")})">
      <circle r="11" stroke="white" stroke-width="2" fill="${c}"/>
      <text y="4.3" text-anchor="middle" fill="#13202a" font-size="12" font-weight="750">${label}</text></g>`;
    const start = this.route[0],
      end = this.route.at(-1);
    this.svg.innerHTML =
      marker(start, "#42e4da", "A") +
      (this.live
        ? `<g class="live-car" transform="translate(${this.screen(this.card.feed.livePoint ?? end).join(" ")})">
          <circle r="19" fill="#26b8ff" opacity=".34"/>${
            Number.isFinite(this.card.feed.heading)
              ? `<g transform="rotate(${this.card.feed.heading})">${carIcon("#1599fa")}</g>`
              : '<circle r="8" fill="#1599fa" stroke="#fff" stroke-width="3"/>'
          }</g>`
        : marker(end, "#ff887d", "B")) +
      (this.tip
        ? `<g class="active-location"><circle r="18" opacity=".35"/>
            <g class="course-car">${carIcon("currentColor")}</g>
            <circle class="course-dot" r="7" stroke="#fff" stroke-width="2.5"/></g>`
        : "");
    if (!this.live && this.card.feed.chapters?.length) {
      this.card.feed.chapters.forEach((chapter, i) => {
        if (!chapter.point) return;
        const [x, y] = this.screen(chapter.point);
        const pin = document.createElementNS("http://www.w3.org/2000/svg", "g");
        pin.dataset.chapter = i;
        pin.setAttribute("class", "chapter-pin");
        pin.setAttribute("transform", `translate(${x} ${y - 14})`);
        pin.setAttribute("role", "button");
        pin.setAttribute("tabindex", "0");
        const title = chapterTitle(chapter);
        const seconds = Math.round(chapter.duration);
        const span = seconds >= 60 ? Math.round(seconds / 60) + " min" : seconds + " s";
        const label = title + " · " + this.card.fmt.seconds(chapter.stamp) + " · " + span;
        pin.setAttribute("aria-label", label);
        pin.innerHTML = `<title></title><path d="M0 16L-6 7H6Z" fill="#19242b" stroke="#fff"/>
          <circle r="10" fill="#19242b" stroke="#fff" stroke-width="1.5"/>
          <path d="${chapter.kind === "idle" ? "M0-5v5l3 2" : "M-2-4v8m4-8v8"}"
            stroke="${chapter.kind === "idle" ? "#ffc85e" : "#38e6c6"}" stroke-width="2" fill="none"/>`;
        pin.querySelector("title").textContent = label;
        this.svg.append(pin);
      });
    }
    this.drawMarker(this.selectedSample);
  }
  drawRoute() {
    const width = this.node.clientWidth,
      height = this.node.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2, 4096 / Math.max(width, height));
    const canvas = this.canvas;
    const cw = Math.round(width * dpr),
      ch = Math.round(height * dpr);
    if (canvas.width !== cw) canvas.width = cw;
    if (canvas.height !== ch) canvas.height = ch;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineJoin = ctx.lineCap = "round";
    const { feed } = this.card;
    this.edges = [];
    this.points = [];
    this.replayTrack = null;
    // Základní trasa včetně šedých úseků, pro které rychlost není známá.
    for (const segment of feed.segments ?? [this.route]) {
      ctx.beginPath();
      for (const p of segment) ctx.lineTo(...this.screen(p));
      ctx.strokeStyle = "#10252e";
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.strokeStyle = "#a4b4c8";
      ctx.lineWidth = 4;
      ctx.stroke();
    }
    const interactive = this.card.kind === "jizdy";
    const sections = this.sections;
    const maximum = this.colorMaximum;
    const stops = scaledSpeedStops(maximum);
    if (interactive)
      for (const s of this.pickSamples) {
        if (s.mapPoint && !s.interpolated) this.points.push([...this.screen(s.mapPoint), s]);
      }
    ctx.lineWidth = 4.7;
    if (sections) ctx.beginPath();
    for (const { points, fractions, from, to } of sections?.lines ?? feed.lines) {
      let b = this.screen(points[0]);
      for (let i = 1; i < points.length; i++) {
        const a = b;
        b = this.screen(points[i]);
        if (
          (a[0] === b[0] && a[1] === b[1]) ||
          Math.max(a[0], b[0]) < 0 ||
          Math.min(a[0], b[0]) > width ||
          Math.max(a[1], b[1]) < 0 ||
          Math.min(a[1], b[1]) > height
        )
          continue;
        const f = fractions[i - 1],
          g = fractions[i];
        if (!sections) {
          const speedAt = (t) => from.v + t * (to.v - from.v);
          ctx.strokeStyle = ramp(ctx, a, b, speedAt(f), speedAt(g), maximum, stops);
          ctx.beginPath();
        }
        ctx.moveTo(...a);
        ctx.lineTo(...b);
        if (!sections) ctx.stroke();
        if (interactive) {
          const timeAt = (t) => from.time + t * (to.time - from.time);
          this.edges.push([a, b, timeAt(f), timeAt(g)]);
        }
      }
    }
    if (sections) {
      // Jediný obrys pro celou vrstvu. Překryvy cest se navzájem nepřemalují.
      for (const sample of sections.isolated) {
        const [x, y] = this.screen(sample.mapPoint);
        ctx.moveTo(x + 1.5, y);
        ctx.arc(x, y, 1.5, 0, Math.PI * 2);
      }
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 9;
      ctx.stroke();
      ctx.strokeStyle = OVER_LIMIT_COLOR;
      ctx.lineWidth = 5.5;
      ctx.stroke();
    }
  }
  replayGeometry(positions) {
    if (this.replayTrack?.positions === positions) return this.replayTrack;
    const points = positions.map(({ point, time }) => [...this.screen(point), time]);
    const edges = [];
    for (let i = 1; i < positions.length; i++) {
      const from = positions[i - 1],
        to = positions[i];
      const elapsed = to.time - from.time;
      if (!canReplaySegment(from, to)) continue;
      // Výběr sleduje geometrii přehrávání i na úseku bez zaznamenané rychlosti.
      const path = from.path?.points ?? [from.point, to.point];
      const fractions = from.path?.fractions ?? [0, 1];
      let previous = this.screen(path[0]);
      for (let j = 1; j < path.length; j++) {
        const next = this.screen(path[j]);
        const start = from.time + elapsed * fractions[j - 1];
        const end = from.time + elapsed * fractions[j];
        edges.push([previous, next, start, end]);
        previous = next;
      }
    }
    this.replayTrack = { positions, points, edges };
    return this.replayTrack;
  }
  pickReplayTime(positions, x, y, radius) {
    const { points, edges } = this.replayGeometry(positions);
    return closestOnTrack(points, edges, x, y, radius, (time) => Math.round(time)).selected;
  }
  inspect(event, click = false) {
    const { kind, feed, followVehicle } = this.card;
    if (kind !== "jizdy" || !this.points || event.target.closest("button,a")) return;
    const { left, top } = this.node.getBoundingClientRect();
    const x = event.clientX - left,
      y = event.clientY - top;
    const radius = event.pointerType === "mouse" ? 30 : 24;
    if (click && !this.live && feed.positions.length >= 2) {
      const time = this.pickReplayTime(feed.positions, x, y, radius);
      if (time !== null) {
        feed.pause();
        feed.seek(time);
      }
      return;
    }
    if (feed.playing || (followVehicle && feed.playbackSample)) return;
    const { selected, distanceSquared } = pickTrack(
      this.points,
      this.edges,
      this.pickSamples,
      x,
      y,
      radius,
    );
    const positions = feed.positions;
    const time = positions?.length
      ? this.pickReplayTime(positions, x, y, Math.sqrt(distanceSquared))
      : null;
    const preview = time === null ? null : playbackSampleAt(positions, feed.samples, time, feed.estimates);
    const filter = this.card.speedLimit;
    const canPreview =
      preview?.mapPoint && (filter == null || preview.speedEstimate || !Number.isFinite(preview.v) || preview.v > filter);
    feed.highlight((canPreview ? preview : selected) ?? feed.playbackSample ?? null);
  }
  highlight(sample, follow = false) {
    if (this.large) return this.large.highlight(sample, follow);
    if (this.blocked) return;
    const tracked = this.followPoint();
    if (this.card.followVehicle && this.replay && !this.live) {
      sample = this.card.feed.playbackSample;
      follow = false;
    }
    if (tracked && this.center && this.node.clientWidth) {
      const anchor = [this.node.clientWidth / 2, this.node.clientHeight / 2 - this.followLift()];
      if (distance(this.screen(tracked), anchor) >= 1) {
        this.draw();
        return;
      }
    }
    this.drawMarker(sample, follow);
  }
  drawMarker(sample, keepVisible = false) {
    this.updateSpeedMarker(sample);
    const dot = this.svg.querySelector(".active-location");
    if (!dot || !this.tip) return;
    const point = sample?.mapPoint;
    const [x, y] = point ? this.screen(point) : [-1, -1];
    const w = this.node.clientWidth,
      h = this.node.clientHeight;
    const visible = x >= 0 && y >= 0 && x <= w && y <= h;
    if (keepVisible && point && w && h && !visible) {
      this.center = project(point);
      this.draw();
      return;
    }
    this.tip.hidden = !visible;
    dot.style.display = visible ? "" : "none";
    if (!visible) return;
    const color = Number.isFinite(sample.v) && !sample.speedEstimate
      ? sampleColor(sample.v, this.card.speedLimit, this.colorMaximum)
      : "#a4b4c8";
    const turn = Number.isFinite(sample.heading);
    const car = dot.querySelector(".course-car");
    car.style.display = turn ? "" : "none";
    dot.querySelector(".course-dot").style.display = turn ? "none" : "";
    if (turn) car.setAttribute("transform", `rotate(${sample.heading})`);
    dot.style.color = color;
    dot.setAttribute("transform", `translate(${x} ${y})`);
    dot.setAttribute("fill", color);
    this.tip.style.setProperty("--speed", color);
    this.tip.querySelector("b").textContent = Number.isFinite(sample.v)
      ? sampleSpeed(sample, this.card.speedLimit)
      : "Rychlost neznámá";
    const timeLabel = this.card.fmt.seconds(sample.time);
    this.tip.querySelector("span").textContent = sample.lastPositionTime
      ? timeLabel + " · poslední známá poloha"
      : timeLabel;
    this.tip.title = sample.speedEstimate ? "Odhad z délky a trvání GPS úseku." : Number.isFinite(sample.v)
        ? sample.interpolated ? "Dopočítaná rychlost a poloha" : "Naměřená rychlost a poloha"
        : "Rychlost není v záznamu k dispozici.";
    const tw = this.tip.offsetWidth,
      th = this.tip.offsetHeight;
    const below = y < th + (this.expanded ? 75 : 20);
    const top = clamp(below ? y + 14 : y - th - 14, 4, h - th - 4);
    const left = clamp(x - tw / 2, 6, w - tw - 62);
    this.tip.style.transform = `translate(${left}px,${top}px)`;
  }
  updateTiles() {
    const visible = new Set(),
      level = Math.round(this.z),
      n = 2 ** level;
    const size = this.scale / n;
    for (
      let x = Math.floor(this.left / size);
      x < (this.left + this.node.clientWidth) / size;
      x++
    ) {
      for (
        let y = Math.floor(this.top / size);
        y < (this.top + this.node.clientHeight) / size;
        y++
      ) {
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
  async load(key, attempt = 0) {
    if (this.blocked) return;
    const img = new Image(256, 256),
      controller = new AbortController();
    img.alt = "";
    this.images.set(key, { img, controller });
    try {
      const response = await this.card.hass.fetchWithAuth("/api/map_tiles/raster/" + key + ".png", {
        signal: controller.signal,
      });
      if (!response.ok || !response.headers.get("content-type")?.startsWith("image/"))
        throw Error();
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      img.src = URL.createObjectURL(blob);
      this.tiles.append(img);
      this.error.hidden = ![...this.images.values()].some((t) => t.failed);
    } catch {
      if (controller.signal.aborted) return;
      const tile = this.images.get(key);
      if (attempt) {
        tile.failed = true;
        this.error.hidden = false;
      }
      tile.timer = setTimeout(
        () => {
          if (controller.signal.aborted) return;
          this.drop(key);
          this.load(key, attempt + 1);
        },
        attempt ? Math.min(120000, 5000 * 2 ** (attempt - 1)) : 500,
      );
    }
  }
  drop(key) {
    const { img, controller, timer } = this.images.get(key);
    clearTimeout(timer);
    controller.abort();
    if (img.src) URL.revokeObjectURL(img.src);
    img.remove();
    this.images.delete(key);
    this.error.hidden = ![...this.images.values()].some((t) => t.failed);
  }
  destroy() {
    this.destroyed = true;
    this.closeDialog();
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.keyObserver?.disconnect();
    for (const key of this.images.keys()) this.drop(key);
  }
}
