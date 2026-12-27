"""Převody měření Mojio pro senzory a knihu jízd."""

import re
from copy import copy
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from math import isfinite
from typing import Any

from .api import JSON

STALE_AFTER = timedelta(minutes=5)


def obj(value: Any) -> JSON:
    return value if isinstance(value, dict) else {}


def number(value: Any) -> float | None:
    if (type(value) is int and value.bit_length() <= 63) or (
        type(value) is float and isfinite(value)
    ):
        return value
    return None


def flag(value: Any) -> bool | None:
    return value if isinstance(value, bool) else None


def timestamp(value: Any) -> datetime | None:
    if isinstance(value, str):
        try:
            parsed = datetime.fromisoformat(value)
            if parsed.tzinfo:
                return parsed.astimezone(UTC)
        except ValueError, OverflowError:
            return None
    return None


def _raw_measurement(field: Any, units: dict[str, float]) -> float | None:
    """Upřednostní základní jednotku včetně platné nulové hodnoty."""
    field = obj(field)
    for prefix in ("Base", ""):
        value = number(field.get(prefix + "Value"))
        unit = field.get(prefix + "Unit")
        factor = units.get(unit) if isinstance(unit, str) else None
        if value is not None and factor is not None:
            return number(value * factor)
    return None


def measurement(field: Any, units: dict[str, float]) -> float | None:
    raw = _raw_measurement(field, units)
    return round(raw, 4) if raw is not None else None


KM = {"Meters": 0.001, "Kilometers": 1, "Miles": 1.609344}
METERS = {"Meters": 1, "Feet": 0.3048}
KPH = {"KilometersPerHour": 1, "MilesPerHour": 1.609344, "MetersPerSecond": 3.6}
RPM = {"RevolutionsPerMinute": 1}
ACCELERATION = {"KilometersPerHourPerSecond": 1 / 3.6, "MetersPerSecondSquared": 1}
KM_PER_LITRE = {"KilometerPerLiter": 1, "KilometersPerLiter": 1}


def heading_reading(vehicle: JSON, location: JSON) -> tuple[float | None, datetime | None]:
    candidates = []
    for reading, fix_time in (
        (location.get("Heading"), timestamp(location.get("Timestamp"))),
        (vehicle.get("Heading"), None),
    ):
        value = number(reading)
        if value is None:
            value = measurement(reading, {"Degree": 1, "Degrees": 1})
        if value is not None and 0 <= value <= 360:
            when = timestamp(obj(reading).get("Timestamp")) or fix_time
            candidates.append((value % 360, when))
    return max(
        candidates,
        key=lambda item: item[1] or datetime.min.replace(tzinfo=UTC),
        default=(None, None),
    )


def consumption(field: Any) -> float | None:
    km_per_litre = measurement(field, KM_PER_LITRE)
    if km_per_litre is not None:
        return round(100 / km_per_litre, 2) if km_per_litre > 0 else None
    return measurement(field, {"LitersPer100Kilometers": 1})


def trip_distance(trip: JSON) -> float | None:
    return _raw_measurement(trip.get("Distance"), KM)


def trip_litres(trip: JSON) -> float | None:
    """Počítá z původních km/l před zaokrouhlením průměru pro zobrazení."""
    distance = trip_distance(trip)
    efficiency = trip.get("FuelEfficiency")
    if distance is None or distance <= 0:
        return None
    km_per_litre = _raw_measurement(efficiency, KM_PER_LITRE)
    if km_per_litre is not None:
        return distance / km_per_litre if km_per_litre > 0 else None
    average = _raw_measurement(efficiency, {"LitersPer100Kilometers": 1})
    return distance * average / 100 if average is not None and average >= 0 else None


def duration(value: Any) -> float | None:
    """Mojio používá formát TimeSpan, u delších jízd včetně počtu dnů."""
    if not isinstance(value, str) or len(value) > 40:
        return None
    match = re.fullmatch(r"(?:(\d+)\.)?(\d+):([0-5]\d):([0-5]\d(?:\.\d+)?)", value)
    if not match:
        return None
    days, hours, minutes, seconds = match.groups()
    return int(days or 0) * 86400 + int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def coordinates(location: JSON) -> tuple[float | None, float | None]:
    lat, lng = number(location.get("Lat")), number(location.get("Lng"))
    if lat is None or lng is None or abs(lat) > 90 or abs(lng) > 180 or (lat == lng == 0):
        return None, None
    return lat, lng


