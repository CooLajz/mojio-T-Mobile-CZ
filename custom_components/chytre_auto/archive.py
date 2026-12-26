"""Načtení starších cest po stránkách a ukládání skutečných měření."""

import asyncio
import logging
import sqlite3
from time import monotonic

from homeassistant.exceptions import ConfigEntryError, HomeAssistantError

from .api import MojioError
from .data import KM, measurement, number, obj, timestamp
from .trip_store import ACTIVITIES, PAGE, ArchiveError, TripStore

_LOGGER = logging.getLogger(__name__)
STORAGE_ERRORS = (sqlite3.Error, OSError, ArchiveError, ValueError)


def counters(vehicle):
    fuel = obj(vehicle.get("VirtualFuelConsumption"))
    odo = obj(vehicle.get("Odometer"))
    return {
        "fuel_total_l": measurement(fuel, {"Liter": 1, "Liters": 1}),
        "fuel_time": timestamp(fuel.get("Timestamp")),
        "odometer_km": measurement(odo, KM),
        "odometer_time": timestamp(odo.get("Timestamp")),
    }


def samples(data):
    v = data.values
    if (t := v.get("speed_time")) and number(v.get("speed")) is not None and v["speed"] >= 0:
        yield (t.timestamp(), v["speed"], None, None, None, None, None, None)
    lat, lon = number(v.get("latitude")), number(v.get("longitude"))
    if (t := v.get("position_time")) and lat is not None and lon is not None and (lat or lon):
        yield (t.timestamp(), None, lat, lon, number(v.get("accuracy")), None, None, None)
    if (t := v.get("heading_time")) and v.get("heading") is not None:
        yield (t.timestamp(), None, None, None, None, None, None, v["heading"])
    values = counters(data.vehicle)
    if (t := values["fuel_time"]) and values["fuel_total_l"] is not None:
        yield (t.timestamp(), None, None, None, None, values["fuel_total_l"], None, None)
    if (t := values["odometer_time"]) and values["odometer_km"] is not None:
        yield (t.timestamp(), None, None, None, None, None, values["odometer_km"], None)


class Archive:
    def __init__(self, hass, entry, client):
        self.hass = hass
        self.entry = entry
        self.client = client
        self.store = TripStore.for_entry(hass, entry)
        self._active = {}
        self._checked = set()
        self._retry = {}
        self._slots = asyncio.Semaphore(1)
        self._last = {}
        self._buffer = {}
        self._timer = None
        self._lock = asyncio.Lock()
        self._closed = False

    async def prepare(self):
        try:
            await self.hass.async_add_executor_job(self.store.prepare)
        except STORAGE_ERRORS as err:
            raise ConfigEntryError(
                "Archiv jízd nelze otevřít. Zkontrolujte soubor, verzi a účet."
            ) from err

    async def read(self, func, *args):
        try:
            return await self.hass.async_add_executor_job(func, *args)
        except STORAGE_ERRORS as err:
            raise HomeAssistantError("Místní archiv jízd nelze přečíst.") from err

    async def write(self, func, *args):
        # Při zrušení úlohy počkáme na konec transakce. Po odebrání účtu
        # nesmí zůstat spuštěný zápis do jeho archivu.
        async with self._lock:
            task = self.hass.async_add_executor_job(func, *args)
            try:
                return await asyncio.shield(task)
            except asyncio.CancelledError:
                await task
                raise

    async def head(self, car, rows):
        try:
            await self.write(self.store.save_page, car, rows)
        except (MojioError, *STORAGE_ERRORS):
            _LOGGER.warning(
                "Poslední záznamy nebylo možné uložit do archivu. Uložená data zůstala zachována."
            )
            return False
        self._checked.discard(car)
        return True

    def resume(self, car):
        if self._closed or car in self._checked or monotonic() < self._retry.get(car, 0):
            return
        if car not in self._active or self._active[car].done():
            self._active[car] = self.entry.async_create_background_task(
                self.hass, self._backfill(car), "Import historie Mojio"
            )

    async def _backfill(self, car):
        try:
            while not self._closed and not self.hass.is_stopping:
                cursor = await self.hass.async_add_executor_job(self.store.cursor, car)
                if cursor is None:
                    self._checked.add(car)
                    return
                async with self._slots:
                    await asyncio.sleep(1)
                    if car == ACTIVITIES:
                        rows = await self.client.activities(PAGE, skip=cursor[2])
                    else:
                        rows = await self.client.trips(car, PAGE, before=cursor[1], skip=cursor[2])
                    await self.write(self.store.save_page, car, rows, cursor)
        except (MojioError, *STORAGE_ERRORS):
            _LOGGER.warning("Import historie se přerušil. Další pokus proběhne za pět minut.")
            self._retry[car] = monotonic() + 300

    def capture(self, car, data):
        if self._closed:
            return
        batch = tuple(samples(data))
        if not batch or self._last.get(car) == batch:
            return
        self._last[car] = batch
        self._buffer.setdefault(car, []).extend(batch)
        if self._timer is None:
            self._timer = self.hass.loop.call_later(30, self._start_flush)

    def _start_flush(self):
        self._timer = None
        if not self._closed:
            self.entry.async_create_task(self.hass, self.flush(), "Uložení průběhu jízdy")

    async def flush(self):
        groups, self._buffer = self._buffer, {}
        for car, batch in groups.items():
            try:
                await self.write(self.store.save_samples, car, batch)
            except STORAGE_ERRORS:
                _LOGGER.warning("Měření nebylo možné zapsat do archivu.")
                self._buffer[car] = (batch + self._buffer.get(car, []))[-10000:]

    async def close(self, _event=None):
        self._closed = True
        if self._timer:
            self._timer.cancel()
        for task in self._active.values():
            task.cancel()
        await asyncio.gather(*self._active.values(), return_exceptions=True)
        await self.flush()
