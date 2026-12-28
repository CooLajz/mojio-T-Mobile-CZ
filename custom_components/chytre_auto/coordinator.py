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

from .api import JSON, InvalidAuth, MojioClient, MojioError, validate_trips
from .archive import Archive
from .data import Car, activities_by_car, coordinates, driving, number, obj, timestamp
from .socket_trace import CONF_SOCKET_TRACE, SocketTrace
from .state import restore, snapshot, state_store
from .trip_store import ACTIVITIES, HEAD

DOMAIN = "chytre_auto"
_LOGGER = logging.getLogger(__name__)
CONF_REST_ACTIVE_SECONDS = "rest_active_seconds"
CONF_REST_PARKED_SECONDS = "rest_parked_seconds"
CONF_SOCKET_IDLE_MINUTES = "socket_idle_minutes"
DEFAULT_REST_ACTIVE_SECONDS = 60
DEFAULT_REST_PARKED_SECONDS = 600
DEFAULT_SOCKET_IDLE_MINUTES = 45
PARKED_DETAILS_INTERVAL = timedelta(minutes=10)
DETAILS_INTERVAL = timedelta(minutes=2)
PUSH_SILENCE_SECONDS = 30
RECONNECT_COOLDOWN_SECONDS = 300
ARCHIVED_VEHICLE_FIELDS = ("Speed", "Location", "Heading", "VirtualFuelConsumption", "Odometer")
READING_CLOCKS = {"Speed": "speed_time", "Location": "position_time", "Heading": "heading_time"}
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
        if key in ("LastModified", "LastContactTime") and timestamp(value) is None:
            if key in previous:
                merged[key] = old
            else:
                merged.pop(key, None)
            continue
        if partial and key in (
            "Speed",
            "Location",
            "Odometer",
            "VirtualFuelConsumption",
            "Heading",
        ):
            timed = obj(value)
            complete = (
                coordinates(timed)[0] is not None
                if key == "Location"
                else (
                    number(timed.get("Value")) is not None
                    or number(timed.get("BaseValue")) is not None
                )
            )
            if not complete or not timestamp(timed.get("Timestamp")):
                if key in previous:
                    merged[key] = old
                else:
                    merged.pop(key, None)
                continue
        if isinstance(value, dict) and isinstance(old, dict):
            if older(value, old, "Timestamp"):
                merged[key] = old
            elif partial:
                # Částečné měření může obsahovat jen novou hodnotu a čas.
                field = {**old, **value}
                if "Value" in value and "BaseValue" not in value:
                    field.pop("BaseValue", None)
                if "BaseValue" in value and "Value" not in value:
                    field.pop("Value", None)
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
            ("ParkedState" in incoming and obj(merged.get("ParkedState")).get("Value") is True)
            or (
                "VehicleStatus" in incoming
                and obj(merged.get("VehicleStatus")).get("Value") in ("Stopped", "Parked")
            )
        )
    ):
        merged.pop("CurrentTrip", None)
    return merged


def concurrent_snapshot(initial, latest, response):
    """Snímku REST přidá jen pole změněná během jeho zpracování."""
    merged = merge_vehicle(initial, response, partial=False)
    if merged is initial:
        return latest
    for key in initial.keys() | latest.keys():
        if initial.get(key) == latest.get(key):
            continue
        if key in ("LastModified", "LastContactTime"):
            newer = older(latest, response, key)
        else:
            live, rest = obj(latest.get(key)), obj(response.get(key))
            if timestamp(live.get("Timestamp")) and timestamp(rest.get("Timestamp")):
                newer = older(live, rest, "Timestamp")
            else:
                newer = older(latest, response, "LastModified")
        if not newer:
            if key in latest:
                merged[key] = latest[key]
            else:
                merged.pop(key, None)
    return merged


def current_trip_id(vehicle):
    trip = vehicle.get("CurrentTrip")
    return trip.get("Id") if isinstance(trip, dict) else trip


