"""Zavedení integrace do Home Assistantu bez připojení k účtu Mojio."""

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from aiohttp import web
from aiohttp.test_utils import TestServer
from homeassistant import bootstrap, loader
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import EVENT_STATE_CHANGED
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er

from custom_components.chytre_auto import DOMAIN
from custom_components.chytre_auto.api import MojioClient, MojioError
from custom_components.chytre_auto.state import state_store


class HomeAssistantTest(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.config = self.enterContext(TemporaryDirectory())
        components = Path(__file__).resolve().parents[1] / "custom_components"
        Path(self.config, "custom_components").symlink_to(components)
        self.vehicle = {
            "Id": "car",
            "Name": "Testovací vůz",
            "Location": {"Lat": 49, "Lng": 15, "Timestamp": "2026-01-01T10:00:00Z"},
            "ParkedState": {"Value": True, "Timestamp": "2026-01-01T10:00:00Z"},
            "IgnitionState": {"Value": False},
            "Battery": {"Value": 12, "Unit": "Volts"},
            "Odometer": {"Value": 1234, "Unit": "Kilometers"},
            "LastTripId": "last",
        }
        trip = {
            "Id": "last",
            "Completed": True,
            "Polyline": "test",
            "StartTimestamp": "2026-01-01T10:00:00Z",
            "EndTimestamp": "2026-01-01T10:02:00Z",
            "Duration": "00:02:00",
            "Distance": {"Unit": "Meters", "Value": 3000},
            "FuelEfficiency": {"Unit": "KilometerPerLiter", "Value": 12},
        }
        self.enterContext(
            patch.multiple(
                MojioClient,
                account_id=AsyncMock(return_value="account"),
                vehicles=AsyncMock(return_value=[self.vehicle]),
                devices=AsyncMock(return_value=[]),
                activities=AsyncMock(
                    return_value=[
                        {
                            "Id": "test",
                            "Published": "2026-01-01T10:01:00Z",
                            "Target": {"Id": "car"},
                            "Type": "Trip",
                            "NameMap": {"cs": "Jízda"},
                        }
                    ]
                ),
                trips=AsyncMock(return_value=[trip]),
                connect=AsyncMock(side_effect=MojioError),
            )
        )
        self.addAsyncCleanup(self._stop)
        hass = await self._start()
        result = await hass.config_entries.flow.async_init(
            DOMAIN, context={"source": "user"}, data={"username": "demo", "password": "test"}
        )
        await hass.async_block_till_done()
        self.entry = result["result"]
        self.assertEqual(self.entry.state, ConfigEntryState.LOADED)

    async def _stop(self):
        await self.hass.async_stop(force=True)

    async def _start(self):
        hass = self.hass = HomeAssistant(self.config)
        loader.async_setup(hass)
        hass.config.skip_pip = True
        settings = {
            "country": "CZ",
            "language": "cs",
            "time_zone": "Europe/Prague",
            "unit_system": "metric",
            "latitude": 50,
            "longitude": 14,
            "elevation": 200,
        }
        self.assertIsNotNone(
            await bootstrap.async_from_config_dict({"homeassistant": settings}, hass)
        )
        await hass.async_start()
        await hass.async_block_till_done()
        return hass

    def _id(self, key, platform="sensor"):
        return er.async_get(self.hass).async_get_entity_id(platform, DOMAIN, "car_" + key)

    def _value(self, key, platform="sensor"):
        return self.hass.states.get(self._id(key, platform)).state

    async def _open_socket(self):
        """Skutečné spojení s místním serverem, který odpovídá na PING i bez dat."""
        sockets = []

        async def handler(request):
            socket = web.WebSocketResponse()
            await socket.prepare(request)
            sockets.append(socket)
            async for _ in socket:
                pass
            return socket

        app = web.Application()
        app.router.add_get("/", handler)
        server = await self.enterAsyncContext(TestServer(app))

        async def connect():
            return await self.entry.runtime_data.client.session.ws_connect(server.make_url("/"))

        MojioClient.connect.reset_mock()
        MojioClient.connect.side_effect = connect
        self.clock = self.enterContext(
            patch("custom_components.chytre_auto.coordinator.monotonic", return_value=1000)
        )
        self.assertTrue(await self.hass.config_entries.async_reload(self.entry.entry_id))
        self.addAsyncCleanup(self.hass.config_entries.async_unload, self.entry.entry_id)
        await self._wait_for(lambda: self.entry.runtime_data.connected)
        return self.entry.runtime_data, sockets

    async def _wait_for(self, condition):
        async with asyncio.timeout(3):
            while not condition():
                await asyncio.sleep(0.01)

    def _drive(self):
        self.vehicle.update(
            {
                "LastContactTime": datetime.now(UTC).isoformat(),
                "VehicleStatus": {"Value": "Driving"},
                "IgnitionState": {"Value": True},
                "ParkedState": {"Value": False},
            }
        )

    async def test_silent_socket_reconnects_for_one_driving_car(self):
        """Druhý vůz neudrží nefunkční odběr a obnovu vyvolá jen potvrzená jízda."""
        other = {**self.vehicle, "Id": "other", "Name": "Druhé auto"}
        MojioClient.vehicles.return_value = [self.vehicle, other]
        coordinator, sockets = await self._open_socket()
        self._drive()
        self.clock.return_value = 1029
        await coordinator.async_refresh()
        self.assertEqual(self._value("driving", "binary_sensor"), "on")
        self.assertFalse(coordinator.last_silence_reconnect)
        await sockets[0].send_json({"Id": "other", "Battery": {"Value": 13}})
        await self._wait_for(lambda: "other" in coordinator.push_times)
        self.clock.return_value = 1030
        await coordinator.async_refresh()
        await self._wait_for(
            lambda: len(sockets) == 2 and sockets[0].closed and coordinator.connected
        )
        self.assertEqual(set(coordinator.last_silence_reconnect), {"car"})
        sensor = self.hass.states.get(self._id("websocket", "binary_sensor"))
        self.assertEqual(sensor.state, "on")
        self.assertIn("last_silence_reconnect_at", sensor.attributes)
        self.assertEqual(self._value("driving", "binary_sensor"), "on")
        self.assertEqual(float(self._value("battery")), 12)
        self.assertNotIn("car", coordinator.push_times)

        # Po obnovení přijímá nové spojení skutečné zprávy a REST běží dále.
        await sockets[1].send_json({"Id": "car", "Battery": {"Value": 13.6}})
        await self._wait_for(lambda: "car" in coordinator.push_times)
        self.assertEqual(float(self._value("battery")), 13.6)
        self.clock.return_value = 1329
        await coordinator.async_refresh()
        self.assertFalse(sockets[1].closed)
        self.assertEqual(MojioClient.connect.await_count, 2)
        self.clock.return_value = 1330
        self._drive()
        await coordinator.async_refresh()
        await self._wait_for(
            lambda: len(sockets) == 3 and sockets[1].closed and coordinator.connected
        )
        self.assertEqual(MojioClient.connect.await_count, 3)

    async def test_socket_kept_for_parked_live_and_stale_data(self):
        coordinator, sockets = await self._open_socket()
        self.clock.return_value = 1100
        await coordinator.async_refresh()  # zaparkováno
        self._drive()
        await sockets[0].send_json(self.vehicle)
        await self._wait_for(lambda: "car" in coordinator.push_times)
        self.clock.return_value = 1129
        await coordinator.async_refresh()  # nedávná zpráva
        self.clock.return_value = 1140
        MojioClient.vehicles.side_effect = MojioError
        await coordinator.async_refresh()  # hodnota zachovaná při výpadku REST
        self.assertEqual(self._value("driving", "binary_sensor"), "on")
        MojioClient.vehicles.side_effect = None
        self.vehicle["LastContactTime"] = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
        await coordinator.async_refresh()  # opožděná odpověď, novější zpráva má přednost
        self.assertFalse(coordinator.last_silence_reconnect)
        self.assertEqual(MojioClient.connect.await_count, 1)
        self.assertFalse(sockets[0].closed)

    async def test_card_data_without_addresses(self):
        tracker = self._id("location", "device_tracker")
        when = datetime.now(UTC).replace(microsecond=0)
        self.entry.runtime_data._handle_message(
            {
                "Id": "car",
                "Speed": {"Timestamp": when.isoformat(), "Unit": "KilometersPerHour", "Value": 0},
                "Location": {
                    "Timestamp": (when - timedelta(seconds=3)).isoformat(),
                    "Lat": 50,
                    "Lng": 15,
                },
                "CurrentTrip": "active",
                "VirtualFuelConsumption": {
                    "Unit": "Liter",
                    "Value": 50.123,
                    "Timestamp": when.isoformat(),
                },
                "Odometer": {
                    "Unit": "Meters",
                    "Value": 15001234,
                    "Timestamp": (when - timedelta(seconds=1)).isoformat(),
                },
            }
        )
        attrs = self.hass.states.get(tracker).attributes
        self.assertEqual(attrs["speed_time"], when.isoformat())
        self.assertEqual(attrs["speed_kmh"], 0)
        self.assertEqual(attrs["fuel_total_l"], 50.123)
        self.assertEqual(attrs["fuel_time"], when.isoformat())
        self.assertEqual(attrs["odometer_km"], 15001.234)
        self.assertEqual(attrs["odometer_time"], (when - timedelta(seconds=1)).isoformat())
        self.assertEqual(attrs["position_time"], (when - timedelta(seconds=3)).isoformat())
        MojioClient.trips.return_value = [
            {
                "Id": "active",
                "Completed": False,
                "StartTimestamp": when.isoformat(),
                "StartLocation": {"Address": {"FormattedAddress": "private"}},
                "Polyline": "line",
                "Distance": {"Unit": "Meters", "Value": 12500},
                "FuelEfficiency": {"Unit": "KilometerPerLiter", "Value": 10},
            }
        ]
        result = await self.hass.services.async_call(
            DOMAIN,
            "get_trips",
            {"entity_id": tracker, "include_polyline": True},
            blocking=True,
            return_response=True,
        )
        trip = result[tracker]["trips"][0]
        self.assertEqual(trip["polyline"], "line")
        self.assertEqual(trip["trip_fuel_used"], 1.25)
        self.assertTrue(trip["active"])
        self.assertNotIn("start", trip)
        self.assertNotIn("end", trip)

        MojioClient.trips.reset_mock()
        result = await self.hass.services.async_call(
            DOMAIN,
            "get_trips",
            {"entity_id": tracker, "period": "2026-01"},
            blocking=True,
            return_response=True,
        )
        self.assertEqual(result[tracker]["total"], 1)
        MojioClient.trips.assert_not_awaited()

    async def test_config_flow_entities_and_history(self):
        """Prověří nastavení, entity a historii při nedostupném WebSocketu."""
        tracker = self._id("location", "device_tracker")
        self.assertEqual(self.hass.states.get(tracker).attributes["latitude"], 49)
        self.assertEqual(float(self._value("trip_fuel_used")), 0.25)
        self.assertEqual(self._value("parked", "binary_sensor"), "on")
        for include_route in (False, True):
            response = await self.hass.services.async_call(
                DOMAIN,
                "get_trips",
                {"entity_id": tracker, "include_route": include_route},
                blocking=True,
                return_response=True,
            )
            self.assertEqual("polyline" in response[tracker]["trips"][0], include_route)
        self.assertTrue(await self.hass.config_entries.async_unload(self.entry.entry_id))
        self.assertEqual(self.entry.state, ConfigEntryState.NOT_LOADED)

    async def test_reload_outage_and_recovery(self):
        """Obnova nesmí čekat na síť a první neúplná odpověď nesmí měření vynulovat."""
        hass = self.hass
        coordinator = self.entry.runtime_data
        coordinator._set_connected(True)
        await coordinator.async_refresh()
        self.assertEqual(coordinator.update_interval, timedelta(seconds=30))
        coordinator._handle_message({"Id": "car", "Battery": {"Value": 13.5}})
        battery = self._id("battery")
        push = self._value("push_time")
        self.assertNotEqual(push, "unknown")
        states = []

        @callback
        def record(event):
            if event.data["entity_id"] == battery and (new := event.data["new_state"]):
                states.append(new.state)

        unsubscribe = hass.bus.async_listen(EVENT_STATE_CHANGED, record)
        MojioClient.vehicles.side_effect = MojioError
        await coordinator.async_refresh()
        self.assertEqual(self._value("rest", "binary_sensor"), "off")
        self.assertEqual(float(self._value("battery")), 13.5)
        self.assertEqual(states, [])

        MojioClient.account_id.side_effect = MojioError
        self.assertTrue(await hass.config_entries.async_reload(self.entry.entry_id))
        await hass.async_block_till_done()
        coordinator = self.entry.runtime_data
        self.assertFalse(coordinator.ready.is_set())
        self.assertEqual(float(self._value("battery")), 13.5)
        self.assertEqual(self._value("push_time"), push)
        self.assertEqual(self._value("websocket", "binary_sensor"), "off")
        self.assertEqual(self._value("ignition", "binary_sensor"), "off")
        self.assertEqual(float(self._value("trip_duration")), 120)
        self.assertNotIn("unknown", states)
        self.assertEqual(states[-1], self._value("battery"))
        unsubscribe()

        MojioClient.account_id.side_effect = None
        MojioClient.vehicles.side_effect = None
        MojioClient.trips.side_effect = MojioError
        self.vehicle.pop("Battery")
        self.vehicle.pop("Location")
        await coordinator.async_refresh()
        self.assertEqual(self._value("rest", "binary_sensor"), "on")
        self.assertEqual(float(self._value("battery")), 13.5)
        self.assertEqual(float(self._value("trip_duration")), 120)
        self.assertEqual(self._value("position_time"), "2026-01-01T10:00:00+00:00")
        self.assertEqual(
            hass.states.get(self._id("location", "device_tracker")).attributes["latitude"], 49
        )

        self.vehicle["Battery"] = {"Value": 0, "Unit": "Volts"}
        await coordinator.async_refresh()
        self.assertEqual(float(self._value("battery")), 0)
        self.assertEqual(float(self._value("odometer")), 1234)
        await hass.config_entries.async_remove(self.entry.entry_id)
        self.assertIsNone(await state_store(hass, self.entry).async_load())

    async def test_removed_car_is_not_restored(self):
        MojioClient.vehicles.return_value = []
        await self.entry.runtime_data.async_refresh()
        self.assertEqual(self._value("battery"), "unavailable")
        self.assertTrue(await self.hass.config_entries.async_unload(self.entry.entry_id))
        data = await state_store(self.hass, self.entry).async_load()
        self.assertEqual(data["cars"], {})

    async def test_restart_offline_then_live_ignition(self):
        """Další spuštění HA bez přístupu k Mojio převezme poslední zprávu a časy měření."""
        self.entry.runtime_data._handle_message({"Id": "car", "Battery": {"Value": 13.2}})
        push = self._value("push_time")
        await self._stop()
        MojioClient.account_id.side_effect = MojioError
        MojioClient.connect.reset_mock()
        hass = await self._start()
        coordinator = hass.config_entries.async_get_entry(self.entry.entry_id).runtime_data
        self.assertEqual(float(self._value("battery")), 13.2)
        self.assertEqual(self._value("push_time"), push)
        self.assertEqual(self._value("parked", "binary_sensor"), "on")
        self.assertEqual(self._value("driving", "binary_sensor"), "off")
        MojioClient.connect.assert_not_awaited()
        MojioClient.account_id.side_effect = None
        await coordinator.async_refresh()
        measured = datetime.now(UTC).isoformat()
        coordinator._handle_message(
            {
                "Id": "car",
                "ParkedState": {"Value": False},
                "IgnitionState": {"Value": True, "Timestamp": measured},
                "VehicleStatus": {"Value": "Moving"},
                "Speed": {
                    "Value": 0,
                    "Unit": "KilometersPerHour",
                    "Timestamp": datetime.now(UTC).isoformat(),
                },
                "LastContactTime": datetime.now(UTC).isoformat(),
            }
        )
        self.assertEqual(self._value("ignition", "binary_sensor"), "on")
        self.assertEqual(self._value("driving", "binary_sensor"), "on")
        self.assertEqual(self._value("moving", "binary_sensor"), "off")
        self.assertEqual(self._value("parked_since"), "unknown")
        ignition = self._id("ignition", "binary_sensor")
        attrs = hass.states.get(ignition).attributes
        self.assertEqual(attrs["last_change_source"], "websocket")
        self.assertEqual(attrs["last_change_measured_at"], measured)
        await coordinator.async_refresh()
        self.assertEqual(self._value("ignition", "binary_sensor"), "on")
        self.assertEqual(hass.states.get(ignition).attributes, attrs)

    async def test_local_archive_survives_reload_without_mojio_or_recorder(self):
        self.assertNotIn("recorder", self.hass.config.components)
        tracker = self._id("location", "device_tracker")
        hass = self.hass
        coordinator = self.entry.runtime_data
        path = coordinator.archive.store.path
        coordinator._handle_message(
            {
                "Id": "car",
                "Location": {
                    "Timestamp": "2026-01-01T10:00:15Z",
                    "Lat": 49,
                    "Lng": 15,
                    "Heading": 0,
                },
                "Speed": {
                    "Unit": "KilometersPerHour",
                    "Value": 42,
                    "Timestamp": "2026-01-01T10:00:15Z",
                },
            }
        )
        MojioClient.trips.reset_mock()
        coordinator._handle_message(
            {
                "Id": "car",
                "Location": {"Timestamp": "2026-01-01T10:00:15.250Z", "Lat": 49.0001, "Lng": 15},
            }
        )
        attrs = hass.states.get(tracker).attributes
        self.assertEqual(attrs["heading"], 0)
        self.assertEqual(attrs["heading_time"], "2026-01-01T10:00:15+00:00")
        coordinator._handle_message(
            {
                "Id": "car",
                "Heading": {
                    "Value": 91,
                    "Unit": "Degrees",
                    "Timestamp": "2026-01-01T10:00:15.500Z",
                },
                "Location": {
                    "Timestamp": "2026-01-01T10:00:15.500Z",
                    "Lat": 49.0001,
                    "Lng": 15.0001,
                },
            }
        )
        MojioClient.activities.reset_mock()
        MojioClient.activities.side_effect = MojioError
        MojioClient.trips.side_effect = MojioError
        MojioClient.account_id.side_effect = MojioError
        self.assertTrue(await hass.config_entries.async_reload(self.entry.entry_id))
        await hass.async_block_till_done()

        async def service(name, **args):
            result = await hass.services.async_call(
                DOMAIN, name, {"entity_id": tracker, **args}, blocking=True, return_response=True
            )
            return result[tracker]

        book = await service("get_trips", completed_only=True, include_polyline=True)
        self.assertFalse(book["online"])
        day = await service("get_trips", period="2026-01-01", include_polyline=True)
        self.assertEqual(day["trips"], book["trips"])
        self.assertEqual(
            (await service("get_trips", min_km=0.1, include_polyline=True))["trips"],
            book["trips"],
        )
        self.assertEqual((await service("get_trips", min_km=3))["trips"], [])
        month = await service("get_trips", period="2026-01", consumption_min_km=3)
        self.assertEqual(month["total"], 0)
        self.assertEqual(month["trips"], [])
        self.assertEqual((await service("get_trips", period="2025-12"))["total"], 0)
        with self.assertRaises(HomeAssistantError):
            await service("get_trips", period="2026-02-30")
        self.assertEqual(book["trips"][0]["polyline"], "test")
        history = await service("get_trip_history", trip_start=book["trips"][0]["trip_start"])
        self.assertIn(42, [x[1] for x in history["samples"]])
        base = round(datetime(2026, 1, 1, 10, 0, 15, tzinfo=UTC).timestamp() * 1000)
        self.assertEqual(history["headings"], [[base, 0], [base + 500, 91]])
        self.assertEqual(
            [x[0] for x in history["samples"] if x[0] >= base], [base, base + 250, base + 500]
        )
        events = await service("get_activities")
        self.assertEqual(events["activities"][0]["activity"], "Jízda")
        MojioClient.activities.assert_not_awaited()
        with patch(
            "custom_components.chytre_auto.device_tracker.dt_util.now",
            return_value=datetime(2026, 1, 7, tzinfo=UTC),
        ):
            stats = await service("get_consumption", period="month", limit=1, min_km=1)
            distance = await service("get_distance", period="month", limit=1)
        self.assertEqual(stats["periods"][0]["count"], 1)
        self.assertAlmostEqual(stats["periods"][0]["average"], 100 / 12)
        self.assertFalse(distance["online"])
        self.assertEqual(
            distance["periods"][0],
            {"start": "2026-01-01", "count": 1, "missing": 0, "distance": 3},
        )
        MojioClient.trips.assert_not_awaited()
        await hass.config_entries.async_remove(self.entry.entry_id)
        self.assertFalse(await hass.async_add_executor_job(path.exists))

    async def test_heatmap_action_reads_archive_without_mojio(self):
        hass = self.hass
        tracker = self._id("location", "device_tracker")
        archive = self.entry.runtime_data.archive
        now = datetime(2026, 1, 1, 12, tzinfo=UTC)
        record = {
            "Id": "last",
            "Completed": True,
            "StartTimestamp": "2026-01-01T10:00:00Z",
            "EndTimestamp": "2026-01-01T10:00:20Z",
            "StartLocation": {"Lat": 49, "Lng": 15},
            "EndLocation": {"Lat": 49.002, "Lng": 15},
        }
        older = {
            **record,
            "Id": "older",
            "StartTimestamp": "2024-01-15T10:00:00Z",
            "EndTimestamp": "2024-01-15T10:00:20Z",
        }
        await archive.write(archive.store.save_page, "car", [record, older])
        await archive.write(
            archive.store.save_samples,
            "car",
            [
                (record_time.timestamp(), None, latitude, 15, 3, None, None, None)
                for record_time, latitude in (
                    (datetime(2026, 1, 1, 10, 0, 1, tzinfo=UTC), 49),
                    (datetime(2026, 1, 1, 10, 0, 19, tzinfo=UTC), 49.002),
                )
            ],
        )
        MojioClient.trips.reset_mock()
        MojioClient.trips.side_effect = MojioError
        data = {"entity_id": tracker}
        with patch("custom_components.chytre_auto.device_tracker.dt_util.now", return_value=now):
            await hass.services.async_call(DOMAIN, "update_heatmap", data, blocking=True)
            task = archive._heat_tasks["car"]
            await hass.services.async_call(DOMAIN, "update_heatmap", data, blocking=True)
            self.assertIs(archive._heat_tasks["car"], task)
            await asyncio.wait_for(asyncio.shield(task), 10)
            summary = (
                await hass.services.async_call(
                    DOMAIN, "get_heatmap", data, blocking=True, return_response=True
                )
            )[tracker]
            self.assertEqual(summary["maxima"], {"routes": 1, "starts": 1, "ends": 1})
            self.assertFalse(summary["running"])
            for days in (None, 900):
                history = (
                    await hass.services.async_call(
                        DOMAIN,
                        "get_heatmap",
                        {**data, "days": days},
                        blocking=True,
                        return_response=True,
                    )
                )[tracker]
                self.assertEqual(history["maxima"], {"routes": 1, "starts": 2, "ends": 2})
                if days is None:
                    self.assertEqual(history["first"], "2024-01-15")
            left, top, right, bottom = summary["bounds"]["routes"]
            bounds = [left - 0.00005, top - 0.00005, right + 0.00005, bottom + 0.00005]
            result = (
                await hass.services.async_call(
                    DOMAIN,
                    "get_heatmap",
                    {
                        **data,
                        "days": 30,
                        "known_key": summary["key"],
                        "viewport": bounds,
                        "zoom": 18,
                    },
                    blocking=True,
                    return_response=True,
                )
            )[tracker]
            self.assertTrue(result["route_lines"])
            self.assertTrue(result["lines"])
            self.assertTrue(all(len(coords) >= 4 for _, coords in result["lines"]))
            await hass.services.async_call(DOMAIN, "reset_heatmap", data, blocking=True)
            self.assertIsNone(
                (
                    await hass.services.async_call(
                        DOMAIN, "get_heatmap", data, blocking=True, return_response=True
                    )
                )[tracker]["updated"]
            )
            self.assertEqual(
                len((await archive.read(archive.store.trips, "car", 10, 0, False, True))["trips"]),
                2,
            )
        MojioClient.trips.assert_not_awaited()

    async def test_background_backfill_and_repeated_local_read(self):
        # Nově přidaný vůz má více než jednu stránku. Při otevření nástěnky
        # po dokončení importu se žádný požadavek na cestu neopakuje.
        tracker = self._id("location", "device_tracker")
        base = datetime(2026, 1, 3, 12, tzinfo=UTC)

        def trip(n):
            t = base - timedelta(minutes=n)
            return {
                "Id": f"new-{n}",
                "StartTimestamp": t.isoformat(),
                "EndTimestamp": (t + timedelta(seconds=30)).isoformat(),
                "Completed": True,
                "VehicleId": "car",
                "Polyline": f"route-{n}",
                "Distance": {"Value": 3, "Unit": "Kilometers"},
                "FuelEfficiency": {"Value": 10, "Unit": "KilometerPerLiter"},
            }

        self.vehicle["LastTripId"] = "new-0"
        MojioClient.trips.reset_mock()
        MojioClient.trips.side_effect = [
            [trip(n) for n in range(12)],
            [trip(n) for n in range(12, 65)],
        ]
        archive = self.entry.runtime_data.archive
        await self.entry.runtime_data.async_refresh()
        await asyncio.wait_for(archive._active["car"], timeout=5)
        self.assertEqual(MojioClient.trips.await_count, 2)
        self.assertEqual(MojioClient.trips.await_args.kwargs["skip"], 1)
        for _ in range(3):
            result = await self.hass.services.async_call(
                DOMAIN,
                "get_trips",
                {
                    "entity_id": tracker,
                    "offset": 50,
                    "include_polyline": True,
                    "limit": 5,
                    "completed_only": True,
                },
                blocking=True,
                return_response=True,
            )
            self.assertEqual(result[tracker]["trips"][0]["polyline"], "route-50")
            self.assertTrue(result[tracker]["complete"])
        self.assertEqual(MojioClient.trips.await_count, 2)
