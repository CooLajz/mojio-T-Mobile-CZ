"""Načtení starších cest po stránkách a ukládání skutečných měření."""

import asyncio
import logging
import sqlite3
from bisect import bisect_left
from collections import OrderedDict, deque
from dataclasses import dataclass
from datetime import UTC, datetime
from itertools import batched
from time import monotonic
from uuid import uuid4
from zlib import error as CompressionError

from homeassistant.exceptions import ConfigEntryError, HomeAssistantError

from .api import InvalidAuth, MojioError
from .data import KM, KPH, METERS, coordinates, heading_reading, measurement, number, obj, timestamp
from .heatmap import HeatmapStore
from .trip_store import ACTIVITIES, PAGE, ArchiveError, TripStore

_LOGGER = logging.getLogger(__name__)
STORAGE_ERRORS = (sqlite3.Error, OSError, ArchiveError, ValueError, CompressionError)
RECENT_DELAYED_SAMPLES = 512


@dataclass(frozen=True, slots=True)
class DelayedSample:
    row: tuple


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
    yield from sample_rows(data.values, data.vehicle)


def sample_rows(v, vehicle):
    if (t := v.get("speed_time")) and number(v.get("speed")) is not None and v["speed"] >= 0:
        yield (t.timestamp(), v["speed"], None, None, None, None, None, None)
    lat, lon = number(v.get("latitude")), number(v.get("longitude"))
    if (t := v.get("position_time")) and lat is not None and lon is not None and (lat or lon):
        yield (t.timestamp(), None, lat, lon, number(v.get("accuracy")), None, None, None)
    if (t := v.get("heading_time")) and v.get("heading") is not None:
        yield (t.timestamp(), None, None, None, None, None, None, v["heading"])
    values = counters(vehicle)
    if (t := values["fuel_time"]) and values["fuel_total_l"] is not None:
        yield (t.timestamp(), None, None, None, None, values["fuel_total_l"], None, None)
    if (t := values["odometer_time"]) and values["odometer_km"] is not None:
        yield (t.timestamp(), None, None, None, None, None, values["odometer_km"], None)


def delayed_samples(vehicle):
    """Použije jen hodnoty, jednotky a časy z doručeného měření."""
    location = obj(vehicle.get("Location"))
    speed = obj(vehicle.get("Speed"))
    lat, lon = coordinates(location)
    heading, heading_time = heading_reading(vehicle, location)
    yield from sample_rows(
        {
            "speed": measurement(speed, KPH),
            "speed_time": timestamp(speed.get("Timestamp")),
            "latitude": lat,
            "longitude": lon,
            "position_time": timestamp(location.get("Timestamp")),
            "accuracy": measurement(location.get("Accuracy"), METERS),
            "heading": heading,
            "heading_time": heading_time,
        },
        vehicle,
    )


