"""Stavy jízdy, výstrahy a připojení."""

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass as Class,
)
from homeassistant.components.binary_sensor import (
    BinarySensorEntity,
    BinarySensorEntityDescription,
)
from homeassistant.const import EntityCategory

from .entity import CarEntity, setup_entities
from .trip_store import ACTIVITIES

PARALLEL_UPDATES = 0
DIAGNOSTIC = EntityCategory.DIAGNOSTIC

BINARY_SENSORS = (
    BinarySensorEntityDescription(key="driving", icon="mdi:car-arrow-right"),
    BinarySensorEntityDescription(key="moving", device_class=Class.MOVING),
    BinarySensorEntityDescription(key="ignition", icon="mdi:car-key"),
    BinarySensorEntityDescription(key="parked", icon="mdi:parking"),
    BinarySensorEntityDescription(key="idling", icon="mdi:engine-outline"),
    BinarySensorEntityDescription(key="tow", device_class=Class.PROBLEM, icon="mdi:tow-truck"),
    BinarySensorEntityDescription(key="disturbance", device_class=Class.VIBRATION),
    BinarySensorEntityDescription(
        key="accident", device_class=Class.PROBLEM, icon="mdi:car-emergency"
    ),
    BinarySensorEntityDescription(key="harsh_event", icon="mdi:car-brake-alert"),
    BinarySensorEntityDescription(
        key="engine_warning", device_class=Class.PROBLEM, icon="mdi:engine"
    ),
    BinarySensorEntityDescription(
        key="battery_connected", device_class=Class.CONNECTIVITY, icon="mdi:car-battery"
    ),
    BinarySensorEntityDescription(
        key="adapter_connected", device_class=Class.CONNECTIVITY, entity_category=DIAGNOSTIC
    ),
    BinarySensorEntityDescription(
        key="crash_alerts", icon="mdi:bell-alert", entity_category=DIAGNOSTIC
    ),
    BinarySensorEntityDescription(
        key="rest", device_class=Class.CONNECTIVITY, entity_category=DIAGNOSTIC
    ),
    BinarySensorEntityDescription(
        key="websocket", device_class=Class.CONNECTIVITY, entity_category=DIAGNOSTIC
    ),
)


async def async_setup_entry(hass, entry, async_add_entities):
    setup_entities(entry, async_add_entities, CarBinarySensor, BINARY_SENSORS)


class CarBinarySensor(CarEntity, BinarySensorEntity):
    @property
    def extra_state_attributes(self):
        if self.key == "rest":
            archive = self.coordinator.archive
            return {
                "poll_interval_seconds": round(self.coordinator.update_interval.total_seconds()),
                "device_error": self.coordinator.device_error,
                "activities_error": archive.status(ACTIVITIES)["sync_error"],
                **archive.status(self.car_id),
            }
        if self.key == "websocket":
            coordinator = self.coordinator
            times = {
                "last_message_received_at": coordinator.push_received.get(self.car_id),
                "last_telemetry_received_at": coordinator.push_telemetry.get(self.car_id),
                "last_silence_reconnect_at": coordinator.last_silence_reconnect.get(self.car_id),
                "last_idle_reconnect_at": coordinator.last_idle_reconnect,
            }
            return {key: when.isoformat() for key, when in times.items() if when} or None
        if self.key != "ignition" or not self.values.get("ignition_source"):
            return None
        measured = self.values.get("ignition_measured")
        return {
            "last_change_source": self.values["ignition_source"],
            "last_change_detected_at": self.values["ignition_detected"].isoformat(),
            "last_change_measured_at": measured.isoformat() if measured else None,
        }

    @property
    def is_on(self) -> bool | None:
        if self.key == "rest":
            return self.coordinator.rest_available
        if self.key == "websocket":
            return self.coordinator.connected
        return self.values.get(self.key)
