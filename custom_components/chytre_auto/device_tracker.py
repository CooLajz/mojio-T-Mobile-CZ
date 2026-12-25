"""Poloha vozidla a čtení historie na vyžádání."""

from homeassistant.components.device_tracker import (
    TrackerEntity,
    TrackerEntityDescription,
)
from homeassistant.exceptions import HomeAssistantError

from .api import MojioError
from .data import (
    KM,
    activities_by_car,
    activity_values,
    measurement,
    obj,
    timestamp,
    trip_details,
)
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
        measured = self.values.get("speed_time")
        # Každý čítač má vlastní čas měření. Při obnově nespojovat uloženou
        # hodnotu s jiným časem ani nepoužívat čas záznamu GPS.
        car = self.coordinator.data.get(self.car_id)
        vehicle = car.vehicle if car else {}
        fuel = obj(vehicle.get("VirtualFuelConsumption"))
        odometer = obj(vehicle.get("Odometer"))
        fuel_time = timestamp(fuel.get("Timestamp"))
        odometer_time = timestamp(odometer.get("Timestamp"))
        return {
            "position_time": when.isoformat() if when else None,
            "heading": self.values.get("heading"),
            "speed_kmh": self.values.get("speed"),
            "speed_time": measured.isoformat() if measured else None,
            "fuel_total_l": measurement(fuel, {"Liter": 1, "Liters": 1}),
            "fuel_time": fuel_time.isoformat() if fuel_time else None,
            "odometer_km": measurement(odometer, KM),
            "odometer_time": odometer_time.isoformat() if odometer_time else None,
        }

    def _check_account(self) -> None:
        if not self.coordinator.ready.is_set() or not self.available:
            raise HomeAssistantError("Vyčkejte na ověření účtu a načtení vozidel z Mojio.")

    async def async_get_trips(self, limit, include_route, include_polyline=False):
        self._check_account()
        try:
            trips = await self.coordinator.client.trips(self.car_id, limit)
        except MojioError as err:
            raise HomeAssistantError("Knihu jízd se nepodařilo načíst.") from err
        car = self.coordinator.data.get(self.car_id)
        current = car.vehicle.get("CurrentTrip") if car else None
        if isinstance(current, dict):
            current = current.get("Id")
        records = []
        for trip in trips:
            if trip.get("Deleted"):
                continue
            record = trip_details(trip, include_route, include_polyline=include_polyline)
            if current and current == trip.get("Id") and not record["completed"]:
                record["active"] = True
            records.append(record)
        return {"trips": records}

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
