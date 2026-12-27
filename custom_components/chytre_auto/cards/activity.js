// Jedna nástěnka může mít několik pohledů na stejný vůz. Viditelnost
// rozhoduje o práci karty, odpojení z DOM o životnosti jejího stavu.
const connected = new Set();
let dialogOwner;

export class VisibleCard extends HTMLElement {
  active = false;
  inView = false;

  // HA smí u už zobrazené karty ponechat výběr a přiblížení při změně
  // podmínky viditelnosti. Skrytou sekci i posun stránky sleduje pozorovatel.
  get connectedWhileHidden() {
    return !!this.intersection && this.wasVisible;
  }

  get preview() {
    return !!this._preview;
  }
  set preview(value) {
    if (this.preview === !!value) return;
    this._preview = !!value;
    if (this.isConnected) {
      this.release();
      if (this.active) this.resume();
    }
  }

  connectedCallback() {
    connected.add(this);
    document.addEventListener("visibilitychange", this.checkActivity);
    if (typeof IntersectionObserver === "undefined") {
      this.inView = true;
      this.checkActivity();
      return;
    }
    this.intersection = new IntersectionObserver(
      (entries, observer) => {
        if (observer !== this.intersection) return;
        const entry = entries.at(-1);
        this.inView = entry.isIntersecting && entry.intersectionRatio > 0;
        if (dialogOwner === this && !entry.boundingClientRect.width) this.map?.closeDialog();
        this.checkActivity();
      },
      { threshold: [0, 0.000001] },
    );
    this.intersection.observe(this);
  }

  checkActivity = () => {
    const next =
      this.isConnected && !document.hidden && (dialogOwner ? dialogOwner === this : this.inView);
    if (this.active === next) return;
    this.active = next;
    if (next) {
      this.wasVisible = true;
      this.resume();
    } else {
      this.map?.suspend();
      this.suspend();
    }
  };

  setDialog(open) {
    if (!open && dialogOwner !== this) return;
    dialogOwner = open ? this : undefined;
    for (const card of connected) card.checkActivity();
  }

  disconnectedCallback() {
    connected.delete(this);
    document.removeEventListener("visibilitychange", this.checkActivity);
    this.intersection?.disconnect();
    this.intersection = null;
    this.inView = this.active = false;
    this.release();
  }

  // Znovu použijeme modul i po přepnutí vozu. Výsledek importu nikdy
  // nemontuje původní data, vykreslí se jen aktuální stav viditelné karty.
  loadMap(slot) {
    if (this.mapLoading) return;
    this.mapLoading = true;
    const heat = this.kind === "heatmap";
    const module = heat ? import("./heat-layer.js") : import("./map.js");
    module.then(
      (exports) => {
        this.mapLoading = false;
        this.mapClass = heat ? exports.HeatMap : exports.TripMap;
        if (this.active && this.feed) this.render();
      },
      () => {
        this.mapLoading = false;
        if (!this.active || !slot.isConnected) return;
        const button = document.createElement("button");
        button.className = "retry";
        button.textContent = "Mapa se nenačetla. Zkusit znovu";
        button.onclick = () => this.loadMap(slot);
        slot.replaceChildren(button);
      },
    );
  }
}
