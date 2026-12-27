"""Společné vlastnosti zařízení a automatické přidávání vozů."""

from homeassistant.core import callback
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .coordinator import DOMAIN, ChytreAutoCoordinator, ChytreAutoEntry
from .data import obj


def setup_entities(entry: ChytreAutoEntry, add_entities, entity_type, descriptions) -> None:
    coordinator = entry.runtime_data
    added: set[tuple[str, str]] = set()

    @callback
    def discover() -> None:
        new = []
        for car_id, car in coordinator.data.items():
            for description in descriptions:
                identity = car_id, description.key
                if identity in added:
                    continue
                if (
                    description.key in ("fuel_level", "initial_odometer", "vin", "license_plate")
                    and car.values[description.key] is None
                ):
                    continue
                new.append(entity_type(coordinator, car_id, description))
                added.add(identity)
        if new:
            add_entities(new)

    discover()
    entry.async_on_unload(coordinator.async_add_listener(discover))


class CarEntity(CoordinatorEntity[ChytreAutoCoordinator]):
    _attr_has_entity_name = True

    def __init__(self, coordinator, car_id, description):
        super().__init__(coordinator, context=car_id)
        self.car_id = car_id
        self._last_car = coordinator.data[car_id]
        self._was_available = self.available
        self.entity_description = description
        self.key = description.key
        self._attr_translation_key = self.key
        self._attr_unique_id = f"{car_id}_{self.key}"
        vehicle = coordinator.data[car_id].vehicle
        details = obj(vehicle.get("VinDetails"))
        model = details.get("Model")
        make = details.get("Make")
        label = " ".join(str(part) for part in (make, model) if part)
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, car_id)},
            name=vehicle.get("Name") or label or f"Chytré auto {car_id[:6]}",
            manufacturer=make or "Mojio",
            model=model,
            configuration_url="https://tmobile-cz-web.moj.io/",
        )

    @property
    def available(self) -> bool:
        return (
            super().available
            and self.car_id in self.coordinator.data
            and self.car_id not in self.coordinator.missing
        )

    @property
    def values(self):
        car = self.coordinator.data.get(self.car_id)
        return car.values if car else {}

    @callback
    def _handle_coordinator_update(self) -> None:
        # Změny jiného vozu nemají vynucovat zápis stejné polohy do historie.
        car = self.coordinator.data.get(self.car_id)
        if (
            self.key not in ("websocket", "rest")
            and car is self._last_car
            and self.available == self._was_available
        ):
            return
        self._last_car = car
        self._was_available = self.available
        super()._handle_coordinator_update()