def driving(vehicle: JSON, now: datetime) -> bool | None:
    """Rozliší aktivní jízdu od parkování. Po ztrátě kontaktu ukončí platnost kladného stavu."""
    status = obj(vehicle.get("VehicleStatus")).get("Value")
    parked = flag(obj(vehicle.get("ParkedState")).get("Value"))
    if parked or status in ("Stopped", "Parked"):
        return False
    last_contact = timestamp(vehicle.get("LastContactTime"))
    if last_contact is None or now - last_contact > STALE_AFTER:
        return None
    if status in ("Driving", "Moving") or vehicle.get("CurrentTrip"):
        return True
    if parked is False and obj(vehicle.get("IgnitionState")).get("Value") is True:
        return True
    return None


def moving(vehicle: JSON, now: datetime) -> bool | None:
    """Rozliší skutečný pohyb od čekání v průběhu jízdy."""
    speed = obj(vehicle.get("Speed"))
    value = measurement(speed, KPH)
    if obj(vehicle.get("ParkedState")).get("Value") is True:
        return False
    measured = timestamp(speed.get("Timestamp"))
    if value is None or measured is None or now - measured > STALE_AFTER:
        return None
    return value > 0


def trip_values(trip: JSON) -> JSON:
    distance = measurement(trip.get("Distance"), KM)
    seconds = duration(trip.get("Duration"))
    speed = None
    if distance is not None and seconds and seconds > 0:
        speed = round(distance * 3600 / seconds, 2)
    result = {
        "trip_start": timestamp(trip.get("StartTimestamp")),
        "trip_end": timestamp(trip.get("EndTimestamp")),
        "trip_distance": distance,
        "trip_duration": seconds,
        "trip_average_speed": speed,
        "trip_max_speed": measurement(trip.get("MaxSpeed"), KPH),
        "trip_max_rpm": measurement(trip.get("MaxRPM"), RPM),
        "trip_acceleration": measurement(trip.get("MaxAcceleration"), ACCELERATION),
        "trip_deceleration": measurement(trip.get("MaxDeceleration"), ACCELERATION),
        "trip_consumption": consumption(trip.get("FuelEfficiency")),
        "trip_fuel_used": round(litres, 5) if (litres := trip_litres(trip)) is not None else None,
        "trip_harsh_accelerations": number(trip.get("HarshAcclCount")),
        "trip_harsh_brakes": number(trip.get("HarshDecelCount")),
        "trip_idling": number(trip.get("IdlingCount")),
    }
    if isinstance(events := trip.get("IdleEvents"), list):
        if result["trip_idling"] is None:
            result["trip_idling"] = len(events)
        durations = [
            measurement(
                obj(obj(e).get("IdleState")).get("Duration"),
                {
                    "Milliseconds": 0.001,
                    "Seconds": 1,
                    "Minutes": 60,
                },
            )
            for e in events
        ]
        if None not in durations:
            result["trip_idle_duration"] = sum(durations)
    # U počtu nula Mojio často vynechá souhrn, ale vrátí seznam manévrů.
    if isinstance(harsh := trip.get("HarshEvents"), list):
        types = [obj(obj(e).get("HarshEventState")).get("EventType") for e in harsh]
        if None not in types:
            for key, event in (
                ("trip_harsh_accelerations", "Acceleration"),
                ("trip_harsh_brakes", "Deceleration"),
                ("trip_harsh_turns", "Turning"),
            ):
                if result.get(key) is None:
                    result[key] = types.count(event)
    return result


def idle_chapters(events):
    """Normalizuje pouze události s doloženým časem a trváním."""
    result = []
    for event in events:
        event = obj(event)
        state = obj(event.get("IdleState"))
        when = timestamp(state.get("StartTime"))
        seconds = measurement(
            state.get("Duration"), {"Milliseconds": 0.001, "Seconds": 1, "Minutes": 60}
        )
        if when and seconds is not None and seconds > 0:
            lat, lon = coordinates(obj(event.get("Location")))
            result.append(
                {
                    "kind": "idle",
                    "time": when.isoformat(),
                    "duration": seconds,
                    "latitude": lat,
                    "longitude": lon,
                }
            )
    return result