def parked(fleet):
    return bool(fleet) and all(
        car.values["driving"] is False
        and car.values["ignition"] is not True
        and car.values["moving"] is not True
        for car in fleet.values()
    )


def scheduled_at(seconds_from_now: float) -> datetime | None:
    """Čas monotónního časovače pro časovou entitu Home Assistantu."""
    try:
        return datetime.fromtimestamp(round(datetime.now(UTC).timestamp() + seconds_from_now), UTC)
    except (OverflowError, OSError, ValueError):
        return None


class ChytreAutoCoordinator(DataUpdateCoordinator[dict[str, Car]]):
    """Jeden WebSocket a společné načítání dat pro celý účet."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry, client: MojioClient):
        self._active_rest_interval, self._parked_rest_interval, self._socket_idle_seconds = (
            self._connection_intervals(entry)
        )
        super().__init__(
            hass,
            _LOGGER,
            name=DOMAIN,
            config_entry=entry,
            update_interval=self._active_rest_interval,
        )
        self.client = client
        self.connected = False
        self._socket: aiohttp.ClientWebSocketResponse | None = None
        self._socket_opened = 0.0
        self._socket_retry_deadline: float | None = None
        self._idle_watchdog = None
        self._last_live: dict[str, float] = {}
        self._next_reconnect = 0.0
        self._restart_requested = False
        self.last_silence_reconnect: dict[str, datetime] = {}
        self.last_idle_reconnect: datetime | None = None
        self.last_forced_reconnect: datetime | None = None
        self.last_rest_success: datetime | None = None
        self.rest_available = False
        self.ready = asyncio.Event()
        self._store = state_store(hass, entry)
        self._closed = False
        self._save_pending = False
        self.push_times: dict[str, datetime] = {}
        self.push_received: dict[str, datetime] = {}
        self.push_telemetry: dict[str, datetime] = {}
        self._next_details = 0.0
        self._trip_slots = asyncio.Semaphore(3)
        self.archive = Archive(hass, entry, client)
        self.socket_trace = SocketTrace(hass, entry.entry_id)
        self.socket_trace.configure(entry.options.get(CONF_SOCKET_TRACE, False))
        self._trip_check = {}
        self._trip_requested = {}
        self._finishing = {}
        self._mismatches = {}
        self._trip_tasks = {}
        self._trip_cache = {}
        self._retry_socket = asyncio.Event()
        self._failures = 0
        self.missing = set()
        self.device_error = False

    @staticmethod
    def _connection_intervals(entry: ConfigEntry) -> tuple[timedelta, timedelta, float]:
        options = entry.options
        return (
            timedelta(seconds=options.get(CONF_REST_ACTIVE_SECONDS, DEFAULT_REST_ACTIVE_SECONDS)),
            timedelta(seconds=options.get(CONF_REST_PARKED_SECONDS, DEFAULT_REST_PARKED_SECONDS)),
            options.get(CONF_SOCKET_IDLE_MINUTES, DEFAULT_SOCKET_IDLE_MINUTES) * 60,
        )

    async def async_update_options(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Přenastaví časovače běžící integrace po uložení voleb účtu."""
        self.socket_trace.configure(entry.options.get(CONF_SOCKET_TRACE, False), self.connected)
        active, parked_interval, idle = self._connection_intervals(entry)
        self._active_rest_interval = active
        self._parked_rest_interval = parked_interval
        self._reschedule()
        if idle != self._socket_idle_seconds:
            self._socket_idle_seconds = idle
            if self._socket is not None:
                self._check_idle_socket(self._socket)
        self.async_update_listeners()

    @property
    def socket_idle_minutes(self) -> float:
        return self._socket_idle_seconds / 60

    @property
    def next_rest_check(self) -> datetime | None:
        if self.config_entry.pref_disable_polling:
            return None
        # HA ukládá metodu cancel() plánované kontroly, ze které získáme skutečný termín.
        timer = getattr(self._unsub_refresh, "__self__", None)
        if isinstance(timer, asyncio.TimerHandle) and not timer.cancelled():
            return scheduled_at(timer.when() - self.hass.loop.time())
        return None

    @property
    def next_socket_reconnect(self) -> datetime | None:
        if self._idle_watchdog is not None and not self._restart_requested:
            check_in = self._idle_watchdog.when() - self.hass.loop.time()
            return scheduled_at(max(check_in, self._idle_reconnect_deadline() - monotonic()))
        if self._socket_retry_deadline is not None:
            return scheduled_at(self._socket_retry_deadline - self.hass.loop.time())
        return None

    def _interval(self, fleet):
        if self._failures:
            return timedelta(
                seconds=min(300, max(60 * 2 ** (self._failures - 1), self.client.retry_after()))
            )
        if not self.connected or self.missing or not parked(fleet):
            return self._active_rest_interval
        # Po dojezdu se čeká jen na dokončení konkrétní jízdy.
        upcoming = [self._trip_check.get(car, 0) - monotonic() for car in self._finishing]
        if upcoming:
            return min(self._parked_rest_interval, timedelta(seconds=max(60, min(upcoming))))
        return self._parked_rest_interval

    def _reschedule(self) -> None:
        interval = self._interval(self.data)
        if self.update_interval != interval:
            self.update_interval = interval
            if not self._closed and not self.hass.is_stopping and self._listeners:
                self._schedule_refresh()

    def _invalidate_trips(self, car):
        self.archive.live_result(car, True)
        self._trip_cache.pop(car, None)
        self._trip_tasks.pop(car, None)

    def _finish_trip(self, car, last):
        self._finishing[car] = (last.get("Id"), 0)
        self._trip_check[car] = 0
        self._invalidate_trips(car)

    async def recent_trips(self, car, count, *, fresh=False):
        """Dotazy karet a koordinátoru sdílejí jen surová data jednoho vozu."""
        if not fresh and (cached := self._trip_cache.get(car)):
            size, expires, rows = cached
            if expires > monotonic() and size >= count:
                return rows[:count]
        running = self._trip_tasks.get(car)
        if not running or running[0] < count:

            async def fetch():
                try:
                    async with self._trip_slots:
                        rows = await self.client.trips(car, count)
                        validate_trips(car, rows)
                    if self._trip_tasks.get(car, (None, None))[1] is asyncio.current_task():
                        self._trip_cache[car] = (count, monotonic() + 8, rows)
                    return rows
                finally:
                    if self._trip_tasks.get(car, (None, None))[1] is asyncio.current_task():
                        self._trip_tasks.pop(car, None)

            task = self.config_entry.async_create_background_task(
                self.hass, fetch(), "Načtení jízd Mojio", eager_start=False
            )
            self._trip_tasks[car] = (count, task)
        else:
            task = running[1]
        rows = await asyncio.shield(task)
        return rows if len(rows) <= count else rows[:count]

    async def async_prepare(self) -> None:
        """Při další aktivaci vystaví entity ještě před připojením k Mojio."""
        await self.archive.prepare()
        stored = await self._store.async_load()
        if stored is not None:
            fleet, self.push_times = restore(stored, self.config_entry.unique_id)
            if fleet:
                self.missing = {
                    car for car in fleet if stored["cars"][car].get("pending_confirmation")
                }
                self.async_set_updated_data(fleet)
                return
        await self.async_config_entry_first_refresh()

    def _snapshot(self) -> JSON:
        self._save_pending = False
        saved = snapshot(self.config_entry.unique_id, self.data, self.push_times)
        for car in self.missing & saved["cars"].keys():
            saved["cars"][car]["pending_confirmation"] = True
        return saved

    def _schedule_save(self) -> None:
        # Zprávy za jízdy nezapisujeme jednotlivě ani neodsouváme zápis donekonečna.
        if not self._closed and not self._save_pending:
            self._save_pending = True
            self._store.async_delay_save(self._snapshot, 60 if self.data else 0)

    async def async_close(self) -> None:
        # Zápis před novým načtením musí počkat i na případný rozpracovaný zápis.
        self._closed = True
        self._cancel_idle_watchdog()
        await self.socket_trace.async_close()
        await self.archive.close()
        await self._store.async_save(self._snapshot())

    async def _last_trip(self, vehicle: JSON, previous: JSON) -> JSON:
        car = vehicle["Id"]
        self._trip_requested[car] = vehicle.get("LastTripId")
        try:
            trips = await self.recent_trips(car, HEAD, fresh=True)
        except InvalidAuth:
            raise
        except MojioError:
            self.archive.failed(car)
            trips = None
        ok = trips is not None and await self.archive.head(car, trips)
        trip = next(
            (t for t in trips or [] if t.get("Completed") is True and not t.get("Deleted")), {}
        )
        changed = trip.get("Id") != previous.get("Id")
        expected = vehicle.get("LastTripId")
        mismatch = expected and expected != trip.get("Id")
        if ok and mismatch and driving(vehicle, datetime.now(UTC)) is False:
            self.archive.failed(car)
        if not ok or mismatch:
            failures = self._mismatches[car] = min(self._mismatches.get(car, 0) + 1, 5)
            delay = min(1800, 120 * 2 ** (failures - 1))
        else:
            self._mismatches.pop(car, None)
            delay = 300 if changed else 21600 if expected else 1800
        if car in self._finishing:
            last, attempts = self._finishing[car]
            if (ok and trip and trip.get("Id") != last) or attempts >= 3:
                self._finishing.pop(car, None)
            else:
                delay = (60, 120, 300)[attempts]
                self._finishing[car] = (last, attempts + 1)
        self._trip_check[car] = monotonic() + delay
        if not ok:
            return previous
        previous_removed = any(
            t.get("Deleted") and t.get("Id") == previous.get("Id") for t in trips
        )
        if not previous_removed and (
            not trip or (changed and older(trip, previous, "StartTimestamp"))
        ):
            return previous
        if not changed:
            trip = {**previous, **trip}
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
            self.rest_available = False
            raise ConfigEntryAuthFailed from None
        except MojioError as err:
            if self.data and self.rest_available:
                _LOGGER.warning("Mojio není dostupné, ponechávám poslední známá měření.")
            self.rest_available = False
            self._failures = min(self._failures + 1, 4)
            self.update_interval = self._interval(self.data)
            if not self.data:
                raise UpdateFailed(str(err)) from None
            return {key: car.expire_motion() for key, car in self.data.items()}

        if self.ready.is_set() and not self.rest_available:
            self._retry_socket.set()
        self.ready.set()
        self.rest_available = True
        self.last_rest_success = datetime.now(UTC)
        self._failures = 0
        self.update_interval = self._interval(fleet)
        for car_id, car in fleet.items():
            if car_id in self.missing:
                continue
            self.archive.capture(car_id, car)
            self.archive.resume(car_id)
        self.archive.resume(ACTIVITIES)
        if fleet != self.data:
            self._schedule_save()
        return fleet

    async def _devices(self) -> dict[str, JSON] | None:
        try:
            devices = await self.client.devices()
            self.device_error = False
        except InvalidAuth:
            raise
        except MojioError:
            self.device_error = True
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
            if not await self.archive.head(ACTIVITIES, rows):
                return None
            return activities_by_car(rows)
        except InvalidAuth:
            raise
        except MojioError:
            self.archive.failed(ACTIVITIES)
            _LOGGER.debug("Události se nepodařilo obnovit.")
            return None

    async def _refresh_fleet(self) -> dict[str, Car]:
        previous = self.data or {}
        vehicles = await self.client.vehicles()
        absent = previous.keys() - {v["Id"] for v in vehicles}
        # Neočekávanou absenci ověřit při druhém úspěšném načtení.
        deleted = getattr(self.client, "deleted_vehicles", set())
        missing = absent - deleted - self.missing
        if missing != self.missing:
            self._schedule_save()
        self.missing = missing
        for key in absent:
            self._invalidate_trips(key)
            await self.archive.pause(key)
        for v in vehicles:
            key = v["Id"]
            if old := previous.get(key):
                state = merge_vehicle(old.vehicle, v, partial=False)
                if old.values["driving"] is True and driving(state, datetime.now(UTC)) is False:
                    self._finish_trip(key, old.trip)
                if v.get("LastTripId") != self._trip_requested.get(key):
                    self._mismatches.pop(key, None)
                    self._invalidate_trips(key)
                elif current_trip_id(state) != current_trip_id(old.vehicle) or (
                    driving(state, datetime.now(UTC)) != old.values["driving"]
                ):
                    self._invalidate_trips(key)
        details_due = monotonic() + 1 >= self._next_details
        trips = {key: car.trip for key, car in previous.items()}
        changed = [
            v
            for v in vehicles
            if not self.ready.is_set()
            or v["Id"] not in previous
            or (v.get("LastTripId") and v["LastTripId"] != self._trip_requested.get(v["Id"]))
            or monotonic() + 1 >= self._trip_check.get(v["Id"], 0)
        ]
        devices = None
        activities = None
        if details_due or any(
            v["Id"] not in previous
            or v.get("LastTripId") != previous[v["Id"]].vehicle.get("LastTripId")
            for v in changed
        ):
            devices, activities = await asyncio.gather(self._devices(), self._activities())
        if changed:
            results = await asyncio.gather(
                *(self._last_trip(v, trips.get(v["Id"], {})) for v in changed)
            )
            trips.update((v["Id"], t) for v, t in zip(changed, results, strict=True))

        # Zpráva WebSocketu mohla dorazit i během načítání doplňkových údajů.
        fleet = {key: previous[key].expire_motion() for key in self.missing}
        driving_ids: set[str] = set()
        for vehicle in vehicles:
            car_id = vehicle["Id"]
            old = (self.data or {}).get(car_id)
            if old:
                if old is not previous.get(car_id) and car_id in previous:
                    vehicle = concurrent_snapshot(previous[car_id].vehicle, old.vehicle, vehicle)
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
        if details_due or devices is not None or activities is not None:
            self._next_details = (
                monotonic()
                + (PARKED_DETAILS_INTERVAL if parked(fleet) else DETAILS_INTERVAL).total_seconds()
            )
        if not parked(fleet):
            self._next_details = min(
                self._next_details, monotonic() + DETAILS_INTERVAL.total_seconds()
            )
        for removed in previous.keys() - fleet.keys():
            self._invalidate_trips(removed)
            for mapping in (
                self._trip_requested,
                self._trip_check,
                self._finishing,
                self._mismatches,
                self.push_received,
                self.push_telemetry,
            ):
                mapping.pop(removed, None)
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
        self.last_silence_reconnect.update(dict.fromkeys(silent, datetime.now(UTC)))
        self._restart_socket(socket, "rest_reports_driving", vehicles=sorted(silent))

    def _cancel_idle_watchdog(self) -> None:
        if self._idle_watchdog is not None:
            self._idle_watchdog.cancel()
            self._idle_watchdog = None

    def _idle_reconnect_deadline(self) -> float:
        last_useful = max(self._last_live.values(), default=self._socket_opened)
        return max(last_useful + self._socket_idle_seconds, self._next_reconnect)

    def _check_idle_socket(self, socket: aiohttp.ClientWebSocketResponse) -> None:
        # Starý časovač nesmí ovlivnit spojení otevřené po mezitím provedené obnově.
        if socket is not self._socket:
            return
        self._cancel_idle_watchdog()
        if socket.closed or self._restart_requested or self._closed or self.hass.is_stopping:
            return
        remaining = self._idle_reconnect_deadline() - monotonic()
        if remaining > 0:
            self._idle_watchdog = self.hass.loop.call_later(remaining, self._check_idle_socket, socket)
            return
        self.last_idle_reconnect = datetime.now(UTC)
        self._restart_socket(socket, "account_telemetry_idle")

    def _restart_socket(self, socket: aiohttp.ClientWebSocketResponse, reason: str, **fields) -> None:
        self.last_forced_reconnect = datetime.now(UTC)
        self._restart_requested = True
        self._next_reconnect = monotonic() + RECONNECT_COOLDOWN_SECONDS
        self.socket_trace.record("reconnect_requested", reason=reason, **fields)
        _LOGGER.info(
            "Obnovuji WebSocket Mojio po delším tichu na účtu."
            if reason == "account_telemetry_idle"
            else "REST potvrdil jízdu bez živých dat, obnovuji spojení s Mojio."
        )
        # Ukončení odblokuje čtení v _listen. Nové spojení naváže pouze run_socket.
        self.config_entry.async_create_background_task(
            self.hass, socket.close(), "Obnovení WebSocketu Mojio"
        )

    def _set_connected(self, connected: bool, *, preserve_interval: bool = False) -> None:
        if self.connected != connected:
            self.connected = connected
            if not preserve_interval:
                self._reschedule()
            self.async_update_listeners()

    def _request_refresh(self) -> None:
        self.config_entry.async_create_task(
            self.hass, self.async_request_refresh(), "Kontrola vozidel Mojio"
        )

    def _handle_message(self, message: JSON) -> tuple[str, int]:
        car_id = message.get("Id")
        if not isinstance(car_id, str) or not car_id:
            return "invalid_vehicle_id", 0
        old = self.data.get(car_id)
        if self._closed:
            return "unloading", 0
        received_at = datetime.now(UTC)
        if old is not None:
            self.push_received[car_id] = received_at
        if car_id in self.missing or not self.last_update_success:
            return "vehicle_unavailable", 0
        if not old or message.get("Deleted"):
            self._request_refresh()
            return "vehicle_refresh_requested", 0
        vehicle = merge_vehicle(old.vehicle, message, partial=True)
        delayed = {}
        for key in ARCHIVED_VEHICLE_FIELDS:
            if key not in message:
                continue
            previous = old.vehicle.get(key)
            incoming = obj(message[key])
            if vehicle is old.vehicle or (
                vehicle.get(key) is previous and older(incoming, obj(previous), "Timestamp")
            ):
                delayed[key] = incoming
            elif previous is None and (old_time := old.values.get(READING_CLOCKS.get(key))):
                # Po restartu mohou být poslední hodnoty uložené bez původního objektu Mojio.
                if (incoming_time := timestamp(incoming.get("Timestamp"))) and incoming_time < old_time:
                    delayed[key] = incoming
        queued = self.archive.capture_delayed(car_id, delayed, received_at) if delayed else 0
        if vehicle is old.vehicle:
            return "older_vehicle_snapshot", queued
        if not any(
            key not in ("Id", "LastModified") and vehicle.get(key) != old.vehicle.get(key)
            for key in message
        ):
            return "unchanged", queued
        car = replace(old, vehicle=vehicle)
        car.keep_readings(old, source="websocket")
        self.push_times[car_id] = received_at
        useful = any(
            car.values[key] != old.values[key]
            for key in (
                "last_contact",
                "position_time",
                "speed_time",
                "heading_time",
                "status",
                "ignition",
                "parked",
                "driving",
                "odometer",
                "rpm",
            )
        )
        if useful:
            self._last_live[car_id] = monotonic()
            self.push_telemetry[car_id] = received_at
        self.archive.capture(car_id, car)
        self.data = {**self.data, car_id: car}
        self._schedule_save()
        changed_trip = vehicle.get("LastTripId") != old.vehicle.get("LastTripId")
        transition = any(car.values[key] != old.values[key] for key in ("driving", "ignition"))
        current_changed = current_trip_id(vehicle) != current_trip_id(old.vehicle)
        if changed_trip or transition or current_changed:
            self._invalidate_trips(car_id)
        if old.values["driving"] is True and car.values["driving"] is False:
            self._finish_trip(car_id, old.trip)
        if changed_trip or transition or current_changed:
            self._next_details = 0
            self._reschedule()
            self._request_refresh()
        # Průběžná telemetrie neodsouvá termín kontroly REST.
        self.async_update_listeners()
        return ("telemetry_applied" if useful else "state_applied"), queued

    async def _listen(self) -> None:
        self.socket_trace.record("socket_connecting")
        async with await self.client.connect() as socket:
            self._socket = socket
            self._socket_opened = monotonic()
            self._last_live.clear()
            self._check_idle_socket(socket)
            self._set_connected(True)
            self.socket_trace.record("socket_connected")
            async for msg in socket:
                if msg.type not in (aiohttp.WSMsgType.TEXT, aiohttp.WSMsgType.BINARY):
                    continue
                outcomes = [] if self.socket_trace.enabled else None
                self.socket_trace.record(
                    "message", msg.data, frame=msg.type.name.lower(), outcomes=outcomes
                )
                try:
                    data = json.loads(msg.data)
                except ValueError, RecursionError:
                    continue
                for index, item in enumerate(data if isinstance(data, list) else [data]):
                    queued = 0
                    try:
                        reason, queued = (
                            self._handle_message(item) if isinstance(item, dict) else ("invalid_item", 0)
                        )
                    except (ValueError, TypeError, OverflowError, RecursionError):
                        reason = "invalid_item"
                        _LOGGER.debug("Neplatná zpráva vozidla byla přeskočena.")
                    if outcomes is not None:
                        if index < 64:
                            outcomes.append({"result": reason, "delayed_samples_queued": queued})
                        elif index == 64:
                            outcomes.append({"result": "additional_results_omitted"})

    async def run_socket(self) -> None:
        if not self.ready.is_set():
            await self.async_refresh()
            await self.ready.wait()
        delay = 5
        while not self._closed and not self.hass.is_stopping:
            self._retry_socket.clear()
            try:
                await self._listen()
            except InvalidAuth:
                self.socket_trace.record("socket_error", error="InvalidAuth")
                self.config_entry.async_start_reauth(self.hass)
                return
            except (MojioError, aiohttp.ClientError, OSError, ValueError) as err:
                self.socket_trace.record("socket_error", error=type(err).__name__)
                _LOGGER.debug("WebSocket není dostupný, pokračuje pravidelné načítání.")
            finally:
                self._cancel_idle_watchdog()
                was_connected = self.connected
                if was_connected:
                    self.socket_trace.record("socket_disconnected", close_code=self._socket.close_code)
                self._socket = None
                self._set_connected(False, preserve_interval=self._restart_requested)
                if not was_connected:
                    # Pokud náhrada po řízené obnově selhala, začne obvyklá kontrola při výpadku.
                    self._reschedule()
            if self._closed or self.hass.is_stopping:
                return
            if self._restart_requested:
                # Řízená obnova nepotřebuje další požadavek REST.
                self._restart_requested = False
                delay = 5
                continue
            if was_connected:
                self._request_refresh()
                if monotonic() - self._socket_opened > 60:
                    delay = 5
            try:
                async with asyncio.timeout(max(delay, self.client.retry_after("socket"))) as retry:
                    self._socket_retry_deadline = retry.when()
                    self.async_update_listeners()
                    await self._retry_socket.wait()
                delay = 5
            except TimeoutError:
                delay = min(delay * 2, 300)
            finally:
                self._socket_retry_deadline = None
                if not self._closed and not self.hass.is_stopping:
                    self.async_update_listeners()


type ChytreAutoEntry = ConfigEntry[ChytreAutoCoordinator]
