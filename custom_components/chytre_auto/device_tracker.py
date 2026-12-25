"""Poloha vozidla a čtení historie na vyžádání."""

from homeassistant.components.device_tracker import (
    TrackerEntity,
    TrackerEntityDescription,
)
from homeassistant.exceptions import HomeAssistantError

from .api import MojioError
from .data import activities_by_car, activity_values, trip_details
from .entity import CarEntity, setup_entities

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
        return {
            "position_time": when.isoformat() if when else None,
            "heading": self.values.get("heading"),
            "speed_kmh": self.values.get("speed"),
        }

    def _check_account(self) -> None:
        if not self.coordinator.ready.is_set() or not self.available:
            raise HomeAssistantError("Vyčkejte na ověření účtu a načtení vozidel z Mojio.")

    async def async_get_trips(self, limit, include_route):
        self._check_account()
        try:
            trips = await self.coordinator.client.trips(self.car_id, limit)
        except MojioError as err:
            raise HomeAssistantError("Knihu jízd se nepodařilo načíst.") from err
        return {
            "trips": [
                trip_details(trip, include_route) for trip in trips if not trip.get("Deleted")
            ]
        }

    async def async_get_activities(self, limit):
        self._check_account()
        try:
            activities = await self.coordinator.client.activities()
        except MojioError as err:
            raise HomeAssistantError("Události se nepodařilo načíst.") from err
        records = []
        for item in activities_by_car(activities).get(self.car_id, [])[:limit]:
            record = activity_values(item)
            if record["activity_time"]:
                record["activity_time"] = record["activity_time"].isoformat()
            record["type"] = item.get("Type")
            records.append(record)
        return {"activities": records}