def trip_details(trip: JSON, include_route: bool, *, include_polyline: bool = False) -> JSON:
    """Citlivou trasu vrací pouze na vyžádání mimo stav senzorů."""
    result = trip_values(trip)
    for key in ("trip_start", "trip_end"):
        if result[key]:
            result[key] = result[key].isoformat()
    result["completed"] = flag(trip.get("Completed"))
    for side in ("Start", "End"):
        result[side.lower() + "_odometer_km"] = measurement(trip.get(side + "Odometer"), KM)
        if include_route:
            location = obj(trip.get(side + "Location"))
            lat, lng = coordinates(location)
            result[side.lower()] = {
                "latitude": lat,
                "longitude": lng,
                "address": obj(location.get("Address")).get("FormattedAddress"),
            }
    if include_route or include_polyline:
        result["polyline"] = trip.get("Polyline")
    return result


def activity_values(activity: JSON) -> JSON:
    names = obj(activity.get("NameMap"))
    name = names.get("cs") or names.get("en") or activity.get("Name") or activity.get("Type")
    return {
        "activity": name[:255] if isinstance(name, str) else None,
        "activity_time": timestamp(activity.get("Published"))
        or timestamp(activity.get("StartTime")),
    }


def activities_by_car(activities: list[JSON]) -> dict[str, list[JSON]]:
    result: dict[str, list[JSON]] = {}
    for activity in activities:
        car_id = obj(activity.get("Target")).get("Id")
        if isinstance(car_id, str):
            result.setdefault(car_id, []).append(activity)
    for items in result.values():
        items.sort(key=lambda item: item.get("Published") or "", reverse=True)
    return result


