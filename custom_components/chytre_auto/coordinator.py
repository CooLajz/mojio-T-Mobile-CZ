"""Synchronizace snímků REST s průběžnými zprávami vozidel."""

import asyncio
import json
import logging
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from time import monotonic

import aiohttp
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import JSON, InvalidAuth, MojioClient, MojioError
from .data import Car, activities_by_car, obj, timestamp

DOMAIN = "chytre_auto"
_LOGGER = logging.getLogger(__name__)
FALLBACK = timedelta(seconds=30)
RECONCILE = timedelta(minutes=2)
DEVICE_FIELDS = (
    "ConnectedState",
    "LastContactTime",
    "CellularRadio",
    "GPSRadio",
    "HardwareType",
    "MainFirmware",
)


def older(incoming: JSON, previous: JSON, key: str) -> bool:
    new = timestamp(incoming.get(key))
    old = timestamp(previous.get(key))
    return new is not None and old is not None and new < old


def merge_vehicle(previous: JSON, incoming: JSON, *, partial: bool) -> JSON:
    """Opožděný snímek nesmí přepsat novější polohu ani stav."""
    if older(incoming, previous, "LastModified") or older(incoming, previous, "LastContactTime"):
        return previous
    merged = {**previous, **incoming} if partial else incoming.copy()
    for key, value in incoming.items():
        old = previous.get(key)
        if isinstance(value, dict) and isinstance(old, dict):
            if older(value, old, "Timestamp"):
                merged[key] = old
            elif partial:
                # Částečné měření může obsahovat jen novou hodnotu a čas.
                field = {**old, **value}
                if "Value" in value and "BaseValue" not in value:
                    field.pop("BaseValue", None)
                merged[key] = field
    if (
        partial
        and "CurrentTrip" not in incoming
        and (
            obj(merged.get("ParkedState")).get("Value") is True
            or obj(merged.get("VehicleStatus")).get("Value") == "Stopped"
        )
    ):
        merged.pop("CurrentTrip", None)
    return merged


