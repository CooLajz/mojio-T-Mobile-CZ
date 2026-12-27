import { bookAction } from "./feed.js";
import { escape } from "./views.js";

export function openTripEditor(card, { chapter } = {}) {
  const feed = card.feed;
  const dialog = document.createElement("dialog");
  dialog.className = chapter ? "trip-editor" : "trip-editor book-editor";
  const heading = chapter ? "Název zastávky" : "Upravit knihu jízd";
  dialog.setAttribute("aria-label", heading);
  const trip = feed.current?.active ? null : feed.current;
  const journey = trip?.journey_name ? trip : null;
  let tags = feed.tags ?? [];
  const selectedIds = journey
    ? journey.visible_part_ids ?? journey.parts ?? []
    : trip ? [trip.trip_id] : [];
  const checked = new Set(selectedIds);
  const focusTrip = selectedIds.at(-1);
  const hiddenParts = journey?.parts?.filter((id) => !checked.has(id)) ?? [];
  const taggedTrips = new Map(trip ? [[trip.trip_id, trip.own_tag_ids ?? trip.tag_ids ?? []]] : []);
  const tagChanges = new Map();
  let tagScope = journey ? "journey" : "parts";
  let mode = chapter ? "pause" : "edit";
  let offset = 0, page, busy = false, error = "";
  let name = journey?.journey_name ?? "";
  let tagName = "", tagColor = "#38e6c6", tagId = "", confirmDelete = false;
  const action = (service, data) => bookAction(card.hass, card.entity, service, data);
  const title = (row) => {
    const when = card.fmt.periodWithYear({
      start: Date.parse(row.trip_start), end: Date.parse(row.trip_end),
    });
    return row.journey_name ? row.journey_name + " · " + when : when;
  };
  const button = (operation, title, extra = "") =>
    `<button type="button" data-edit="${operation}" ${extra}>${title}</button>`;

  function readPage(offset, focus = null) {
    const tag = mode === "edit" ? feed.tag : null;
    return action("get_trips", {
      view: mode === "hidden" ? "hidden" : "parts", limit: 20, offset,
      completed_only: true, ...(focus ? { focus_trip: focus } : {}), ...(tag ? { tag } : {}),
    });
  }

  async function load(next = 0, focus = null) {
    await run(async () => {
      page = await readPage(next, focus);
      offset = page.offset ?? next;
      tags = page.tags ?? [];
    });
    if (focus && dialog.open) {
      const row = [...dialog.querySelectorAll("input[data-trip]")]
        .find((input) => input.dataset.trip === focus);
      row?.focus({ preventScroll: true });
      const entry = row?.closest(".edit-row");
      const list = entry?.closest(".edit-list");
      if (journey && list) {
        list.scrollTop += entry.getBoundingClientRect().top - list.getBoundingClientRect().top;
      } else {
        entry?.scrollIntoView({ block: "nearest" });
      }
    }
  }

  async function showHidden(enabled) {
    mode = enabled ? "hidden" : "edit";
    page = null;
    offset = 0;
    error = "";
    confirmDelete = false;
    render();
    await load(0, enabled ? null : focusTrip);
    dialog.querySelector('[data-field="hidden"]')?.focus({ preventScroll: true });
  }

  async function run(work) {
    if (busy) return;
    busy = true;
    error = "";
    dialog.setAttribute("aria-busy", "true");
    for (const element of dialog.querySelectorAll("button,input,select")) element.disabled = true;
    try {
      await work();
    } catch (problem) {
      error = problem?.message || "Úpravu knihy jízd se nepodařilo provést.";
    } finally {
      busy = false;
      dialog.removeAttribute("aria-busy");
      if (dialog.open) render();
    }
  }

  async function mutate(operation, fields = {}, refresh = false) {
    await run(async () => {
      const result = await action("edit_trips", { operation, ...fields });
      if (operation === "delete_tag" && feed.tag === fields.target) feed.setTag(undefined);
      else feed.refreshAfterEdit(operation === "join" || operation === "edit_journey" ? result.id : trip?.trip_id);
      if (operation === "save_tag") {
        tags = result.tags;
        if (!fields.target) tagChanges.set(result.id, true);
        tagId = tagName = "";
      } else if (refresh) {
        page = await readPage(offset);
        if (!page.trips.length && offset) {
          offset -= 20;
          page = await readPage(offset);
        }
      } else {
        dialog.close();
      }
    });
  }

  function selectionCount() {
    const onPage = page?.trips.filter((trip) => checked.has(trip.trip_id)).length ?? checked.size;
    const elsewhere = checked.size - onPage;
    return "Vybráno " + checked.size + (elsewhere > 0 ? " · " + elsewhere + " mimo stránku" : "");
  }

  function canJoin() {
    return checked.size > 0 && checked.size + hiddenParts.length >= 2;
  }

  function tagTargets() {
    return tagScope === "journey" ? [journey.trip_id] : [...checked];
  }

  function syncTagControls() {
    const targets = tagTargets();
    for (const input of dialog.querySelectorAll("input[data-label]")) {
      const tag = input.dataset.label;
      const assigned = targets.filter((id) => taggedTrips.get(id)?.includes(tag)).length;
      input.checked = tagChanges.get(tag) ?? (assigned > 0 && assigned === targets.length);
      input.indeterminate = !tagChanges.has(tag) && assigned > 0 && assigned < targets.length;
      input.disabled = !targets.length;
    }
    const save = dialog.querySelector('[data-edit="labels"]');
    if (!save) return;
    save.disabled = !targets.length || !tagChanges.size;
    save.textContent = tagScope === "journey" ? "Uložit štítky spojené jízdy" :
      targets.length > 1 ? "Uložit štítky vybraným jízdám" : "Uložit štítky jízdy";
  }

  function tagFields() {
    return `<section><h3>Štítky</h3>
      ${journey && tags.length ? `<label>Přiřadit štítky<select data-field="tagScope">
        <option value="journey" ${tagScope === "journey" ? "selected" : ""}>Spojené jízdě</option>
        <option value="parts" ${tagScope === "parts" ? "selected" : ""}>Vybraným částem</option>
      </select></label>` : ""}
      ${tags.length ? `<div class="tag-options">${tags.map((tag) =>
        `<label><input type="checkbox" data-label="${escape(tag.id)}">
          <span class="tag-dot" style="--tag-color:${escape(tag.color)}"></span>${escape(tag.name)}</label>`,
      ).join("")}</div>${button("labels", "Uložit štítky", "disabled")}` : ""}
      <div class="tag-form">
        <label>Štítek<select data-field="tagId"><option value="">Nový štítek</option>
          ${tags.map((tag) => `<option value="${escape(tag.id)}" ${tagId === tag.id ? "selected" : ""}>${escape(tag.name)}</option>`).join("")}</select></label>
        <label>Název<input data-field="tagName" maxlength="80" value="${escape(tagName)}"></label>
        <label>Barva<input data-field="tagColor" type="color" value="${escape(tagColor)}"></label>
        <div class="edit-actions">
          ${button("save_tag", tagId ? "Uložit změny štítku" : "Uložit štítek")}
          ${tagId ? button("ask_delete_tag", "Smazat štítek") : ""}
        </div>
      </div>
      ${confirmDelete ? `<div class="tag-confirm" role="group" aria-label="Potvrzení smazání štítku">
        <p>Smazat štítek <strong>${escape(tags.find((tag) => tag.id === tagId)?.name)}</strong>?
          Odebere se ze všech jízd tohoto účtu.</p>
        <div class="edit-actions">${button("cancel_delete_tag", "Zrušit")}
          ${button("delete_tag", "Smazat ze všech jízd")}</div>
      </div>` : ""}</section>`;
  }

  function rows() {
    if (!page) return `<p>${error ? button("retry", "Zkusit znovu") : "Načítání jízd…"}</p>`;
    const entries = page.trips.map((row) => {
      const label = escape(title(row));
      const distance = Number.isFinite(row.trip_distance)
        ? row.trip_distance.toLocaleString("cs-CZ", { maximumFractionDigits: 2 }) + " km"
        : "—";
      const id = escape(row.trip_id);
      if (mode === "hidden") return `<div class="edit-row"><span>${label} · ${distance}</span>
        ${button("restore", "Zviditelnit", `data-id="${id}"`)}</div>`;
      taggedTrips.set(row.trip_id, row.tag_ids ?? []);
      const member = row.journey_id;
      const available = !member || member === journey?.trip_id;
      return `<div class="edit-row"><label><input type="checkbox" data-trip="${id}"
          ${checked.has(row.trip_id) ? "checked" : ""} ${available ? "" : "disabled"}>
        <span>${label} · ${distance}${available ? "" : " · spojená"}</span></label></div>`;
    }).join("");
    const empty = mode === "hidden" ? "Žádné skryté jízdy." : "Žádné jízdy k zobrazení.";
    return `<div class="edit-list">${entries || `<p>${empty}</p>`}</div>`;
  }

  function pagination() {
    return page && (offset || page.more) ? `<nav class="edit-actions" aria-label="Stránky jízd">
      ${button("newer", "Novější", offset ? "" : "disabled")}
      ${button("older", "Starší", page.more ? "" : "disabled")}</nav>` : "";
  }

  function render() {
    const current = dialog.getRootNode().activeElement;
    const focus = current?.dataset.edit;
    const scroll = dialog.querySelector(".edit-list")?.scrollTop ?? 0;
    dialog.innerHTML = `<header class="edit-header"><h2>${heading}</h2>
      <div class="edit-actions">
        ${mode !== "pause" ? `<label class="edit-hidden-toggle"><input data-field="hidden" type="checkbox"
          ${mode === "hidden" ? "checked" : ""}>Zobrazit skryté</label>` : ""}
        ${button("close", "Zavřít")}
      </div></header>
      ${error ? `<p class="edit-error" role="alert">${escape(error)}</p>` : ""}
      ${mode === "pause"
        ? `<label>Název zastávky<input data-field="name" maxlength="80" value="${escape(name)}" autofocus></label>
           <div class="edit-actions">${button("name_pause", "Uložit")}</div>`
        : mode === "hidden" ? rows() + pagination() : `
        ${journey ? `<section><h3>${escape(title(journey))}</h3>
          <div class="edit-actions">${button("hide_journey", "Skrýt celou spojenou jízdu")}
            ${button("unjoin", "Rozpojit jízdu")}</div></section>` : ""}
        <section><h3>${journey ? "Části spojené jízdy" : "Spojit jízdy"}</h3>
          <label>Název cesty<input data-field="name" maxlength="80" value="${escape(name)}"></label>
          ${rows()}
          <div class="edit-footer">${pagination()}
            <div class="edit-actions edit-selection"><span class="selected-count">${selectionCount()}</span>
              ${button("hide", "Skrýt vybrané", checked.size ? "" : "disabled")}
              ${button("join", journey ? "Uložit spojenou jízdu" : "Spojit vybrané jízdy", canJoin() ? "" : "disabled")}</div>
          </div>
        </section>${tagFields()}`}`;
    const list = dialog.querySelector(".edit-list");
    if (list) list.scrollTop = scroll;
    if (mode === "edit") syncTagControls();
    if (focus) dialog.querySelector(`[data-edit="${focus}"]`)?.focus({ preventScroll: true });
  }

  dialog.addEventListener("input", (event) => {
    const input = event.target;
    const { field } = input.dataset;
    if (field === "hidden") {
      showHidden(input.checked);
      return;
    }
    if (field === "name") name = input.value;
    if (field === "tagName") tagName = input.value;
    if (field === "tagColor") tagColor = input.value;
    if (field === "tagId") {
      tagId = input.value;
      const tag = tags.find(({ id }) => id === tagId);
      tagName = tag?.name ?? "";
      tagColor = tag?.color ?? "#38e6c6";
      confirmDelete = false;
      render();
      dialog.querySelector('[data-field="tagId"]')?.focus({ preventScroll: true });
    }
    if (field === "tagScope") {
      tagScope = input.value;
      tagChanges.clear();
      syncTagControls();
    }
    if (input.dataset.label) {
      tagChanges.set(input.dataset.label, input.checked);
      syncTagControls();
    }
    if (input.dataset.trip) {
      if (input.checked) checked.add(input.dataset.trip);
      else checked.delete(input.dataset.trip);
      dialog.querySelector(".selected-count").textContent = selectionCount();
      dialog.querySelector('[data-edit="hide"]').disabled = !checked.size;
      dialog.querySelector('[data-edit="join"]').disabled = !canJoin();
      syncTagControls();
    }
  });

  dialog.addEventListener("click", (event) => {
    const { edit, id } = event.target.closest("button")?.dataset ?? {};
    if (edit === "close") dialog.close();
    if (edit === "retry") load(offset, mode === "edit" ? focusTrip : null);
    if (edit === "older" || edit === "newer") load(offset + (edit === "older" ? 20 : -20));
    if (edit === "join") mutate(journey ? "edit_journey" : "join", {
      ...(journey ? { target: journey.trip_id } : {}), name, trips: [...checked, ...hiddenParts],
    });
    if (edit === "hide") mutate("hide", { trips: [...checked] });
    if (edit === "hide_journey") mutate("hide", { target: journey.trip_id });
    if (edit === "restore") mutate("restore", { target: id }, true);
    if (edit === "unjoin") mutate("unjoin", { target: trip.trip_id });
    if (edit === "save_tag") mutate(edit, { name: tagName, color: tagColor, ...(tagId ? { target: tagId } : {}) });
    if (edit === "ask_delete_tag" || edit === "cancel_delete_tag") {
      confirmDelete = edit === "ask_delete_tag";
      render();
      dialog.querySelector(`[data-edit="${confirmDelete ? "cancel_delete_tag" : "ask_delete_tag"}"]`)
        ?.focus({ preventScroll: true });
    }
    if (edit === "delete_tag" && confirmDelete && tagId) mutate(edit, { target: tagId });
    if (edit === "labels") mutate("apply_tags", {
      trips: tagTargets(),
      tags: [...tagChanges.keys()].filter((tag) => tagChanges.get(tag)),
      remove_tags: [...tagChanges.keys()].filter((tag) => !tagChanges.get(tag)),
    });
    if (edit === "name_pause") mutate(edit, { target: trip.trip_id, after: chapter.after, name });
  });

  if (chapter) name = chapter.name ?? "";
  const trigger = card.shadowRoot.activeElement;
  dialog.addEventListener("close", () => {
    dialog.remove();
    trigger?.focus({ preventScroll: true });
  }, { once: true });
  card.shadowRoot.append(dialog);
  render();
  dialog.showModal();
  if (!chapter) load(0, focusTrip);
}
