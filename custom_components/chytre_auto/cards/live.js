import { related } from "./feed.js";
import { LiveTrack, liveTrack } from "./live-track.js";
import { gpsPoint } from "./measurements.js";
import { speed, vehicleName, zoneButton, fuelSummary } from "./views.js";

export function syncDrive(card, driving, average, force, previous) {
  const { hass, entity, feed } = card;
  const render = () => (card.requestRender ?? card.render).call(card);
  if (!(feed instanceof LiveTrack) || feed.driveSince !== driving.last_changed) {
    if (feed instanceof LiveTrack) feed.detach(card);
    card.feed = liveTrack(hass, entity, driving, card, render, previous);
  }
  const track = card.feed;
  const before = track.revision;
  track.sync(hass, average);
  if (track.revision === before && (force || track !== feed)) render();
}

export function updateLive(card, force = false) {
  const { hass, entity, feed } = card;
  const { driving, parked, virtual_consumption } = related(hass, entity, [
    "driving",
    "parked",
    "virtual_consumption",
  ]);
  if (driving?.state === "on") {
    syncDrive(card, driving, Number(virtual_consumption?.state), force, feed?.tracker);
    return;
  }

  // Zápis do historie i odpověď Mojio mohou dorazit až po zaparkování.
  // Odpojením sledování zneplatníme staré odpovědi a zastavíme opakované pokusy.
  if (feed instanceof LiveTrack) feed.detach(card);
  const tracker = hass.states[entity];
  const isParked = parked?.state === "on";
  const status = isParked
    ? "Zaparkováno"
    : driving?.state === "off"
      ? "Stojí"
      : "Poslední známá poloha";
  const name = vehicleName(hass, entity, card.config);
  const point = gpsPoint(tracker.attributes);
  const old = feed?.positionOnly && feed.route[0];
  const unchanged = point && old && old[0] === point[0] && old[1] === point[1];
  if (
    !force &&
    feed?.positionOnly &&
    feed.status === status &&
    feed.name === name &&
    feed.tracker.state === tracker.state &&
    (unchanged || (!point && !old))
  ) {
    feed.tracker = tracker;
    return;
  }
  card.feed = {
    positionOnly: true,
    tracker,
    name,
    status,
    isParked,
    route: unchanged ? feed.route : point ? [point] : [],
  };
  card.render();
}

export function liveView(card) {
  const { feed, fmt, hass, entity, config } = card;
  if (feed.positionOnly) {
    const color = feed.isParked ? "var(--green)" : "var(--muted)";
    return (
      `<header><div><h2>${feed.name}</h2>
      <span><i class="dot" style="--color:${color}"></i>${feed.status}</span></div>
      ${feed.route.length ? zoneButton(feed.tracker) : ""}</header>` +
      (feed.route.length
        ? '<div class="map-slot"></div>'
        : '<div class="empty">Poloha vozu není dostupná.</div>')
    );
  }
  const start = Number.isFinite(feed.start) ? "od " + fmt.time(feed.start) : "";
  const time = feed.lastTime ? "GPS " + fmt.seconds(feed.lastTime) : "";
  return (
    `<header><div><h2>${vehicleName(hass, entity, config)}</h2>
    <span><i class="dot" style="--color:var(--green)"></i>Živá jízda ${start}</span></div>
    <div class="live-speed"><b>${speed(feed.v)}</b><span>${time}</span></div></header>` +
    (feed.route.length
      ? '<div class="map-slot"></div>'
      : '<div class="empty">Čeká se na polohu z této jízdy…</div>') +
    fuelSummary(feed.fuel) +
    (feed.remoteError && !feed.busy
      ? '<div class="note">Údaje jízdy z Mojio se nepodařilo doplnit. Zobrazují se poslední dostupná měření.</div>'
      : "") +
    ((feed.partial || feed.historyError) && !feed.busy
      ? '<div class="note">Začátek trasy nemusí být v místním archivu úplný.</div>'
      : "")
  );
}
