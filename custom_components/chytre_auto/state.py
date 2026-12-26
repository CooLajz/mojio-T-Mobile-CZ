"""Poslední měření pro start bez čekání na službu Mojio."""

from datetime import datetime

from homeassistant.exceptions import ConfigEntryError
from homeassistant.helpers.storage import Store

from .api import JSON
from .data import Car, obj, timestamp

TIME_KEYS = {
    "position_time",
    "heading_time",
    "last_contact",
    "speed_time",
    "parked_since",
    "adapter_contact",
    "trip_start",
    "trip_end",
    "activity_time",
    "ignition_detected",
    "ignition_measured",
}
PRIVATE_KEYS = {"vin", "license_plate"}


def state_store(hass, entry) -> Store[JSON]:
    return Store(hass, 1, f"{entry.domain}.{entry.entry_id}", private=True, atomic_writes=True)


def snapshot(account_id: str, fleet: dict[str, Car], push_times: dict[str, datetime]) -> JSON:
    """Ukládá jen hodnoty entit a minimum údajů pro přiřazení zařízení."""
    cars = {}
    for car_id, car in fleet.items():
        details = obj(car.vehicle.get("VinDetails"))
        push = push_times.get(car_id)
        cars[car_id] = {
            "name": car.vehicle.get("Name"),
            "make": details.get("Make"),
            "model": details.get("Model"),
            "modified": car.vehicle.get("LastModified"),
            "trip_id": car.trip.get("Id"),
            "push_time": push.isoformat() if push else None,
            "values": {
                key: value.isoformat() if isinstance(value, datetime) else value
                for key, value in car.values.items()
                if key not in PRIVATE_KEYS and isinstance(value, (str, int, float, datetime))
            },
        }
    return {"account": account_id, "cars": cars}


def restore(data: JSON, account_id: str) -> tuple[dict[str, Car], dict[str, datetime]]:
    """Obnoví pouze poslední hodnoty ověřeného účtu, bez přepočtu času měření."""
    if obj(data).get("account") != account_id or not isinstance(obj(data).get("cars"), dict):
        raise ConfigEntryError("Uložená měření mají neznámý formát nebo patří jinému účtu.")
    fleet = {}
    push_times = {}
    for car_id, item in data["cars"].items():
        if not isinstance(car_id, str) or not isinstance(obj(item).get("values"), dict):
            raise ConfigEntryError("Neznámý formát uložených měření vozidla.")
        vehicle = {
            "Id": car_id,
            "Name": item.get("name"),
            "VinDetails": {"Make": item.get("make"), "Model": item.get("model")},
            "LastModified": item.get("modified"),
        }
        trip = {"Id": item["trip_id"]} if item.get("trip_id") else {}
        car = Car(vehicle, {}, trip, {})
        for key, value in item["values"].items():
            if key not in PRIVATE_KEYS and isinstance(value, (str, int, float)):
                car.values[key] = timestamp(value) if key in TIME_KEYS else value
        if not car.values.get("ignition_detected"):
            car.values.pop("ignition_source", None)
        if contact := car.values["last_contact"]:
            vehicle["LastContactTime"] = contact.isoformat()
        fleet[car_id] = car.expire_motion()
        if push := timestamp(item.get("push_time")):
            push_times[car_id] = push
    return fleet, push_times