class ChytreAutoCoordinator(DataUpdateCoordinator[dict[str, Car]]):
    """Jeden WebSocket a společné načítání dat pro celý účet."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry, client: MojioClient):
        super().__init__(
            hass,
            _LOGGER,
            name=DOMAIN,
            config_entry=entry,
            update_interval=FALLBACK,
            always_update=False,
        )
        self.client = client
        self.connected = False
        self.push_times: dict[str, datetime] = {}
        self._next_details = 0.0
        self._trip_slots = asyncio.Semaphore(3)

    async def _async_setup(self) -> None:
        try:
            if await self.client.account_id() != self.config_entry.unique_id:
                raise ConfigEntryAuthFailed("Přihlášený účet se změnil.")
        except InvalidAuth:
            raise ConfigEntryAuthFailed from None
        except MojioError as err:
            raise UpdateFailed(str(err)) from None

    async def _last_trip(self, vehicle: JSON, previous: JSON) -> JSON:
        async with self._trip_slots:
            try:
                trips = await self.client.trips(vehicle["Id"])
            except InvalidAuth:
                raise
            except MojioError:
                return previous
        trip = next((t for t in trips if t.get("Completed") and not t.get("Deleted")), {})
        # Trasa a adresy patří jen do výslovně vyžádané odpovědi knihy jízd.
        return {
            key: value
            for key, value in trip.items()
            if key not in ("Polyline", "StartLocation", "EndLocation", "Metadata", "Links")
        }

    async def _async_update_data(self) -> dict[str, Car]:
        try:
            return await self._refresh_fleet()
        except InvalidAuth:
            raise ConfigEntryAuthFailed from None
        except MojioError as err:
            raise UpdateFailed(str(err)) from None

    async def _devices(self) -> dict[str, JSON] | None:
        try:
            devices = await self.client.devices()
        except InvalidAuth:
            raise
        except MojioError:
            _LOGGER.debug("Údaje adaptérů se nepodařilo obnovit.")
            return None
        return {
            device["Id"]: {k: device[k] for k in DEVICE_FIELDS if k in device}
            for device in devices
            if isinstance(device.get("Id"), str)
        }

    async def _activities(self) -> dict[str, list[JSON]] | None:
        try:
            return activities_by_car(await self.client.activities())
        except InvalidAuth:
            raise
        except MojioError:
            _LOGGER.debug("Události se nepodařilo obnovit.")
            return None

    async def _refresh_fleet(self) -> dict[str, Car]:
        previous = self.data or {}
        vehicles = await self.client.vehicles()
        details_due = monotonic() >= self._next_details
        trips = {key: car.trip for key, car in previous.items()}
        changed = [
            v
            for v in vehicles
            if v["Id"] not in previous
            or (v.get("LastTripId") and v["LastTripId"] != trips[v["Id"]].get("Id"))
            or (not v.get("LastTripId") and details_due)
        ]
        devices = None
        activities = None
        if details_due or any(
            v["Id"] not in previous
            or v.get("LastTripId") != previous[v["Id"]].vehicle.get("LastTripId")
            for v in changed
        ):
            self._next_details = monotonic() + RECONCILE.total_seconds()
            devices, activities = await asyncio.gather(self._devices(), self._activities())
        if changed:
            results = await asyncio.gather(
                *(self._last_trip(v, trips.get(v["Id"], {})) for v in changed)
            )
            trips.update((v["Id"], t) for v, t in zip(changed, results, strict=True))

        # Zpráva WebSocketu mohla dorazit i během načítání doplňkových údajů.
        fleet = {}
        for vehicle in vehicles:
            car_id = vehicle["Id"]
            old = (self.data or {}).get(car_id)
            if old:
                if old is not previous.get(car_id) and not older(
                    old.vehicle, vehicle, "LastModified"
                ):
                    vehicle = old.vehicle
                else:
                    vehicle = merge_vehicle(old.vehicle, vehicle, partial=False)
            device = old.device if old else {}
            if devices is not None:
                device = devices.get(vehicle.get("MojioId"), {})
            activity = old.activity if old else {}
            if activities is not None:
                activity = next(iter(activities.get(car_id, [])), {})
            car = Car(vehicle, device, trips.get(car_id, {}), activity)
            fleet[car_id] = old if old == car else car
        driving = any(car.values["driving"] for car in fleet.values())
        self.push_times = {k: t for k, t in self.push_times.items() if k in fleet}
        self.update_interval = RECONCILE if self.connected and not driving else FALLBACK
        return fleet

    def _set_connected(self, connected: bool) -> None:
        if self.connected != connected:
            self.connected = connected
            self.async_update_listeners()

    def _request_refresh(self) -> None:
        self.config_entry.async_create_task(
            self.hass, self.async_request_refresh(), "Kontrola vozidel Mojio"
        )

    def _handle_message(self, message: JSON) -> None:
        car_id = message.get("Id")
        if not isinstance(car_id, str):
            return
        old = self.data.get(car_id)
        if not old or message.get("Deleted") or not self.last_update_success:
            self._request_refresh()
            return
        vehicle = merge_vehicle(old.vehicle, message, partial=True)
        if vehicle is old.vehicle:
            return
        self.push_times[car_id] = datetime.now(UTC)
        car = replace(old, vehicle=vehicle)
        self.data = {**self.data, car_id: car}
        # Zachovat termín společné kontroly i při nepřetržité jízdě jednoho auta.
        self.async_update_listeners()
        if vehicle.get("LastTripId") != old.vehicle.get("LastTripId"):
            self._next_details = 0
            self._request_refresh()
        elif car.values["driving"] != old.values["driving"]:
            self._request_refresh()

    async def _listen(self) -> None:
        async with await self.client.connect() as socket:
            self._set_connected(True)
            async for msg in socket:
                if msg.type not in (aiohttp.WSMsgType.TEXT, aiohttp.WSMsgType.BINARY):
                    continue
                try:
                    data = json.loads(msg.data)
                except ValueError:
                    continue
                for item in data if isinstance(data, list) else [data]:
                    if isinstance(item, dict):
                        self._handle_message(item)

    async def run_socket(self) -> None:
        delay = 5
        while not self.hass.is_stopping:
            start = monotonic()
            try:
                await self._listen()
            except InvalidAuth:
                self.config_entry.async_start_reauth(self.hass)
                return
            except (MojioError, aiohttp.ClientError, OSError, ValueError):
                _LOGGER.debug("WebSocket není dostupný, pokračuje pravidelné načítání.")
            finally:
                was_connected = self.connected
                self._set_connected(False)
            if self.hass.is_stopping:
                return
            if was_connected:
                await self.async_request_refresh()
            if monotonic() - start > 60:
                delay = 5
            await asyncio.sleep(delay)
            delay = min(delay * 2, 300)


type ChytreAutoEntry = ConfigEntry[ChytreAutoCoordinator]
