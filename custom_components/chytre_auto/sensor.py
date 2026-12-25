"""Měření vozidla, adaptéru a knihy jízd."""

from homeassistant.components.sensor import (
    SensorDeviceClass as Class,
)
from homeassistant.components.sensor import (
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.const import EntityCategory

from .entity import CarEntity, setup_entities

PARALLEL_UPDATES = 0


def sensor(
    key, unit=None, device_class=None, *, icon=None, precision=None, diagnostic=False, enabled=True
):
    state_class = None
    if key in ("odometer", "virtual_odometer", "fuel_used"):
        state_class = SensorStateClass.TOTAL_INCREASING
    elif unit and not key.startswith("trip_") and key != "initial_odometer":
        state_class = SensorStateClass.MEASUREMENT
    return SensorEntityDescription(
        key=key,
        native_unit_of_measurement=unit,
        device_class=device_class,
        state_class=state_class,
        icon=icon,
        suggested_display_precision=precision,
        entity_category=EntityCategory.DIAGNOSTIC if diagnostic else None,
        entity_registry_enabled_default=enabled,
    )


SENSORS = (
    sensor("status", icon="mdi:car"),
    sensor("speed", "km/h", Class.SPEED, precision=1),
    sensor("rpm", "rpm", icon="mdi:engine", precision=0),
    sensor("battery", "V", Class.VOLTAGE, precision=2, icon="mdi:car-battery"),
    sensor("battery_risk", icon="mdi:battery-alert-variant-outline", diagnostic=True),
    sensor("diagnostic_codes", icon="mdi:car-wrench", diagnostic=True),
    sensor("odometer", "km", Class.DISTANCE, precision=1, icon="mdi:counter"),
    sensor("virtual_odometer", "km", Class.DISTANCE, precision=1),
    sensor("initial_odometer", "km", Class.DISTANCE, diagnostic=True),
    sensor("consumption", "L/100 km", icon="mdi:gas-station", precision=2),
    sensor("virtual_consumption", "L/100 km", icon="mdi:gas-station", precision=2),
    sensor("fuel_used", "L", Class.VOLUME, precision=2),
    sensor("fuel_level", "%", icon="mdi:fuel", precision=0),
    sensor("acceleration", "m/s²", icon="mdi:speedometer", precision=2),
    sensor("deceleration", "m/s²", icon="mdi:speedometer-slow", precision=2),
    sensor(
        "accelerometer_x",
        "m/s²",
        icon="mdi:axis-x-arrow",
        precision=3,
        diagnostic=True,
        enabled=False,
    ),
    sensor(
        "accelerometer_y",
        "m/s²",
        icon="mdi:axis-y-arrow",
        precision=3,
        diagnostic=True,
        enabled=False,
    ),
    sensor(
        "accelerometer_z",
        "m/s²",
        icon="mdi:axis-z-arrow",
        precision=3,
        diagnostic=True,
        enabled=False,
    ),
    sensor(
        "accelerometer_magnitude",
        "m/s²",
        icon="mdi:axis-arrow",
        precision=3,
        diagnostic=True,
        enabled=False,
    ),
    sensor("heading", "°", icon="mdi:compass", precision=0),
    sensor("altitude", "m", Class.DISTANCE, precision=0, icon="mdi:image-filter-hdr"),
    sensor("accuracy", "m", Class.DISTANCE, diagnostic=True, precision=1),
    sensor("position_time", device_class=Class.TIMESTAMP, diagnostic=True),
    sensor("push_time", device_class=Class.TIMESTAMP, diagnostic=True),
    sensor("speed_time", device_class=Class.TIMESTAMP, diagnostic=True, enabled=False),
    sensor("last_contact", device_class=Class.TIMESTAMP),
    sensor("parked_since", device_class=Class.TIMESTAMP),
    sensor("signal", icon="mdi:signal", diagnostic=True),
    sensor("satellites", icon="mdi:satellite-variant", diagnostic=True),
    sensor("gps_status", icon="mdi:crosshairs-gps", diagnostic=True),
    sensor("gps_hdop", icon="mdi:crosshairs", diagnostic=True, precision=1, enabled=False),
    sensor("gps_speed", "km/h", Class.SPEED, diagnostic=True, precision=1, enabled=False),
    sensor("gps_hardware_accuracy", "m", Class.DISTANCE, diagnostic=True, enabled=False),
    sensor("adapter_contact", device_class=Class.TIMESTAMP, diagnostic=True),
    sensor("adapter_model", icon="mdi:devices", diagnostic=True),
    sensor("firmware", icon="mdi:chip", diagnostic=True),
    sensor("model_year", icon="mdi:calendar", diagnostic=True, enabled=False),
    sensor("vin", icon="mdi:barcode", diagnostic=True, enabled=False),
    sensor("license_plate", icon="mdi:car-info", diagnostic=True, enabled=False),
    sensor("engine", icon="mdi:engine", diagnostic=True, enabled=False),
    sensor("fuel_type", icon="mdi:gas-station", diagnostic=True, enabled=False),
    sensor("transmission", icon="mdi:car-shift-pattern", diagnostic=True, enabled=False),
    sensor("cylinders", icon="mdi:engine-outline", diagnostic=True, enabled=False),
    sensor("activity", icon="mdi:bell-outline"),
    sensor("activity_time", device_class=Class.TIMESTAMP),
    sensor("trip_start", device_class=Class.TIMESTAMP),
    sensor("trip_end", device_class=Class.TIMESTAMP),
    sensor("trip_distance", "km", Class.DISTANCE, precision=2),
    sensor("trip_duration", "s", Class.DURATION),
    sensor("trip_average_speed", "km/h", Class.SPEED, precision=1),
    sensor("trip_max_speed", "km/h", Class.SPEED, precision=1),
    sensor("trip_max_rpm", "rpm", icon="mdi:engine", precision=0),
    sensor("trip_consumption", "L/100 km", icon="mdi:gas-station", precision=2),
    sensor("trip_fuel_used", "L", Class.VOLUME, icon="mdi:gas-station", precision=3),
    sensor("trip_acceleration", "m/s²", icon="mdi:speedometer", precision=2),
    sensor("trip_deceleration", "m/s²", icon="mdi:speedometer-slow", precision=2),
    sensor("trip_harsh_accelerations", icon="mdi:speedometer"),
    sensor("trip_harsh_brakes", icon="mdi:car-brake-alert"),
    sensor("trip_harsh_turns", icon="mdi:turn-right"),
    sensor("trip_idling", icon="mdi:timer-pause-outline"),
    sensor("trip_idle_duration", "s", Class.DURATION),
)


async def async_setup_entry(hass, entry, async_add_entities):
    setup_entities(entry, async_add_entities, CarSensor, SENSORS)


class CarSensor(CarEntity, SensorEntity):
    @property
    def native_value(self):
        if self.key == "push_time":
            return self.coordinator.push_times.get(self.car_id)
        value = self.values.get(self.key)
        if self.key in ("status", "battery_risk", "gps_status") and isinstance(value, str):
            return value.lower()
        return value

    @property
    def extra_state_attributes(self):
        if self.key != "diagnostic_codes" or not self.available:
            return None
        codes = self.coordinator.data[self.car_id].vehicle.get("DiagnosticCodes")
        if not isinstance(codes, list):
            return None
        return {
            "codes": [
                {
                    key: item[key]
                    for key in ("Code", "Description", "Severity", "Ignored", "Timestamp")
                    if key in item
                }
                for item in codes
                if isinstance(item, dict)
            ]
        }
