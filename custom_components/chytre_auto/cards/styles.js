import { OVER_LIMIT_COLOR } from "./measurements.js";

export const styles = `
.trip-tags, .edit-actions, .tag-options {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.header-tools {
  display: flex;
  gap: 6px;
  align-items: center;
}
.header-tools button, .replay-follow, .trip-tag, .chapter-row button, .trip-editor button {
  font: inherit;
  color: var(--ink);
  background: color-mix(in srgb, var(--ink) 7%, var(--panel));
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 6px 10px;
  cursor: pointer;
}
.header-tools button {
  gap: 5px;
  min-height: 36px;
  white-space: nowrap;
}
.header-tools button span {
  color: inherit;
}
.book-header > h2 {
  overflow-wrap: normal;
}
.header-tools .trip-date {
  flex: none;
  justify-content: center;
  width: 36px;
  padding: 0;
}
.header-tools .tag-filter-icon {
  display: none;
}
.header-tools .tag-picker {
  align-self: center;
}
.header-tools .tag-picker select {
  max-width: 135px;
  text-overflow: ellipsis;
}
@container (max-width: 500px) {
  .header-tools button {
    justify-content: center;
    width: 36px;
    padding: 0;
  }
  .header-tools button span {
    display: none;
  }
  .header-tools .tag-picker {
    flex: none;
  }
  .header-tools .tag-picker > .icon {
    display: none;
  }
  .header-tools .tag-filter-icon {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    font-size: 15px;
    border: 1px solid var(--line);
    border-radius: 8px;
    color: var(--ink);
  }
  .header-tools .tag-filter-icon .icon {
    position: static;
    transform: none;
  }
  .header-tools .tag-picker[data-filtered] .tag-filter-icon {
    color: var(--mint);
    border-color: var(--mint);
  }
  .header-tools .tag-picker select {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    padding: 0;
    border: 0;
    overflow: hidden;
    opacity: 0;
    cursor: pointer;
  }
  .header-tools .tag-picker:focus-within .tag-filter-icon {
    outline: 2px solid var(--mint);
  }
}
@container (max-width: 350px) {
  .header-tools {
    gap: 4px;
  }
  .book-header > h2 {
    font-size: 17px;
  }
}
.trip-editor button:disabled { opacity: .44; cursor: default; }
.tag-dot {
  display: inline-block;
  flex: none;
  width: 9px;
  height: 9px;
  margin-inline-end: 4px;
  border-radius: 50%;
  background: var(--tag-color, var(--mint));
}
.trip-tag[aria-pressed="true"] { border-color: var(--mint); }
.selected-trip { display: grid; gap: 5px; padding: 0 var(--pad) 12px; }
.selected-trip > span, .selected-trip small { color: var(--muted); font-size: var(--small); }
.row > span:first-child small { display: block; }
.chapter-list { display: grid; gap: 6px; padding: 0 var(--pad) var(--pad); }
.chapter-row { display: flex; gap: 6px; align-items: stretch; }
.chapter-row button:first-child {
  min-width: 0;
  flex: 1;
  text-align: left;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
}
.chapter-row small { display: block; color: var(--muted); }
.chapter-icon { color: var(--mint); }
.chapter-idle { color: #ffc85e; }
.chapter-pin { pointer-events: auto; cursor: pointer; }
.skip-pauses:not([hidden]) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--muted);
  font-size: var(--small);
  cursor: pointer;
}
.skip-pauses .icon { display: none; }
@container (max-width: 520px) {
  .content .skip-pauses span { display: none; }
  .content .skip-pauses .icon { display: block; }
}
@media (max-width: 520px) {
  .map-dialog .skip-pauses span { display: none; }
  .map-dialog .skip-pauses .icon { display: block; }
}
.trip-editor {
  box-sizing: border-box;
  width: min(94vw, 600px);
  max-height: 88vh;
  overflow: auto;
  padding: 18px;
  border: 1px solid var(--line);
  border-radius: 14px;
  color: var(--ink);
  background: var(--panel);
  font-size: var(--normal);
}
.book-editor {
  width: min(94vw, 740px);
  container-type: inline-size;
}
.trip-editor::backdrop { background: #000a; }
.trip-editor header { padding: 0 0 10px; }
.trip-editor section { border-top: 1px solid var(--line); padding: 10px 0; }
.trip-editor h3 { margin: 0 0 10px; overflow-wrap: anywhere; }
.trip-editor label { display: flex; gap: 6px; align-items: center; }
.edit-header {
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.edit-header .edit-actions {
  margin-inline-start: auto;
  justify-content: flex-end;
}
.edit-hidden-toggle {
  min-height: 34px;
  cursor: pointer;
}
.trip-editor input, .trip-editor select {
  font: inherit;
  color: inherit;
  min-width: 0;
  accent-color: var(--mint);
}
.trip-editor input:not([type="checkbox"]), .trip-editor select {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 5px;
}
.trip-editor input[type="color"] { width: 44px; padding: 2px; }
.edit-list { max-height: 28vh; overflow: auto; margin: 8px 0; }
.edit-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.edit-footer .edit-selection {
  margin-inline-start: auto;
  justify-content: flex-end;
}
.trip-editor nav button {
  width: auto;
}
.edit-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  padding: 5px 0;
  border-bottom: 1px solid var(--line);
}
.tag-options label, .tag-confirm p { overflow-wrap: anywhere; }
.tag-options input { flex: none; }
.tag-form {
  display: grid;
  grid-template-columns: minmax(0, 4fr) minmax(0, 5fr) auto auto;
  align-items: end;
  gap: 8px;
  margin-top: 10px;
}
.tag-form label { display: grid; min-width: 0; }
.tag-form label:has(select) { position: relative; }
.tag-form label:has(select)::after {
  content: "";
  position: absolute;
  right: 12px;
  bottom: 16px;
  width: 6px;
  height: 6px;
  border-right: 2px solid currentColor;
  border-bottom: 2px solid currentColor;
  transform: rotate(45deg);
  pointer-events: none;
}
.trip-editor .tag-form select {
  appearance: none;
  padding-right: 30px;
  text-overflow: ellipsis;
}
.tag-form select, .tag-form input { width: 100%; }
.tag-form select, .tag-form input, .tag-form button { min-height: 36px; }
.tag-form .edit-actions { justify-content: flex-end; }
@container (max-width: 620px) {
  .tag-form { grid-template-columns: minmax(0, 4fr) minmax(0, 5fr) auto; }
  .tag-form .edit-actions { grid-column: 1 / -1; }
}
@container (max-width: 360px) {
  .tag-form { grid-template-columns: minmax(0, 1fr) auto; }
  .tag-form label:first-child { grid-column: 1 / -1; }
  .tag-form button { padding-inline: 6px; }
}
.tag-confirm {
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
}
.tag-confirm p { margin: 0 0 8px; }
.tag-confirm [data-edit="delete_tag"] { color: var(--error-color, #ff7774); }
.edit-error { color: var(--error-color, #ff7774); }
.trip-date-dialog {
  width: min(94vw, 330px);
}
.trip-date-dialog .edit-actions {
  justify-content: flex-end;
  margin-top: 16px;
}

:host {
  display: block;
  min-width: 0;
  min-height: 0;
  height: 100%;
  container-type: inline-size;
  --panel: var(--ha-card-background, var(--card-background-color, #1a2228));
  --ink: var(--primary-text-color, #f5f8fa);
  --muted: var(--secondary-text-color, #bec9d0);
  --line: color-mix(in srgb, var(--ink) 19%, transparent);
  --mint: #38e6c6;
  --green: #55eda4;
  --pad: 16px;
  --small: 12px;
  --normal: 14px;
  font-family: var(--ha-font-family-body, Roboto, system-ui, sans-serif);
  font-variant-numeric: tabular-nums;
}
:host([hidden]) {
  display: none !important;
}
:host([light]) {
  --mint: #008976;
  --green: #168956;
}
* {
  box-sizing: border-box;
}
ha-card {
  display: block;
  height: 100%;
  color: var(--ink);
  background: var(--panel);
  border: 1px solid var(--ha-card-border-color, var(--line));
  border-radius: var(--ha-card-border-radius, 17px);
  overflow: auto;
  box-shadow: var(--ha-card-box-shadow, none);
  font-size: var(--normal);
  line-height: 1.35;
}
/* Dlouhé řady sloupců se posouvají uvnitř grafu, záhlaví a součet zůstanou na místě. */
ha-card:has(> .kilometry, > .spotreba) {
  overflow-x: hidden;
}
.content {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 12px var(--pad);
}
.content > * {
  flex-shrink: 0;
}
/* V automatické výšce nenecháme dosud neviděné karty sbalit
   do jediného řádku a tím předčasně spustit všechny mapy. */
.content:empty,
.content:has(> .loading) {
  min-height: var(--placeholder-height, 200px);
}
.rychlost {
  --placeholder-height: 255px;
}
.jizdy {
  --placeholder-height: 440px;
}
.spotreba,
.kilometry {
  --placeholder-height: 380px;
}
.content.zive:empty,
.heatmap:has(.heat-body:empty):has(.heat-status:is(:empty, [aria-busy="true"])) {
  min-height: 320px;
}
.map-slot {
  min-height: 124px;
  height: clamp(215px, 45cqw, 390px);
  flex-shrink: 1;
}
button,
select {
  font: inherit;
  color: inherit;
  line-height: 1.25;
  cursor: pointer;
  background: none;
  border: none;
  padding: 0;
}
button:disabled {
  opacity: 0.42;
  cursor: default;
}
button:focus-visible,
select:focus-visible,
.chart:focus-visible {
  outline: 2px solid var(--mint);
  outline-offset: -2px;
  border-radius: 6px;
}
button:not(:disabled):hover,
select:hover {
  background-color: color-mix(in srgb, var(--ink) 7%, transparent);
}
button,
.picker,
nav,
header,
footer,
.overview,
.stats,
.stat,
.where,
.legend,
.legend span,
.intro > div,
.intro button,
.row {
  display: flex;
  align-items: center;
}
header,
footer,
.overview,
.stats,
.legend {
  justify-content: space-between;
}
header {
  gap: 12px;
  align-items: flex-start;
}
h2,
b,
strong {
  color: var(--ink);
  font-weight: 680;
}
h2 {
  font-size: 22px;
  line-height: 1.14;
  letter-spacing: -0.03em;
  margin: 0 0 0.15em;
  overflow-wrap: anywhere;
}
header span,
.stat span,
footer span,
.note,
.empty {
  color: var(--muted);
}
header span {
  font-size: 13px;
}
.icon {
  width: 1.1em;
  height: 1.1em;
  flex: none;
}
.dot {
  display: inline-block;
  width: 0.76em;
  height: 0.76em;
  flex: none;
  background: var(--color);
  border-radius: 50%;
  margin-right: 0.63em;
}
nav {
  gap: 8px;
}
nav button,
.picker select,
.zoom button,
.retry {
  min-width: 36px;
  min-height: 36px;
  border: 1px solid color-mix(in srgb, var(--ink) 31%, transparent);
  border-radius: 10px;
  justify-content: center;
}
nav button,
.zoom button {
  width: 36px;
  height: 36px;
}
.picker {
  position: relative;
  font-size: 13px;
}
.picker select {
  appearance: none;
  min-height: 36px;
  padding: 0 2.3em 0 0.82em;
  background-color: var(--panel);
}
.picker .icon {
  position: absolute;
  right: 0.55em;
  pointer-events: none;
}
.overview {
  flex-grow: 1;
  padding-bottom: calc(var(--pad) * 0.5);
}
.intro {
  min-width: 0;
  flex: 1;
  align-self: flex-start;
  padding-top: 0.12em;
}
.intro h2 {
  font-size: 22px;
  margin-bottom: 0.4em;
}
.intro > div,
.intro button {
  font-size: 14px;
  text-align: left;
}
.intro button {
  gap: 0.47em;
  margin-top: 0.45em;
  max-width: 100%;
  border-radius: 5px;
}
.where span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gauge {
  width: min(53%, 192px);
  margin-right: 3%;
  max-height: 208px;
  overflow: visible;
}
.stats {
  border-top: 1px solid var(--line);
  padding: 0.9em 0 0.25em;
  margin-top: 0.1em;
}
.stat {
  gap: 0.6em;
  min-width: 0;
}
.stat + .stat {
  padding-left: 10px;
  border-left: 1px solid var(--line);
}
.stat .icon {
  width: 22px;
  height: 22px;
}
.stat span {
  font-size: var(--small);
}
.stat b {
  display: block;
  white-space: nowrap;
  font-size: 14px;
}
.stat b .drive-progress {
  display: flex;
  flex-wrap: wrap;
  column-gap: 0.6em;
  font-size: inherit;
  color: inherit;
  font-variant-numeric: tabular-nums;
}
.drive-progress span {
  font-size: inherit;
  color: inherit;
}
.chart {
  display: block;
  flex: 1 1 auto;
  width: 100%;
  height: clamp(150px, 30cqw, 280px);
  min-height: 86px;
  overflow: visible;
  cursor: crosshair;
  touch-action: pan-y;
  margin: 0.5em 0 0.75em;
  font-size: 12px;
  fill: var(--ink);
}
.chart:focus:not(:focus-visible) {
  outline: none;
}
footer {
  justify-content: space-around;
  gap: 0.45em;
  font-size: var(--small);
}
footer b {
  font-size: 1.13em;
  margin-left: 0.4em;
  white-space: nowrap;
}
.note,
.empty {
  font-size: var(--small);
  line-height: 1.4;
  text-align: center;
  padding: 8px 0;
}
.note:empty {
  display: none;
}
.empty {
  padding: 30px 12px;
}
.retry {
  margin: 10px auto 0;
  padding: 0 12px;
}
.summary-header {
  align-items: center;
}
.summary-header .header-tools {
  flex-wrap: wrap;
  justify-content: flex-end;
}
.summary-header h2 {
  overflow-wrap: normal;
}
.period-switch {
  display: flex;
  flex: none;
}
.header-tools .period-switch {
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: color-mix(in srgb, var(--ink) 5%, transparent);
}
.header-tools .period-switch button {
  justify-content: center;
  width: 25px;
  min-height: 30px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  font-weight: 650;
}
@container (max-width: 500px) {
  .summary-header .header-tools {
    gap: 4px;
  }
  .summary-header select[data-action="minimum"] {
    max-width: 100px;
    text-overflow: ellipsis;
  }
}
@container (max-width: 350px) {
  .summary-header {
    gap: 4px;
  }
  .summary-header h2 {
    font-size: 16px;
  }
  .summary-header .header-tools {
    gap: 3px;
  }
  .header-tools .period-switch button {
    width: 22px;
  }
  .summary-header select[data-action="minimum"] {
    padding-inline: 5px 15px;
    font-size: 11px;
  }
  .summary-header .picker:has([data-action="minimum"]) > .icon {
    right: 3px;
  }
}
.period-switch button:hover {
  background: color-mix(in srgb, var(--ink) 9%, transparent);
}
.period-switch button[aria-pressed=true] {
  background: var(--mint);
  color: #0c2626;
}
:host([light]) ha-card .period-switch button[aria-pressed=true] {
  color: white;
}
.period-nav {
  margin: 0.55em 0 0;
  align-items: center;
  justify-content: space-between;
  font-size: var(--small);
  text-align: center;
  gap: 5px;
}
.period-nav button {
  width: 36px;
  height: 36px;
}
.summary {
  margin-top: 2em;
  padding: 0.85em 0 0.1em;
  border-top: 1px solid var(--line);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.3em;
  font-size: var(--small);
  color: var(--muted);
}
.summary b {
  display: block;
  font-size: 1.65em;
  letter-spacing: -0.02em;
}
.summary small {
  font-size: 0.62em;
  font-weight: 550;
}
.totals {
  display: grid;
  text-align: right;
  gap: 0.24em;
}
.totals span:last-child {
  color: var(--ink);
  white-space: nowrap;
}
.columns {
  position: relative;
  flex: 1 1 auto;
  min-height: 64px;
  height: clamp(110px, 19cqw, 142px);
  margin: calc(var(--small) * 1.25) 0 1.4em calc(var(--small) * 2.65);
}
.kilometry .columns {
  margin-left: calc(var(--small) * 4.65);
}
.kilometry .scale span {
  text-indent: -4.4em;
}
.kilometry .bars button {
  min-width: clamp(43px, 10cqw, 74px);
}
.scale,
.bars {
  position: absolute;
  inset: 0;
}
.scale span {
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  background: var(--line);
  font-size: var(--small);
  text-indent: -2.45em;
  line-height: 0;
}
.bars {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: thin;
  margin: -1.35em 0 -1.6em;
  padding: 1.35em 0 1.6em;
}
.bars button {
  position: relative;
  align-items: flex-end;
  justify-content: center;
  min-width: clamp(36px, 8.6cqw, 64px);
  flex: 1;
  outline-offset: 0;
  border-radius: 4px;
}
.bars i {
  display: block;
  width: min(74%, 76px);
  background: linear-gradient(var(--mint), color-mix(in srgb, var(--mint) 60%, transparent));
  border-radius: 4px 4px 0 0;
  font-style: normal;
  min-height: 2px;
  position: relative;
}
.bars b,
.bars span {
  font-size: var(--small);
  white-space: nowrap;
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
}
.bars b {
  bottom: calc(100% + 4px);
}
.bars span {
  top: calc(100% + 6px);
  font-size: 11px;
}
.bars b.absent {
  bottom: 0;
  color: var(--muted);
}
.bars:has(button[aria-pressed=true]) button[aria-pressed=false] i {
  background: color-mix(in srgb, var(--mint) 40%, transparent);
}
.bars button[aria-pressed=true] span {
  color: var(--mint);
  font-weight: 700;
}
.bars button:hover i,
.bars button:focus i {
  background: var(--green);
}
.chosen {
  padding: 1em 0 0;
}
.book-filter {
  margin: 0 0 0.9em;
  padding: 0.45em 0.85em;
  border-radius: 12px;
  background: color-mix(in srgb, var(--mint) 10%, transparent);
  font-size: 12px;
  justify-content: space-between;
}
.book-filter,
.book-filter strong {
  display: flex;
  align-items: center;
  gap: 0.45em;
}
.book-filter strong .icon {
  color: var(--mint);
  width: 1.28em;
  height: 1.28em;
}
.book-filter button {
  min-height: 34px;
  border-radius: 7px;
  gap: 0.42em;
}
.book-filter [data-action=clear-period] {
  flex: none;
  color: var(--mint);
  font-weight: 600;
}
.jizdy header,
.zive header {
  align-items: center;
  padding-bottom: 0.7em;
}
.zive .where {
  gap: 0.4em;
  max-width: 45%;
  min-width: 0;
  min-height: 36px;
  padding: 0.35em 0.45em;
  border-radius: 8px;
  color: var(--mint);
}
.zive .where span {
  color: inherit;
}
.trip-fuel {
  display: grid;
  grid-template-columns: 1fr 1fr;
  margin-top: 0.85em;
  padding-top: 0.65em;
  border-top: 1px solid var(--line);
  font-size: var(--small);
  text-align: center;
  color: var(--muted);
}
.trip-fuel div + div {
  border-left: 1px solid var(--line);
}
.trip-fuel b {
  display: block;
  font-size: 1.24em;
  margin-top: 0.15em;
}
.live-speed {
  text-align: right;
}
.live-speed b {
  display: block;
  font-size: 1.26em;
  white-space: nowrap;
}
.map {
  position: relative;
  overflow: hidden;
  background: #192832;
  height: clamp(215px, 45cqw, 390px);
  margin: 0 calc(-1 * var(--pad));
  touch-action: none;
  cursor: grab;
  isolation: isolate;
  container: map-frame / size;
}
.content > .map,
.heat-body > .map {
  flex: 1 1 auto;
  min-height: 124px;
}
.jizdy > .map {
  flex-grow: 2;
}
.map:active {
  cursor: grabbing;
}
.zive .map,
.zive .map-slot,
.heatmap .map {
  height: clamp(250px, 65cqw, 500px);
}
.heat-body:has(.map):not([hidden]) {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 166px;
}
.heat-body > .heat-key {
  flex: none;
  margin-top: 10px;
}
.heat-layers {
  padding: 3px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--ink) 7%, transparent);
}
.heat-layers button {
  flex: 1;
  width: auto;
  border-radius: 9px;
  color: var(--muted);
  font-size: 13px;
  font-weight: 580;
}
.heatmap .heat-layers {
  margin: 0.6em 0 12px;
}
.heatmap .heat-layers[hidden] {
  display: none;
}
.heat-legend {
  font-size: var(--small);
  color: var(--muted);
}
.heat-ramp {
  height: 7px;
  border-radius: 12px;
}
.heat-labels {
  display: flex;
  justify-content: space-between;
  margin-top: 5px;
}
.heat-dialog .heat-layers {
  margin-bottom: 10px;
}
.heatmap .heat-status {
  min-height: 1em;
  margin-top: 0.6em;
}
.tiles,
.track,
.route {
  position: absolute;
  inset: 0;
  height: 100%;
  width: 100%;
  overflow: hidden;
  pointer-events: none;
}
.tiles {
  filter: invert(1) hue-rotate(209deg) saturate(0.53) brightness(1.18) contrast(0.95);
  opacity: 0.73;
}
:host([light]) .tiles {
  filter: saturate(0.67);
  opacity: 1;
}
.tiles img {
  position: absolute;
  top: 0;
  left: 0;
  max-width: none;
  width: 256.5px;
  height: 256.5px;
}
.map-tip {
  position: absolute;
  left: 0;
  top: 0;
  pointer-events: none;
  padding: 6px 11px;
  min-width: 88px;
  text-align: center;
  font-size: 13px;
  line-height: 1.3;
  color: #e2eaf1;
  background: #101a23f5;
  border: 1.5px solid var(--speed);
  border-radius: 10px;
  box-shadow: 0 2px 8px #0006;
  white-space: nowrap;
}
.map-tip b {
  display: block;
  color: var(--speed);
  font-size: 16px;
  font-weight: 720;
}
.zoom {
  position: absolute;
  right: 9px;
  bottom: 13px;
  font-size: 24px;
  color: white;
}
.zoom button {
  background: #121c24e8;
  margin-top: 3px;
  border-color: #53606b;
}
.zoom button:hover {
  background: #354653;
}
.map-toggle {
  position: absolute;
  z-index: 1;
  right: 9px;
  top: 10px;
  width: 36px;
  height: 36px;
  justify-content: center;
  color: white;
  background: #121c24e8;
  border: 1px solid #53606b;
  border-radius: 10px;
}
.map .map-toggle:hover {
  background: #354653;
}
@container map-frame (max-height: 171px) {
  .content .map .zoom {
    display: flex;
    gap: 4px;
    bottom: 17px;
  }
}
.map-dialog {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  height: 100dvh;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 0;
  border: none;
  overflow: hidden;
  overscroll-behavior: contain;
  color: white;
  background: #192832;
}
.map-dialog::backdrop {
  background: #192832;
}
.map-dialog .map {
  width: 100%;
  height: 100%;
  margin: 0;
  user-select: none;
  -webkit-user-select: none;
}
.map-dialog .map-toggle,
.map-dialog .zoom {
  right: calc(12px + env(safe-area-inset-right, 0px));
}
.map-dialog .map-toggle,
.trip-caption {
  top: calc(12px + env(safe-area-inset-top, 0px));
}
.map-dialog .map button {
  width: 44px;
  height: 44px;
}
.map-dialog .zoom {
  bottom: calc(128px + env(safe-area-inset-bottom, 0px));
}
.map-dialog:has(.map-key[hidden]) .zoom {
  bottom: calc(22px + env(safe-area-inset-bottom, 0px));
}
.replay:not([hidden]) {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  margin-top: 9px;
  color: var(--ink);
  font-size: 13px;
}
.replay .replay-play,
.replay .replay-follow,
.replay select {
  justify-content: center;
  min-height: 36px;
  min-width: 36px;
  padding: 0 7px;
  border: 1px solid var(--line);
  border-radius: 8px;
}
.replay .replay-follow {
  flex: none;
  width: 36px;
  height: 36px;
  padding: 0;
  color: var(--ink);
}
.replay .replay-follow[aria-pressed="true"]:not(:disabled) {
  color: var(--mint);
  border-color: var(--mint);
}
.replay .replay-follow .icon {
  width: 1.4em;
  height: 1.4em;
}
.replay .replay-time {
  flex: 1;
  min-width: 0;
  accent-color: var(--mint);
}
@media (max-width: 520px) {
  .map-dialog .replay {
    gap: 5px;
  }
}
.replay output {
  white-space: nowrap;
}
.map-dialog .replay {
  margin: 0 0 8px;
}
.map-dialog:has(.map-follow:not([hidden])) .zoom {
  bottom: calc(160px + env(safe-area-inset-bottom, 0px));
}
.map-dialog:has(.replay:not([hidden])) .zoom {
  bottom: calc(173px + env(safe-area-inset-bottom, 0px));
}
.map-follow:not([hidden]) {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  margin-top: 5px;
  color: var(--ink);
  font-size: 13px;
  cursor: pointer;
}
.map-follow input {
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: var(--mint);
}
.map-dialog .map-follow {
  margin: 0 0 6px;
}
.map-key {
  --hot: ${OVER_LIMIT_COLOR};
}
.speed-controls:not([hidden]),
.speed-controls label,
.speed-controls [role=group],
.limit-result,
.limit-result span {
  display: flex;
  align-items: center;
}
.speed-controls {
  font-size: 13px;
  gap: 0.5em;
  margin-top: 0.75em;
  color: var(--muted);
  flex-wrap: wrap;
}
.speed-controls label {
  gap: 0.44em;
  white-space: nowrap;
  margin-right: auto;
}
.speed-controls input,
.speed-controls button {
  color: var(--ink);
  height: 36px;
  min-width: 36px;
  background: color-mix(in srgb, currentColor 6%, transparent);
  border-radius: 9px;
  justify-content: center;
}
.speed-controls input {
  font: inherit;
  font-size: 16px;
  font-weight: 650;
  width: 3.35em;
  border: 1px solid var(--line);
  padding: 0;
  text-align: center;
  appearance: textfield;
  -moz-appearance: textfield;
}
.speed-controls input::-webkit-inner-spin-button,
.speed-controls input::-webkit-outer-spin-button {
  appearance: none;
  margin: 0;
}
.speed-controls input:focus {
  outline: 2px solid var(--mint);
  outline-offset: -2px;
}
.speed-controls input:invalid {
  outline: 2px solid var(--hot);
}
.speed-controls [role=group] {
  gap: 0.35em;
}
.speed-controls button {
  padding: 0 0.8em;
  font-weight: 600;
}
.speed-controls :disabled,
.replay :disabled {
  opacity: 0.45;
  cursor: default;
}
.speed-controls button[aria-pressed=true]:not(:disabled) {
  color: var(--mint);
  background: color-mix(in srgb,var(--mint) 16%, transparent);
  box-shadow: inset 0 0 0 1px var(--mint);
}
.speed-controls .speed-clear {
  padding: 0;
  background: transparent;
}
.speed-clear .icon {
  width: 1.4em;
  height: 1.4em;
}
.limit-result {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.35em;
  font-size: var(--small);
  line-height: 1.55;
  padding-top: 0.66em;
  color: var(--muted);
}
.limit-result span {
  color: var(--ink);
  font-weight: 650;
  gap: 0.55em;
}
.limit-result span::before {
  content: "";
  background: var(--hot);
  border-radius: 4px;
  height: 6px;
  width: 1.7em;
}
@container (max-width: 385px) {
  .speed-controls,
  .speed-controls label,
  .speed-controls [role=group] {
    gap: 3px;
  }
  .speed-controls input {
    width: 2.75em;
  }
  .speed-controls button {
    padding: 0 0.34em;
    min-width: 33px;
  }
}
.trip-caption,
.map-dialog .map-key {
  position: absolute;
  border-radius: 12px;
  background: #121c24ed;
  border: 1px solid #53606b;
  box-shadow: 0 2px 6px #0003;
  pointer-events: none;
}
.trip-caption {
  left: calc(12px + env(safe-area-inset-left, 0px));
  padding: 11px 14px;
  font-size: clamp(14px, 2.4vw, 17px);
  font-weight: 600;
  max-width: calc(100% - 88px);
}
.map-trip-heading {
  position: absolute;
  top: calc(12px + env(safe-area-inset-top, 0px));
  left: calc(12px + env(safe-area-inset-left, 0px));
  right: calc(68px + env(safe-area-inset-right, 0px));
  display: grid;
  justify-items: start;
  gap: 8px;
  pointer-events: none;
}
.map-trip-heading .trip-caption {
  position: static;
  max-width: 100%;
  box-sizing: border-box;
}
.map-chapters {
  pointer-events: auto;
  width: min(295px, 100%);
  box-sizing: border-box;
  color-scheme: dark;
  color: #f5f8fa;
  background: #121c24f5;
  border: 1px solid #53606b;
  border-radius: 12px;
  box-shadow: 0 2px 6px #0005;
  --ink: #f5f8fa;
  --muted: #bec9d0;
  --panel: #121c24;
  --line: #56636d;
}
.map-chapters summary {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 0 10px;
  font-size: 13px;
  font-weight: 650;
  cursor: pointer;
  list-style: none;
  border-radius: 11px;
}
.map-chapters summary::-webkit-details-marker {
  display: none;
}
.map-chapters summary > .icon:first-child {
  color: var(--mint);
}
.map-chapters[open] summary > .icon:last-child {
  transform: rotate(180deg);
}
.map-chapters .chapter-count {
  padding: 2px 6px;
  border-radius: 7px;
  color: var(--muted);
  background: #ffffff12;
  font-size: 11px;
}
.map-chapters .chapter-list {
  max-height: min(36dvh, 24rem);
  box-sizing: border-box;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 0 8px 8px;
}
.map-chapters:not([open]) .chapter-list {
  display: none;
}
.map-chapters .chapter-row button {
  min-height: 42px;
  font-size: 13px;
}
.map-chapters .chapter-row button:hover,
.map-chapters summary:hover {
  background: #ffffff14;
}
.map-chapters .chapter-row strong {
  overflow-wrap: anywhere;
}
.map-chapters :is(summary, button):focus-visible {
  outline: 2px solid var(--mint);
  outline-offset: -2px;
}
@media (max-width: 520px) {
  .map-chapters {
    width: min(255px, 100%);
  }
  .map-chapters .chapter-list {
    max-height: 24dvh;
  }
}
@media (max-height: 390px) {
  .map-chapters .chapter-list {
    max-height: max(52px, min(30dvh, calc(100dvh - 245px)));
  }
}
.map-dialog .map-key {
  pointer-events: auto;
  --ink: #f5f8fa;
  --muted: #d3dae0;
  --line: #56636d;
  --mint: #38e6c6;
  --small: 14px;
  left: 50%;
  bottom: calc(22px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  padding: 10px 12px;
  width: min(460px, calc(100% - 20px));
}
.map-dialog .speed-controls {
  margin: 0 0 10px;
}
.map-dialog .limit-result {
  padding: 0;
}
.map-dialog .map-key .legend {
  padding: 0;
  justify-content: center;
  gap: 12px;
  font-size: clamp(12px, 2.4vw, 16px);
}
.map-dialog .credit {
  bottom: env(safe-area-inset-bottom, 0px);
  left: env(safe-area-inset-left, 0px);
}
.map-dialog .tile-error {
  top: calc(70px + env(safe-area-inset-top, 0px));
  left: calc(12px + env(safe-area-inset-left, 0px));
}
@media (max-height: 390px) {
  .map-dialog .zoom,
  .map-dialog:has(.map-key[hidden]) .zoom,
  .map-dialog:has(.map-follow:not([hidden])) .zoom,
  .map-dialog:has(.replay:not([hidden])) .zoom {
    display: flex;
    gap: 4px;
    top: calc(60px + env(safe-area-inset-top, 0px));
    bottom: auto;
  }
}
.credit,
.tile-error {
  position: absolute;
  background: #13212cda;
  color: #eef8ff;
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 3px;
}
.credit {
  bottom: 0;
  left: 0;
  text-decoration: none;
}
.tile-error {
  top: 5px;
  left: 5px;
}
.legend {
  font-size: 12px;
  padding-top: 0.75em;
  gap: 5px;
  flex-wrap: wrap;
}
.spectrum {
  flex-wrap: nowrap;
  gap: 12px;
  color: var(--muted);
  font-size: 12px;
}
.map-dialog .map-key .spectrum {
  color: #e5ecf1;
}
.spectrum > div {
  flex: 1;
  margin: 0 0.9em 0 0.35em;
}
.spectrum > span {
  white-space: nowrap;
}
.spectrum i {
  position: relative;
  display: block;
  height: 7px;
  border-radius: 4px;
  box-shadow: inset 0 0 0 1px #0002;
}
.spectrum .spectrum-marker {
  position: absolute;
  top: 50%;
  width: 14px;
  height: 14px;
  transform: translate(-50%, -50%);
  border: 2px solid #fff;
  border-radius: 50%;
  box-shadow: 0 0 0 1px #0009;
  pointer-events: none;
}
.spectrum .spectrum-marker[hidden] {
  display: none;
}
.map-dialog .limit-result + .spectrum {
  margin-top: 8px;
}
.spectrum > div > div {
  position: relative;
  margin-top: 4px;
  height: 1.35em;
}
.spectrum > div > div span {
  position: absolute;
  transform: translateX(-50%);
}
.legend .dot {
  box-shadow: 0 0 0 1px var(--line);
}
.log {
  font-size: 13px;
  margin: 1.15em -6px 0;
}
.log:has(.labels) {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 80px;
}
.log:has(.period-nav) {
  min-height: 130px;
}
.log > :not(.entries) {
  flex-shrink: 0;
}
.row {
  display: grid;
  grid-template-columns: 2.45fr 1fr 1fr 1.32fr 0.95fr 0.8em;
  gap: 0.32em;
  min-height: 40px;
  width: 100%;
  text-align: left;
  padding: 0.43em 0.65em;
  line-height: 1.24;
}
.row > span:nth-child(2),
.row > span:nth-child(4),
.row > span:nth-child(5) {
  white-space: nowrap;
}
.date-break,
.rate-unit {
  display: none;
}
.row small {
  font-size: 0.89em;
}
.row .icon {
  width: 0.9em;
}
.live-status {
  color: var(--green);
  font-weight: 650;
}
.live-status .dot {
  --color: var(--green);
  width: 0.6em;
  height: 0.6em;
  margin-right: 0.35em;
}
.trip-live {
  min-height: 48px;
}
.trip-live > span:first-child small {
  display: block;
  color: var(--muted);
  margin-top: 0.15em;
}
.entries {
  flex: 1 1 auto;
  min-height: 40px;
  max-height: 400px;
  overflow: auto;
  scrollbar-width: thin;
}
.row + .row,
.entries > * + .trip-record {
  border-top: 1px solid var(--line);
}
.trip-record:has(.row[aria-pressed="true"]) {
  background: color-mix(in srgb, var(--mint) 23%, transparent);
  border-radius: 0.5em;
  border-color: transparent;
}
.trip-record .row[aria-pressed="true"] {
  background: transparent;
}
.trip-tag-label {
  display: none;
}
.trip-record .trip-tags {
  padding: 0 0.65em 0.45em;
  gap: 5px;
}
@supports (grid-template-columns: subgrid) {
  @container (min-width: 650px) {
    .log:has(.trip-tags) {
      --trip-columns: minmax(0, 1.65fr) minmax(0, 1.35fr) minmax(70px, 0.8fr)
        minmax(75px, 0.85fr) minmax(103px, 1.12fr) minmax(60px, 0.75fr) 0.8em;
    }
    .log:has(.trip-tags) .row {
      grid-template-columns: var(--trip-columns);
    }
    .log:has(.trip-tags) .trip-tag-label {
      display: block;
    }
    .log:has(.trip-tags) .row:not(.labels) > :nth-child(2) {
      grid-column: 3;
    }
    .log:has(.trip-tags) .trip-record {
      display: grid;
      grid-template-columns: var(--trip-columns);
      column-gap: 0.32em;
      padding-inline: 0.65em;
    }
    .log:has(.trip-tags) .trip-record .row {
      grid-area: 1 / 1 / 2 / -1;
      grid-template-columns: subgrid;
      padding-inline: 0;
    }
    .log:has(.trip-tags) .trip-tags {
      grid-area: 1 / 2;
      z-index: 1;
      align-self: center;
      padding: 0.24em 0;
      pointer-events: none;
    }
    .log:has(.trip-tags) .trip-tag {
      pointer-events: auto;
      max-width: 100%;
      min-width: 0;
    }
  }
}
.trip-record .trip-tag {
  gap: 3px;
  min-height: 25px;
  padding: 2px 6px;
  font-size: 0.9em;
  overflow-wrap: anywhere;
}
.row[aria-pressed="true"] {
  background: color-mix(in srgb, var(--mint) 23%, transparent);
  border-radius: 0.5em;
  border-color: transparent;
  font-weight: 600;
}
.labels {
  color: var(--muted);
}
@container (max-width:520px) {
  .stat + .stat {
    padding-left: 8px;
  }
  .stat {
    gap: 0.35em;
  }
  .row small,
  .rate-title,
  .row .icon {
    display: none;
  }
  .date-break {
    display: block;
  }
  .rate-unit {
    display: inline;
  }
  .row {
    grid-template-columns: minmax(0, 1.72fr) 1fr 0.92fr 1.04fr 0.94fr;
    padding: 0.6em 0.38em;
  }
  .legend .dot {
    margin-right: 0.35em;
  }
  .bars {
    gap: 1px;
  }
}
@container (max-width:380px) {
  .stat .icon {
    display: none;
  }
  .gauge {
    margin-right: 0;
  }
  .row {
    font-size: 11.5px;
  }
  .row.labels {
    font-size: 11px;
  }
  footer b {
    display: block;
    margin-left: 0;
  }
  .bars button {
    min-width: 31px;
  }
}
`;