class Archive:
    def __init__(self, hass, entry, client):
        self.hass = hass
        self.entry = entry
        self.client = client
        self.store = TripStore.for_entry(hass, entry)
        self.heatmap = HeatmapStore(self.store)
        self._heat_tasks = {}
        self._heat_errors = set()
        self._heat_resetting = set()
        self._heat_slot = asyncio.Lock()
        self._active = {}
        self._checked = set()
        self._retry = {}
        self._slots = asyncio.Semaphore(1)
        self._last = {}
        self._recent_delayed = {}
        self._buffer = {}
        self._timer = None
        self._lock = asyncio.Lock()
        self._closed = False
        self._flush_lock = asyncio.Lock()
        self._failed = set()
        self._live_errors = set()
        self._last_attempt = {}
        self._last_change = {}
        self._write_errors = set()
        self._revision = {}
        self._details = {}

        self.dropped = {}
        self._page_generation = {}

    def revision(self, car):
        if car not in self._revision:
            self._revision[car] = uuid4().hex
        return self._revision[car]

    async def edit_book(self, car, *args):
        try:
            data, _ = await self.write(self.store.edit_book, car, *args)
        except ValueError as err:
            raise HomeAssistantError(str(err)) from err
        except STORAGE_ERRORS as err:
            raise HomeAssistantError("Úpravu knihy jízd nelze uložit.") from err
        # Štítky jsou sdílené pro všechna vozidla přihlášeného účtu.
        if args[0] in ("save_tag", "delete_tag"):
            self._revision.clear()
        else:
            self._revision.pop(car, None)
            self._details.pop(car, None)
        return data

    def mark_details(self, car, trips):
        """Krátkodobá verze detailu pro každou otevřenou jízdu, bez ukládání trasy."""
        details = self._details.setdefault(car, OrderedDict())
        for trip in trips:
            key = trip["trip_id"]
            start, end = timestamp(trip["trip_start"]), timestamp(trip["trip_end"])
            if not start or not end:
                continue
            bounds = start.timestamp(), end.timestamp()
            previous = details.pop(key, None)
            if not previous or previous[:2] != bounds:
                previous = (*bounds, uuid4().hex)
            details[key] = previous
            trip["history_key"] = previous[2]
            if len(details) > 256:
                details.popitem(last=False)

    def _invalidate_measurements(self, car, times):
        details = self._details.get(car)
        if not details:
            return
        times.sort()
        for key, (start, end, _) in list(details.items()):
            i = bisect_left(times, start)
            if i < len(times) and times[i] <= end:
                del details[key]

    def status(self, car):
        return {
            "sync_error": car in self._failed,
            "live_error": car in self._live_errors,
            "last_attempt": self._last_attempt.get(car),
            "last_change": self._last_change.get(car),
            "import_error": car in self._retry,
            "write_error": car in self._write_errors,
            "dropped_samples": self.dropped.get(car, 0),
        }

    def live_result(self, car, ok):
        if ok:
            self._live_errors.discard(car)
        else:
            self._live_errors.add(car)

    def failed(self, car):
        self._last_attempt[car] = datetime.now(UTC).isoformat()
        self._failed.add(car)

    async def resync(self, car, bounds):
        if self._closed or self.hass.is_stopping:
            raise HomeAssistantError("Archiv jízd se vypíná.")
        try:
            await self.write(self.store.resync, car, bounds)
        except STORAGE_ERRORS as err:
            raise HomeAssistantError("Kontrolu historie nelze naplánovat.") from err
        self._invalidate_cursor(car)
        self.resume(car)

    def _invalidate_cursor(self, car):
        self._checked.discard(car)
        self._page_generation[car] = self._page_generation.get(car, 0) + 1

    async def _page(self, car, rows, cursor=None):
        changed_ids = set()
        changed = await self.write(self.store.save_page, car, rows, cursor, changed_ids)
        if details := self._details.get(car):
            for key in list(details):
                if key in changed_ids or (changed_ids and key.startswith("journey:")):
                    del details[key]
        if changed:
            self._last_change[car] = datetime.now(UTC).isoformat()
            self._revision[car] = uuid4().hex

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
        except ArchiveError as err:
            raise HomeAssistantError(str(err)) from err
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
            await self._page(car, rows)
        except (MojioError, *STORAGE_ERRORS):
            self.failed(car)
            _LOGGER.warning(
                "Poslední záznamy nebylo možné uložit do archivu. Uložená data zůstala zachována."
            )
            return False
        self._last_attempt[car] = datetime.now(UTC).isoformat()
        self._failed.discard(car)
        self._invalidate_cursor(car)
        return True

    async def pause(self, car):
        """Bez potvrzeného přístupu už nestahujte další stránky."""
        self._recent_delayed.pop(car, None)
        if (task := self._active.get(car)) and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    def resume(self, car):
        if self._closed or car in self._checked or monotonic() < self._retry.get(car, 0):
            return
        if car not in self._active or self._active[car].done():
            self._active[car] = self.entry.async_create_background_task(
                self.hass, self._backfill(car), "Import historie Mojio"
            )

    async def _backfill(self, car):
        recent = deque(maxlen=8)
        try:
            while not self._closed and not self.hass.is_stopping:
                generation = self._page_generation.get(car)
                cursor = await self.hass.async_add_executor_job(self.store.cursor, car)
                if cursor is None:
                    if generation != self._page_generation.get(car):
                        continue
                    self._retry.pop(car, None)
                    self._checked.add(car)
                    return
                # Jedno opakování po posunu událostí je očekávané. Opakující se
                # cyklus nesmí udržovat účet v nekonečné smyčce požadavků.
                if recent.count(cursor[1:]) >= 2:
                    raise MojioError("Nelze ověřit návaznost historie.")
                recent.append(cursor[1:])
                async with self._slots:
                    await asyncio.sleep(1)
                    if car == ACTIVITIES:
                        rows = await self.client.activities(PAGE, skip=cursor[2])
                    else:
                        rows = await self.client.trips(car, PAGE, before=cursor[1], skip=cursor[2])
                    await self._page(car, rows, cursor)
                    self._retry.pop(car, None)
        except InvalidAuth:
            self.entry.async_start_reauth(self.hass)
        except (MojioError, *STORAGE_ERRORS):
            _LOGGER.warning(
                "Import historie se přerušil. Další pokus proběhne při první kontrole po pěti minutách."
            )
            self._retry[car] = monotonic() + 300

    def start_heatmap(self, car, now):
        if self._closed or self.hass.is_stopping:
            raise HomeAssistantError("Archiv jízd se vypíná.")
        if car in self._heat_resetting:
            raise HomeAssistantError("Právě probíhá reset heatmapy.")
        if self.heatmap_running(car):
            return
        self._heat_errors.discard(car)
        self._heat_tasks[car] = self.entry.async_create_background_task(
            self.hass, self._update_heatmap(car, now), "Přepočet heatmapy jízd"
        )

    def heatmap_running(self, car):
        task = self._heat_tasks.get(car)
        return bool(task and not task.done())

    async def reset_heatmap(self, car):
        if self._closed or self.hass.is_stopping:
            raise HomeAssistantError("Archiv jízd se vypíná.")
        if car in self._heat_resetting:
            raise HomeAssistantError("Právě probíhá reset heatmapy.")
        self._heat_resetting.add(car)
        try:
            if self.heatmap_running(car):
                await asyncio.shield(self._heat_tasks[car])
            if self._closed:
                raise HomeAssistantError("Archiv jízd se vypíná.")
            await self.write(self.heatmap.reset, car)
            self._heat_errors.discard(car)
        except STORAGE_ERRORS as err:
            raise HomeAssistantError("Heatmapu jízd se nepodařilo resetovat.") from err
        finally:
            self._heat_resetting.discard(car)

    async def read_heatmap(self, car, *args):
        data = await self.read(self.heatmap.read, car, *args)
        return {
            **data,
            "running": self.heatmap_running(car),
            "failed": car in self._heat_errors,
        }

    async def _update_heatmap(self, car, now):
        try:
            async with self._heat_slot:
                await self.flush()
                run = self.hass.async_add_executor_job
                zone = now.tzinfo
                revision = await run(self.heatmap.visibility, car)
                rebuild, ids = await run(self.heatmap.plan, car, zone)
                patches = []
                for batch in batched(ids, 24, strict=False):
                    patches.append(await run(self.heatmap.calculate, car, batch, zone))
                # Změna viditelnosti počká na další výslovné spuštění akce.
                if await run(self.heatmap.visibility, car) != revision:
                    return
                routes = await run(self.heatmap.prepare_routes, car, rebuild, patches)
                await self.write(
                    self.heatmap.publish, car, zone, rebuild, patches, routes, revision
                )
        except STORAGE_ERRORS:
            self._heat_errors.add(car)
            _LOGGER.warning("Přepočet heatmapy se nezdařil. Předchozí výsledek zůstal uložený.")

    def capture(self, car, data):
        if self._closed:
            return
        last = self._last.setdefault(car, {})
        for row in samples(data):
            # Čas a hodnota jen dané veličiny, GPS je jedna dvojice.
            kind = next(i for i, value in enumerate(row[1:]) if value is not None)
            if last.get(kind) == row:
                continue
            last[kind] = row
            self._buffer.setdefault(car, []).append(row)
        if self._buffer:
            self._schedule_flush()

    def capture_delayed(self, car, vehicle, received_at):
        if self._closed:
            return 0
        recent = self._recent_delayed.setdefault(car, OrderedDict())
        queued = 0
        for row in delayed_samples(vehicle):
            if row[0] > received_at.timestamp() + 300 or row in recent:
                continue
            recent[row] = None
            if len(recent) > RECENT_DELAYED_SAMPLES:
                recent.popitem(last=False)
            self._buffer.setdefault(car, []).append(DelayedSample(row))
            queued += 1
        if queued:
            self._schedule_flush()
        return queued

    def _schedule_flush(self):
        if self._timer is None and not self._closed:
            self._timer = self.hass.loop.call_later(30, self._start_flush)

    def _start_flush(self):
        self._timer = None
        if not self._closed and self._buffer:
            self.entry.async_create_task(self.hass, self.flush(), "Uložení průběhu jízdy")

    async def flush(self):
        # I druhý čtenář musí počkat na již vyjmutou dávku. Zrušení volajícího
        # (např. přepočtu) nesmí zrušit práci s ostatními vozy v dávce.
        async with self._flush_lock:
            if not self._buffer:
                return
            if self._timer:
                self._timer.cancel()
                self._timer = None
            groups, self._buffer = self._buffer, {}
            task = asyncio.create_task(self._commit(groups))
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                await task
                raise

    async def _commit(self, groups):
        for car, batch in groups.items():
            try:
                times = []
                samples, backlog = [], []
                for sample in batch:
                    if isinstance(sample, DelayedSample):
                        backlog.append(sample.row)
                    else:
                        samples.append(sample)
                if await self.write(self.store.save_samples, car, samples, times, backlog):
                    self._invalidate_measurements(car, times)
                    self._revision[car] = uuid4().hex
            except STORAGE_ERRORS:
                pending = batch + self._buffer.get(car, [])
                lost = max(0, len(pending) - 10000)
                self._buffer[car] = pending[-10000:]
                if lost:
                    self.dropped[car] = self.dropped.get(car, 0) + lost
                    _LOGGER.error("Fronta archivu je plná. Počet vyřazených měření: %d", lost)
                    self._last.pop(car, None)
                    self._recent_delayed.pop(car, None)
                if not self._closed and car not in self._write_errors:
                    _LOGGER.warning("Zápis měření selhal. Další pokus proběhne za 30 sekund.")
                self._write_errors.add(car)
                self._schedule_flush()
            else:
                self._write_errors.discard(car)

    async def close(self, _event=None):
        self._closed = True
        if self._timer:
            self._timer.cancel()
        tasks = [*self._active.values(), *self._heat_tasks.values()]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await self.flush()
        if self._buffer:
            _LOGGER.error(
                "Při ukončení se nepodařilo uložit %d měření.", sum(map(len, self._buffer.values()))
            )
