"""Poloha vozidla a čtení historie na vyžádání."""

from math import isfinite

from homeassistant.components.device_tracker import (
    TrackerEntity,
    TrackerEntityDescription,
)
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

from .api import InvalidAuth, MojioError
from .archive import counters
from .data import (
    timestamp,
    trip_details,
)
from .entity import CarEntity, setup_entities
from .trip_store import ACTIVITIES, period_bounds

PARALLEL_UPDATES = 0


async def async_setup_entry(hass, entry, async_add_entities):
    setup_entities(
        entry,
        async_add_entities,
        CarTracker,
        (TrackerEntityDescription(key="location", icon="mdi:car"),),
    )


class CarTracker(CarEntity, TrackerEntity):
    _attr_entity_category = None

    @property
    def latitude(self):
        return self.values.get("latitude")

    @property
    def longitude(self):
        return self.values.get("longitude")

    @property
    def location_accuracy(self):
        return self.values.get("accuracy") or 0

    @property
    def extra_state_attributes(self):
        when = self.values.get("position_time")
        measured = self.values.get("speed_time")
        heading_time = self.values.get("heading_time")
        # Každý čítač má vlastní čas měření. Při obnově nespojovat uloženou
        # hodnotu s jiným časem ani nepoužívat čas záznamu GPS.
        car = self.coordinator.data.get(self.car_id)
        vehicle = car.vehicle if car else {}
        totals = counters(vehicle)
        for key in ("fuel_time", "odometer_time"):
            if totals[key]:
                totals[key] = totals[key].isoformat()
        return {
            "position_time": when.isoformat() if when else None,
            "heading": self.values.get("heading"),
            "heading_time": heading_time.isoformat() if heading_time else None,
            "speed_kmh": self.values.get("speed"),
            "speed_time": measured.isoformat() if measured else None,
            **totals,
        }

    def _check_account(self) -> None:
        if not self.coordinator.ready.is_set() or not self.available:
            raise HomeAssistantError("Vyčkejte na ověření účtu a načtení vozidel z Mojio.")

    async def _read(self, method, *args):
        if not self.available:
            raise HomeAssistantError("Vozidlo není dostupné.")
        archive = self.coordinator.archive
        result = await archive.read(method, self.car_id, *args)
        if not self.available:
            raise HomeAssistantError("Vozidlo není dostupné.")
        result["online"] = self.coordinator.rest_available
        result.update(
            archive.status(ACTIVITIES if method == archive.store.activities else self.car_id)
        )
        return result

    async def async_get_consumption(self, limit, offset, period, min_km, tag=None):
        return await self._read(
            self.coordinator.archive.store.consumption,
            dt_util.now(),
            period,
            limit,
            offset,
            min_km,
            tag,
        )

    async def async_get_distance(self, limit, offset, period, tag=None):
        return await self._read(
            self.coordinator.archive.store.distance, dt_util.now(), period, limit, offset, tag
        )

    async def async_edit_trips(
        self,
        operation,
        target=None,
        trips=(),
        name=None,
        color=None,
        tags=(),
        after=None,
        remove_tags=(),
    ):
        if not self.available:
            raise HomeAssistantError("Vozidlo není dostupné.")
        return await self.coordinator.archive.edit_book(
            self.car_id, operation, target, trips, name, color, tags, after, remove_tags
        )

    async def async_update_heatmap(self):
        if not self.available:
            raise HomeAssistantError("Vozidlo není dostupné.")
        self.coordinator.archive.start_heatmap(self.car_id, dt_util.now())

    async def async_reset_heatmap(self):
        if not self.available:
            raise HomeAssistantError("Vozidlo není dostupné.")
        await self.coordinator.archive.reset_heatmap(self.car_id)

    async def async_get_heatmap(self, days, known_key, viewport, zoom, layer):
        if viewport is not None and (
            not all(isfinite(value) for value in viewport)
            or viewport[0] >= viewport[2]
            or viewport[1] >= viewport[3]
        ):
            raise HomeAssistantError("Rozsah heatmapy není platný.")
        if not self.available:
            raise HomeAssistantError("Vozidlo není dostupné.")
        return await self.coordinator.archive.read_heatmap(
            self.car_id, dt_util.now(), days, known_key, viewport, zoom, layer
        )

    async def async_resync_trips(self, period):
        self._check_account()
        try:
            bounds = period_bounds(period, dt_util.now().tzinfo)
        except ValueError, OverflowError:
            raise HomeAssistantError(
                "Zadejte den ve formátu RRRR-MM-DD nebo měsíc ve formátu RRRR-MM."
            ) from None
        await self.coordinator.archive.resync(self.car_id, bounds)

    async def async_get_trip_history(
        self,
        trip_start,
        live=False,
        trip_id=None,
        include_polyline=False,
        since=None,
        include_chapters=False,
    ):
        when = timestamp(trip_start)
        if not when:
            raise HomeAssistantError("Zadejte čas zahájení jízdy včetně časového pásma.")
        after = timestamp(since)
        if since is not None and (not live or after is None):
            raise HomeAssistantError(
                "Čas doplnění zadejte včetně časového pásma pouze pro živou jízdu."
            )
        await self.coordinator.archive.flush()
        return await self._read(
            self.coordinator.archive.store.history,
            when,
            live,
            trip_id,
            include_polyline,
            after,
            include_chapters,
        )

    async def async_get_trips(
        self,
        limit,
        include_route,
        include_polyline=False,
        completed_only=False,
        offset=0,
        period=None,
        consumption_min_km=None,
        min_km=None,
        known_key=None,
        view="visible",
        tag=None,
        focus_trip=None,
        focus_date=None,
    ):
        zone = dt_util.now().tzinfo
        try:
            bounds = period_bounds(period, zone) if period is not None else None
        except ValueError, OverflowError:
            raise HomeAssistantError(
                "Zadejte den ve formátu RRRR-MM-DD nebo měsíc ve formátu RRRR-MM."
            ) from None
        before = None
        if focus_date is not None:
            try:
                if len(focus_date) != 10:
                    raise ValueError
                _, before = period_bounds(focus_date, zone)
            except ValueError, OverflowError:
                raise HomeAssistantError("Zadejte datum jízdy ve formátu RRRR-MM-DD.") from None
        car = self.coordinator.data.get(self.car_id)
        current = car.vehicle.get("CurrentTrip") if car else None
        local = (
            completed_only
            or view != "visible"
            or focus_trip is not None
            or before is not None
            or tag is not None
            or bounds is not None
            or consumption_min_km is not None
            or min_km is not None
            or offset
            or not self.coordinator.rest_available
            or not car
            or car.expire_motion().values.get("driving") is not True
        )
        if not local:
            self._check_account()
            try:
                trips = await self.coordinator.recent_trips(self.car_id, limit)
                self._check_account()
                self.coordinator.archive.live_result(self.car_id, True)
            except InvalidAuth:
                self.coordinator.config_entry.async_start_reauth(self.hass)
                raise HomeAssistantError("Obnovte přihlášení k Mojio.") from None
            except MojioError:
                local = True
                self.coordinator.archive.live_result(self.car_id, False)
        if local:
            archive = self.coordinator.archive
            query = (
                limit,
                offset,
                include_route,
                include_polyline,
                bounds,
                consumption_min_km,
                min_km,
                view,
                tag,
                focus_trip,
                before,
            )
            revision = archive.revision(self.car_id)
            key = f"{revision}/{query}"
            if completed_only and known_key == key:
                return {**await self._read(archive.store.status), "key": key, "unchanged": True}
            result = await self._read(
                archive.store.trips,
                *query,
            )
            result["key"] = key
            # Souběžný zápis mohl změnit jízdu mezi čtením SQLite a návratem
            # do smyčky HA. Starší stránce nesmíme přiřadit klíč nové trasy.
            if (
                completed_only
                and not include_route
                and not include_polyline
                and revision == archive.revision(self.car_id)
            ):
                archive.mark_details(self.car_id, result["trips"])
            return result
        if isinstance(current, dict):
            current = current.get("Id")
        records = []
        archive = self.coordinator.archive
        excluded = await archive.read(archive.store.excluded, self.car_id)
        for trip in trips:
            if trip.get("Deleted") or trip.get("Id") in excluded:
                continue
            record = trip_details(trip, include_route, include_polyline=include_polyline)
            record["trip_id"] = trip.get("Id")
            if current and current == trip.get("Id") and not record["completed"]:
                record["active"] = True
            records.append(record)
        return {"trips": records}

    async def async_get_activities(self, limit, offset=0):
        return await self._read(self.coordinator.archive.store.activities, limit, offset)
