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
from .archive import Archive
from .data import Car, activities_by_car, obj, timestamp
from .state import restore, snapshot, state_store
from .trip_store import ACTIVITIES, HEAD

DOMAIN = "chytre_auto"
_LOGGER = logging.getLogger(__name__)
POLL_INTERVAL = timedelta(seconds=30)
DETAILS_INTERVAL = timedelta(minutes=2)
PUSH_SILENCE_SECONDS = 30
RECONNECT_COOLDOWN_SECONDS = 300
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
    # První kontrola po změně zapalování může vrátit snímek bez obou časů.
    if (
        not partial
        and not any(timestamp(incoming.get(key)) for key in ("LastModified", "LastContactTime"))
        and any(timestamp(previous.get(key)) for key in ("LastModified", "LastContactTime"))
    ):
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
                if (
                    key == "Heading"
                    and "Timestamp" not in value
                    and ("Value" in value or "BaseValue" in value)
                ):
                    field.pop("Timestamp", None)
                if (
                    key == "Location"
                    and "Heading" not in value
                    and "Timestamp" in value
                    and timestamp(value["Timestamp"]) != timestamp(old.get("Timestamp"))
                ):
                    field.pop("Heading", None)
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
            update_interval=POLL_INTERVAL,
        )
        self.client = client
        self.connected = False
        self._socket: aiohttp.ClientWebSocketResponse | None = None
        self._socket_opened = 0.0
        self._last_live: dict[str, float] = {}
        self._next_reconnect = 0.0
        self._restart_requested = False
        self.last_silence_reconnect: dict[str, datetime] = {}
        self.rest_available = False
        self.ready = asyncio.Event()
        self._store = state_store(hass, entry)
        self._closed = False
        self._save_pending = False
        self.push_times: dict[str, datetime] = {}
        self._next_details = 0.0
        self._trip_slots = asyncio.Semaphore(3)
        self.archive = Archive(hass, entry, client)
        self._trip_check = {}
        self._trip_requested = {}
        self._activity_ids = None

    async def async_prepare(self) -> None:
        """Při další aktivaci vystaví entity ještě před připojením k Mojio."""
        await self.archive.prepare()
        stored = await self._store.async_load()
        if stored is not None:
            fleet, self.push_times = restore(stored, self.config_entry.unique_id)
            if fleet:
                self.async_set_updated_data(fleet)
                return
        await self.async_config_entry_first_refresh()

    def _snapshot(self) -> JSON:
        self._save_pending = False
        return snapshot(self.config_entry.unique_id, self.data, self.push_times)

    def _schedule_save(self) -> None:
        # Zprávy za jízdy nezapisujeme jednotlivě ani neodsouváme zápis donekonečna.
        if not self._closed and not self._save_pending:
            self._save_pending = True
            self._store.async_delay_save(self._snapshot, 60 if self.data else 0)

    async def async_close(self) -> None:
        # Zápis před novým načtením musí počkat i na případný rozpracovaný zápis.
        self._closed = True
        await self.archive.close()
        await self._store.async_save(self._snapshot())

    async def _last_trip(self, vehicle: JSON, previous: JSON) -> JSON:
        car = vehicle["Id"]
        self._trip_requested[car] = vehicle.get("LastTripId")
        self._trip_check[car] = monotonic() + 120
        async with self._trip_slots:
            try:
                trips = await self.client.trips(car, HEAD)
            except InvalidAuth:
                raise
            except MojioError:
                return previous
        trip = next((t for t in trips if t.get("Completed") and not t.get("Deleted")), {})
        if await self.archive.head(car, trips):
            # Po dojezdu se někdy ještě doplní spotřeba nebo trasa.
            changed = trip.get("Id") != previous.get("Id")
            if not vehicle.get("LastTripId") or vehicle["LastTripId"] == trip.get("Id"):
                self._trip_check[car] = monotonic() + (
                    300 if changed or not vehicle.get("LastTripId") else 21600
                )
        # Trasa a adresy patří jen do výslovně vyžádané odpovědi knihy jízd.
        return {
            key: value
            for key, value in trip.items()
            if key not in ("Polyline", "StartLocation", "EndLocation", "Metadata", "Links")
        }

    async def _async_update_data(self) -> dict[str, Car]:
        try:
            if (
                not self.ready.is_set()
                and await self.client.account_id() != self.config_entry.unique_id
            ):
                raise ConfigEntryAuthFailed("Přihlášený účet se změnil.")
            fleet = await self._refresh_fleet()
        except InvalidAuth:
            raise ConfigEntryAuthFailed from None
        except MojioError as err:
            if not self.data:
                raise UpdateFailed(str(err)) from None
            if self.rest_available:
                _LOGGER.warning("Mojio není dostupné, ponechávám poslední známá měření.")
            self.rest_available = False
            return {key: car.expire_motion() for key, car in self.data.items()}

        self.ready.set()
        self.rest_available = True
        for car_id, car in fleet.items():
            self.archive.capture(car_id, car)
            self.archive.resume(car_id)
        self.archive.resume(ACTIVITIES)
        if fleet != self.data:
            self._schedule_save()
        return fleet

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
            rows = await self.client.activities(HEAD)
            ids = tuple((a.get("Id"), a.get("Published")) for a in rows)
            if ids != self._activity_ids and await self.archive.head(ACTIVITIES, rows):
                self._activity_ids = ids
            return activities_by_car(rows)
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
            if not self.ready.is_set()
            or v["Id"] not in previous
            or (v.get("LastTripId") and v["LastTripId"] != self._trip_requested.get(v["Id"]))
            or monotonic() >= self._trip_check.get(v["Id"], 0)
        ]
        devices = None
        activities = None
        if details_due or any(
            v["Id"] not in previous
            or v.get("LastTripId") != previous[v["Id"]].vehicle.get("LastTripId")
            for v in changed
        ):
            self._next_details = monotonic() + DETAILS_INTERVAL.total_seconds()
            devices, activities = await asyncio.gather(self._devices(), self._activities())
        if changed:
            results = await asyncio.gather(
                *(self._last_trip(v, trips.get(v["Id"], {})) for v in changed)
            )
            trips.update((v["Id"], t) for v, t in zip(changed, results, strict=True))

        # Zpráva WebSocketu mohla dorazit i během načítání doplňkových údajů.
        fleet = {}
        driving_ids: set[str] = set()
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
            # Vyřazený starší snímek a hodnoty obnovené z disku jízdu nepotvrzují.
            if car.values["driving"] is True and (old is None or vehicle is not old.vehicle):
                driving_ids.add(car_id)
            if old:
                car.keep_readings(old, source="rest")
            fleet[car_id] = old if old == car else car
        self.push_times = {k: t for k, t in self.push_times.items() if k in fleet}
        self._last_live = {k: t for k, t in self._last_live.items() if k in fleet}
        self.last_silence_reconnect = {
            k: t for k, t in self.last_silence_reconnect.items() if k in fleet
        }
        self._check_socket(driving_ids)
        return fleet

    def _check_socket(self, driving_ids: set[str]) -> None:
        """Obnoví společné spojení, pokud se od jedoucího vozu nedostávají data."""
        socket = self._socket
        if (
            not driving_ids
            or socket is None
            or socket.closed
            or self._restart_requested
            or self._closed
            or self.hass.is_stopping
        ):
            return
        now = monotonic()
        if now < self._next_reconnect:
            return
        silent = {
            car_id
            for car_id in driving_ids
            if now - self._last_live.get(car_id, self._socket_opened) >= PUSH_SILENCE_SECONDS
        }
        if not silent:
            return
        self._restart_requested = True
        self._next_reconnect = now + RECONNECT_COOLDOWN_SECONDS
        self.last_silence_reconnect.update(dict.fromkeys(silent, datetime.now(UTC)))
        _LOGGER.info("REST potvrdil jízdu bez živých dat, obnovuji spojení s Mojio.")
        # Ukončení odblokuje čtení v _listen. Nové spojení naváže pouze run_socket.
        self.config_entry.async_create_background_task(
            self.hass, socket.close(), "Obnovení WebSocketu Mojio"
        )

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
        self._last_live[car_id] = monotonic()
        car = replace(old, vehicle=vehicle)
        car.keep_readings(old, source="websocket")
        self.archive.capture(car_id, car)
        self.data = {**self.data, car_id: car}
        self._schedule_save()
        # Zachovat termín společné kontroly i při nepřetržité jízdě jednoho auta.
        self.async_update_listeners()
        if vehicle.get("LastTripId") != old.vehicle.get("LastTripId"):
            self._next_details = 0
            self._request_refresh()
        elif car.values["driving"] != old.values["driving"]:
            self._request_refresh()

    async def _listen(self) -> None:
        async with await self.client.connect() as socket:
            self._socket = socket
            self._socket_opened = monotonic()
            self._last_live.clear()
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
        if not self.ready.is_set():
            await self.async_refresh()
            await self.ready.wait()
        delay = 5
        while not self._closed and not self.hass.is_stopping:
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
                self._socket = None
                self._set_connected(False)
            if self._closed or self.hass.is_stopping:
                return
            if self._restart_requested:
                # REST právě uspěl. První pokus o obnovu může proběhnout ihned.
                self._restart_requested = False
                delay = 5
                continue
            if was_connected:
                await self.async_request_refresh()
            if monotonic() - start > 60:
                delay = 5
            await asyncio.sleep(delay)
            delay = min(delay * 2, 300)


type ChytreAutoEntry = ConfigEntry[ChytreAutoCoordinator]