@dataclass
class Car:
    """Aktuální snímek vozidla, adaptéru a poslední dokončené jízdy."""

    vehicle: JSON
    device: JSON
    trip: JSON
    activity: JSON

    values: JSON = field(init=False)

    def __post_init__(self) -> None:
        self.values = self.readings(datetime.now(UTC))

    def expire_motion(self) -> Car:
        """Při výpadku služby nesmí starý kladný stav udržovat auto v pohybu."""
        now = datetime.now(UTC)
        expired = {}
        for key, clock in (("driving", "last_contact"), ("moving", "speed_time")):
            when = self.values.get(clock)
            if self.values.get(key) is True and (when is None or now - when > STALE_AFTER):
                expired[key] = None
        if not expired:
            return self
        car = copy(self)
        car.values = {**self.values, **expired}
        return car

    def keep_readings(self, previous: Car, *, source: str) -> None:
        """Doplní chybějící údaje, ale nesmíchá různé jízdy ani časy měření."""
        old, new = previous.expire_motion().values, self.values

        # Po restartu máme časy měření, ale ještě ne původní objekty Mojio.
        def older_measurement(key: str) -> bool:
            return new[key] is not None and old[key] is not None and new[key] < old[key]

        if (
            new["latitude"] is None
            or older_measurement("position_time")
            or (new["position_time"] is None and old["position_time"] is not None)
        ):
            for key in ("latitude", "longitude", "position_time", "accuracy", "altitude"):
                new[key] = old[key]
        if (
            new["heading"] is None
            or older_measurement("heading_time")
            or (new["heading_time"] is None and old["heading_time"] is not None)
        ):
            new["heading"] = old["heading"]
            new["heading_time"] = old["heading_time"]
        if new["speed"] is None or older_measurement("speed_time"):
            new["speed"] = old["speed"]
            new["speed_time"] = old["speed_time"]
            if new["parked"] is not True:
                new["moving"] = old["moving"]
        if new["driving"] is None and (
            self.vehicle is previous.vehicle
            or all(new[key] is None for key in ("parked", "status", "ignition", "last_contact"))
        ):
            new["driving"] = old["driving"]
        for key, value in old.items():
            if value is None or new.get(key) is not None:
                continue
            if key in ("driving", "moving", "position_time", "speed_time", "heading_time"):
                continue
            if key in ("parked", "parked_since") and (
                new["parked"] is False or new["driving"] or new["moving"]
            ):
                continue
            if key.startswith("trip_") and self.trip.get("Id") != previous.trip.get("Id"):
                continue
            new[key] = value

        # Další hlášení často znovu posune čas zapalování i bez změny jeho stavu.
        if old["ignition"] is not None and new["ignition"] != old["ignition"]:
            new["ignition_source"] = source
            new["ignition_detected"] = datetime.now(UTC)
            new["ignition_measured"] = timestamp(
                obj(self.vehicle.get("IgnitionState")).get("Timestamp")
            )

    def readings(self, now: datetime) -> JSON:
        v = self.vehicle
        d = self.device
        location = obj(v.get("Location"))
        battery = obj(v.get("Battery"))
        gps = obj(d.get("GPSRadio"))
        details = obj(v.get("VinDetails"))
        codes = v.get("DiagnosticCodes")
        lat, lng = coordinates(location)
        heading, heading_time = heading_reading(v, location)
        result = {
            "latitude": lat,
            "longitude": lng,
            "status": obj(v.get("VehicleStatus")).get("Value"),
            "driving": driving(v, now),
            "moving": moving(v, now),
            "ignition": flag(obj(v.get("IgnitionState")).get("Value")),
            "parked": flag(obj(v.get("ParkedState")).get("Value")),
            "idling": flag(obj(v.get("IdleState")).get("Value")),
            "tow": flag(obj(v.get("TowState")).get("Value")),
            "disturbance": flag(obj(v.get("DisturbanceState")).get("Value")),
            "accident": flag(obj(v.get("AccidentState")).get("Value")),
            "harsh_event": flag(obj(v.get("HarshEventState")).get("Value")),
            "crash_alerts": flag(v.get("IsCrashDetectionAlertActivated")),
            "engine_warning": flag(v.get("MilStatus")),
            "battery_connected": flag(battery.get("Connected")),
            "adapter_connected": flag(obj(d.get("ConnectedState")).get("Value")),
            "battery": measurement(battery, {"Volts": 1, "MilliVolts": 0.001}),
            "battery_risk": battery.get("RiskSeverity"),
            "diagnostic_codes": len(codes) if isinstance(codes, list) else None,
            "speed": measurement(v.get("Speed"), KPH),
            "rpm": measurement(v.get("RPM"), RPM),
            "odometer": measurement(v.get("Odometer"), KM),
            "virtual_odometer": measurement(v.get("VirtualOdometer"), KM),
            "initial_odometer": measurement(v.get("InitialOdometer"), KM),
            "consumption": consumption(v.get("FuelEfficiency")),
            "virtual_consumption": consumption(v.get("VirtualFuelEfficiency")),
            "fuel_used": measurement(v.get("VirtualFuelConsumption"), {"Liter": 1, "Liters": 1}),
            "fuel_level": measurement(v.get("FuelLevel"), {"Percent": 1, "Percentage": 1, "%": 1}),
            "acceleration": measurement(v.get("Acceleration"), ACCELERATION),
            "deceleration": measurement(v.get("Deceleration"), ACCELERATION),
            "heading": heading,
            "heading_time": heading_time,
            "altitude": number(location.get("Altitude")),
            "accuracy": measurement(location.get("Accuracy"), METERS),
            "gps_status": location.get("Status"),
            "position_time": timestamp(location.get("Timestamp")),
            "last_contact": timestamp(v.get("LastContactTime")),
            "speed_time": timestamp(obj(v.get("Speed")).get("Timestamp")),
            "parked_since": timestamp(obj(v.get("ParkedState")).get("Timestamp"))
            if obj(v.get("ParkedState")).get("Value")
            else None,
            "adapter_contact": timestamp(d.get("LastContactTime")),
            "signal": number(obj(d.get("CellularRadio")).get("ReceiveSignalBars")),
            "satellites": number(gps.get("NumberOfSatellitesForPositionFix")),
            "gps_hdop": number(gps.get("HorizontalDilutionOfPrecision")),
            "gps_speed": measurement(gps.get("Speed"), KPH),
            "gps_hardware_accuracy": number(gps.get("HardwareAccuracyInMeters")),
            "model_year": number(details.get("Year")),
            "vin": v.get("VIN"),
            "license_plate": v.get("LicensePlate"),
            "engine": details.get("Engine"),
            "fuel_type": details.get("FuelType"),
            "transmission": details.get("Transmission"),
            "cylinders": number(details.get("Cylinders")),
            "adapter_model": d.get("HardwareType"),
            "firmware": d.get("MainFirmware"),
            **trip_values(self.trip),
            **activity_values(self.activity),
        }
        accelerometer = obj(v.get("Accelerometer"))
        for axis in ("X", "Y", "Z", "Magnitude"):
            result["accelerometer_" + axis.lower()] = measurement(
                accelerometer.get(axis), {"GUnits": 9.80665}
            )
        return result
