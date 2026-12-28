"""Zavedení integrace do Home Assistantu bez připojení k účtu Mojio."""

import asyncio
from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
import socket
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer
from homeassistant import bootstrap, loader
from homeassistant.auth.const import GROUP_ID_ADMIN, GROUP_ID_USER
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import EVENT_STATE_CHANGED
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component

from custom_components.chytre_auto import DOMAIN
from custom_components.chytre_auto.api import MojioClient, MojioError, Page
from custom_components.chytre_auto.coordinator import (
    CONF_REST_ACTIVE_SECONDS,
    CONF_REST_PARKED_SECONDS,
    CONF_SOCKET_IDLE_MINUTES,
)
from custom_components.chytre_auto.entity import account_device_id
from custom_components.chytre_auto.socket_trace import CONF_SOCKET_TRACE, SocketTrace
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
                    return_value=Page(
                        [
                            {
                                "Id": "test",
                                "Published": "2026-01-01T10:01:00Z",
                                "Target": {"Id": "car"},
                                "Type": "Trip",
                                "NameMap": {"cs": "Jízda"},
                            }
                        ],
                        1,
                        0,
                    )
                ),
                trips=AsyncMock(return_value=Page([trip], 1, 0)),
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

    def _account_state(self, key, platform="sensor"):
        entity_id = er.async_get(self.hass).async_get_entity_id(
            platform, DOMAIN, f"{account_device_id(self.entry)}_{key}"
        )
        return self.hass.states.get(entity_id)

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

    async def test_private_socket_capture_options_download_and_unprocessed_messages(self):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        self.assertTrue(await async_setup_component(
            self.hass, "config", {"http": {"server_host": "127.0.0.1", "server_port": port}}
        ))
        await self.hass.async_block_till_done()
        if self.hass.http.runner is None:
            await self.hass.http.start()
        port = self.hass.http._server.sockets[0].getsockname()[1]
        coordinator, sockets = await self._open_socket()
        trace = coordinator.socket_trace
        self.assertFalse(trace.enabled)

        base = f"http://127.0.0.1:{port}"
        client = await self.enterAsyncContext(ClientSession(base_url=base))
        options = "/api/config/config_entries/options/flow"
        download = f"/api/chytre_auto/websocket_trace/{self.entry.entry_id}"

        async def auth(group):
            user = await self.hass.auth.async_create_user("Test", group_ids=[group])
            refresh = await self.hass.auth.async_create_refresh_token(user, base + "/")
            return {"Authorization": f"Bearer {self.hass.auth.async_create_access_token(refresh)}"}

        admin = await auth(GROUP_ID_ADMIN)
        regular_user = await auth(GROUP_ID_USER)

        async def select_option(step):
            async with client.post(options, headers=admin, json={"handler": self.entry.entry_id}) as response:
                self.assertEqual(response.status, 200)
                menu = await response.json()
            self.assertEqual(menu["type"], "menu")
            self.assertIn(step, menu["menu_options"])
            async with client.post(
                f"{options}/{menu['flow_id']}", headers=admin, json={"next_step_id": step}
            ) as response:
                self.assertEqual(response.status, 200)
                return await response.json()

        async def set_capture(form, enabled):
            async with client.post(
                f"{options}/{form['flow_id']}", headers=admin, json={CONF_SOCKET_TRACE: enabled}
            ) as response:
                self.assertEqual(response.status, 200)
                self.assertEqual((await response.json())["type"], "create_entry")
            await self._wait_for(lambda: trace.enabled == enabled)
            self.assertEqual(
                self._account_state("socket_trace", "binary_sensor").state,
                "on" if enabled else "off",
            )

        await sockets[0].send_json({"Id": "car", "Battery": {"Value": 11}})
        await self._wait_for(lambda: float(self._value("battery")) == 11)
        self.assertFalse(trace.path.exists())

        await set_capture(await select_option("connection"), True)
        await sockets[0].send_json({
            "Id": "car",
            "LastModified": "2026-01-01T10:01:00Z",
            "Battery": {"Value": 13},
        })
        await self._wait_for(lambda: float(self._value("battery")) == 13)
        delayed = {
            "Id": "car",
            "LastModified": "2026-01-01T10:00:00Z",
            "Battery": {"Value": 7},
            "Unexpected": {"Access_Token": "synthetic-secret", "items": [{"password": "other-secret"}]},
        }
        await sockets[0].send_bytes(json.dumps([delayed, {"Id": "other"}]).encode())
        await sockets[0].send_str("invalid: unrecoverable frame")
        await sockets[0].close()
        await self._wait_for(lambda: not coordinator.connected)
        await set_capture(await select_option("connection"), False)
        self.assertIs(self.entry.runtime_data, coordinator)
        self.assertEqual(float(self._value("battery")), 13)

        async with client.get(download) as response:
            self.assertIn(response.status, (401, 403))
        async with client.get(download, headers=regular_user) as response:
            self.assertIn(response.status, (401, 403))
        external = await select_option("download")
        self.assertEqual(external["type"], "external")
        link = external["url"]
        self.assertTrue(link.startswith(f"{base}{download}?"))
        async with client.get(link) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers["Cache-Control"], "no-store")
            self.assertIn("attachment", response.headers["Content-Disposition"])
            payload = await response.text()
        self.assertNotIn("synthetic-secret", payload)
        self.assertNotIn("other-secret", payload)
        self.assertNotIn("unrecoverable frame", payload)
        rows = [json.loads(line) for line in payload.splitlines()]
        self.assertEqual(
            [row["type"] for row in rows],
            ["capture_started", "message", "message", "message", "socket_disconnected", "capture_stopped"],
        )
        self.assertTrue(rows[0]["connected"])
        self.assertEqual(rows[1]["payload"]["Battery"]["Value"], 13)
        self.assertEqual(rows[1]["outcomes"][0]["result"], "state_applied")
        self.assertEqual(rows[2]["frame"], "binary")
        self.assertEqual(
            rows[2]["outcomes"],
            [
                {"result": "older_vehicle_snapshot", "delayed_samples_queued": 0},
                {"result": "vehicle_refresh_requested", "delayed_samples_queued": 0},
            ],
        )
        self.assertEqual(rows[2]["payload"][0]["Battery"]["Value"], 7)
        self.assertEqual(rows[2]["payload"][0]["Unexpected"]["Access_Token"], "**REDACTED**")
        self.assertEqual(rows[2]["payload"][1]["Id"], "other")
        self.assertEqual(rows[3]["omitted"], "invalid_json")
        self.assertTrue(all(datetime.fromisoformat(row["received_at"]).tzinfo for row in rows))

    async def test_socket_trace_rotation_restart_and_interrupted_write(self):
        trace = SocketTrace(self.hass, self.entry.entry_id)
        trace.configure(True)
        with patch("custom_components.chytre_auto.socket_trace.SEGMENT_SIZE", 512):
            for index in range(20):
                trace.record("message", json.dumps({"index": index}))
            await trace.async_close()
            self.assertLessEqual(trace.path.stat().st_size, 512)
            self.assertLessEqual(trace.previous.stat().st_size, 512)
            with trace.path.open("ab") as stream:
                stream.write(b'{"unfinished":')
            restarted = SocketTrace(self.hass, self.entry.entry_id)
            self.assertFalse(restarted.enabled)
            restarted.configure(True)
            restarted.record("message", '{"index":20}')
            await restarted.async_close()
            rows = [json.loads(row) for row in (await restarted.async_export()).splitlines()]
            messages = [row["payload"]["index"] for row in rows if row["type"] == "message"]
            self.assertNotIn(0, messages)
            self.assertEqual(messages[-2:], [19, 20])
            self.assertEqual(messages, sorted(messages))
            self.assertIn("log_rotated", [row["type"] for row in rows])
            self.assertEqual(restarted.path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(restarted.previous.stat().st_mode & 0o777, 0o600)
        await self.hass.config_entries.async_remove(self.entry.entry_id)
        self.assertFalse(trace.path.exists())
        self.assertFalse(trace.previous.exists())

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
        sensor = self._account_state("websocket", "binary_sensor")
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

    async def test_account_intervals_take_effect_without_reloading(self):
        coordinator, sockets = await self._open_socket()
        options_flow = self.hass.config_entries.options
        menu = await options_flow.async_init(self.entry.entry_id)
        form = await options_flow.async_configure(menu["flow_id"], {"next_step_id": "connection"})
        defaults = form["data_schema"]({})
        self.assertEqual(defaults, {
            CONF_REST_ACTIVE_SECONDS: 60,
            CONF_REST_PARKED_SECONDS: 600,
            CONF_SOCKET_IDLE_MINUTES: 45,
            CONF_SOCKET_TRACE: False,
        })

        MojioClient.vehicles.reset_mock()
        invalid = await options_flow.async_configure(form["flow_id"], {
            **defaults, CONF_REST_PARKED_SECONDS: 1e20,
        })
        self.assertEqual(invalid["errors"], {CONF_REST_PARKED_SECONDS: "invalid_interval"})
        self.assertEqual(coordinator.update_interval, timedelta(minutes=10))
        result = await options_flow.async_configure(form["flow_id"], {
            CONF_REST_ACTIVE_SECONDS: 90,
            CONF_REST_PARKED_SECONDS: 180,
            CONF_SOCKET_IDLE_MINUTES: 20,
            CONF_SOCKET_TRACE: False,
        })
        self.assertEqual(result["type"], "create_entry")
        await self.hass.async_block_till_done()
        self.assertIs(self.entry.runtime_data, coordinator)
        self.assertEqual(coordinator.update_interval, timedelta(seconds=180))
        rest_sensor = self._account_state("rest", "binary_sensor")
        self.assertEqual(rest_sensor.attributes["poll_interval_seconds"], 180)
        self.assertEqual(float(self._account_state("rest_interval").state), 180)
        self.assertEqual(float(self._account_state("websocket_idle_interval").state), 20)
        self.assertAlmostEqual(
            (datetime.fromisoformat(self._account_state("next_rest_check").state) - datetime.now(UTC))
            .total_seconds(),
            180,
            delta=3,
        )

        coordinator._set_connected(False)
        self.assertEqual(coordinator.update_interval, timedelta(seconds=90))
        coordinator._set_connected(True)
        self.assertEqual(coordinator.update_interval, timedelta(seconds=180))

        self.clock.return_value = 2199
        coordinator._check_idle_socket(coordinator._socket)
        self.assertFalse(sockets[0].closed)
        self.clock.return_value = 2200
        coordinator._check_idle_socket(coordinator._socket)
        await self._wait_for(lambda: len(sockets) == 2 and coordinator.connected)
        self.assertTrue(sockets[0].closed)
        MojioClient.vehicles.assert_not_awaited()

        self.assertTrue(await self.hass.config_entries.async_reload(self.entry.entry_id))
        await self._wait_for(lambda: self.entry.runtime_data.connected)
        reloaded = self.entry.runtime_data
        self.assertIsNot(reloaded, coordinator)
        self.assertEqual(reloaded.update_interval, timedelta(seconds=180))
        self.assertEqual(reloaded._socket_idle_seconds, 20 * 60)

    async def test_account_device_reports_one_connection_for_two_cars(self):
        MojioClient.vehicles.return_value = [
            self.vehicle,
            {**self.vehicle, "Id": "other", "Name": "Druhé auto"},
        ]
        coordinator, sockets = await self._open_socket()
        await self.hass.async_block_till_done()
        registry = er.async_get(self.hass)
        account = dr.async_get(self.hass).async_get_device_by_identifier(
            (DOMAIN, account_device_id(self.entry)), self.entry.entry_id
        )
        self.assertEqual(account.entry_type, dr.DeviceEntryType.SERVICE)
        self.assertIn(account.name, ("Účet Chytré auto", "Chytré auto account"))
        for key in ("rest", "websocket"):
            state = self._account_state(key, "binary_sensor")
            self.assertEqual(state.state, "on")
            self.assertEqual(registry.async_get(state.entity_id).device_id, account.id)
            for car_id in ("car", "other"):
                self.assertIsNone(
                    registry.async_get_entity_id("binary_sensor", DOMAIN, f"{car_id}_{key}")
                )

        self.assertNotEqual(self._account_state("last_rest_success").state, "unknown")
        rest_check = self._account_state("next_rest_check").state
        self.assertNotEqual(rest_check, "unknown")
        self.clock.return_value += 120
        await sockets[0].send_json({
            "Id": "other", "LastContactTime": datetime.now(UTC).isoformat(),
        })
        await self._wait_for(lambda: "other" in coordinator.push_telemetry)
        reconnect = datetime.fromisoformat(self._account_state("next_websocket_reconnect").state)
        self.assertAlmostEqual((reconnect - datetime.now(UTC)).total_seconds(), 45 * 60, delta=3)
        self.assertEqual(self._account_state("next_rest_check").state, rest_check)

        MojioClient.connect.side_effect = MojioError
        await sockets[0].close()
        await self._wait_for(lambda: not coordinator.connected and coordinator._socket_retry_deadline)
        retry = datetime.fromisoformat(self._account_state("next_websocket_reconnect").state)
        self.assertLessEqual((retry - datetime.now(UTC)).total_seconds(), 6)
        self.assertEqual(self._account_state("websocket", "binary_sensor").state, "off")

    async def test_legacy_connection_entities_keep_their_ids_and_are_hidden_once(self):
        registry = er.async_get(self.hass)
        rest = registry.async_get_or_create(
            "binary_sensor", DOMAIN, "car_rest",
            config_entry=self.entry, suggested_object_id="muj_stav_rest",
        )
        socket = registry.async_get_or_create(
            "binary_sensor", DOMAIN, "car_websocket", config_entry=self.entry,
            hidden_by=er.RegistryEntryHider.USER,
        )
        self.hass.config_entries.async_update_entry(self.entry, minor_version=1)
        self.assertTrue(await self.hass.config_entries.async_reload(self.entry.entry_id))
        await self._wait_for(lambda: self.entry.runtime_data.rest_available)
        self.assertEqual(self.entry.minor_version, 2)
        self.assertEqual(registry.async_get(rest.entity_id).hidden_by, er.RegistryEntryHider.INTEGRATION)
        self.assertEqual(registry.async_get(socket.entity_id).hidden_by, er.RegistryEntryHider.USER)
        self.assertEqual(self.hass.states.get(rest.entity_id).state, "on")
        account_rest = self._account_state("rest", "binary_sensor")
        self.assertEqual(account_rest.state, "on")
        self.assertIsNone(registry.async_get(account_rest.entity_id).hidden_by)

        registry.async_update_entity(rest.entity_id, hidden_by=None)
        self.assertTrue(await self.hass.config_entries.async_reload(self.entry.entry_id))
        await self.hass.async_block_till_done()
        self.assertIsNone(registry.async_get(rest.entity_id).hidden_by)

    async def test_idle_socket_renews_after_45_minutes_without_extra_rest(self):
        coordinator, sockets = await self._open_socket()
        self.assertIsNotNone(coordinator._idle_watchdog)
        self.assertEqual(coordinator.update_interval, timedelta(minutes=10))
        parked_time = datetime.now(UTC).isoformat()
        self.clock.return_value = 3699
        await sockets[0].send_json({"Id": "car", "LastModified": parked_time})
        await self._wait_for(lambda: "car" in coordinator.push_received)
        coordinator._check_idle_socket(coordinator._socket)
        self.assertFalse(sockets[0].closed)
        self.assertFalse(coordinator.push_telemetry)
        MojioClient.vehicles.reset_mock()
        self.clock.return_value = 3700
        original_socket = coordinator._socket
        coordinator._check_idle_socket(original_socket)
        await self._wait_for(lambda: len(sockets) == 2 and coordinator.connected)
        self.assertTrue(sockets[0].closed)
        self.assertIsNotNone(coordinator.last_idle_reconnect)
        self.assertFalse(coordinator.last_silence_reconnect)
        self.assertEqual(coordinator.update_interval, timedelta(minutes=10))
        MojioClient.vehicles.assert_not_awaited()

        coordinator._check_idle_socket(original_socket)
        self.assertIsNotNone(coordinator._idle_watchdog)
        self.clock.return_value = 6200
        await sockets[1].send_json({"Id": "car", "LastContactTime": parked_time})
        await self._wait_for(lambda: "car" in coordinator.push_telemetry)
        self.clock.return_value = 6400
        coordinator._check_idle_socket(coordinator._socket)
        self.assertFalse(sockets[1].closed)
        self.assertEqual(MojioClient.connect.await_count, 2)
        MojioClient.vehicles.assert_not_awaited()

    async def test_late_websocket_measurements_only_fill_missing_archive_values(self):
        c, sockets = await self._open_socket()
        now = datetime.now(UTC).replace(microsecond=0)
        older_time = now - timedelta(seconds=20)
        missing_time = now - timedelta(seconds=10)

        def speed(when, value):
            return {"Timestamp": when.isoformat(), "Unit": "KilometersPerHour", "Value": value}

        def location(when, lat, lng, accuracy=None):
            result = {"Timestamp": when.isoformat(), "Lat": lat, "Lng": lng}
            if accuracy is not None:
                result["Accuracy"] = {"Unit": "Meters", "Value": accuracy}
            return result

        await sockets[0].send_json({
            "Id": "car", "LastModified": older_time.isoformat(), "Speed": speed(older_time, 40),
            "Location": location(older_time, 49.1, 15.1),
        })
        await self._wait_for(lambda: c.data["car"].values["speed"] == 40)
        await c.archive.flush()
        await sockets[0].send_json({
            "Id": "car", "LastModified": now.isoformat(), "Speed": speed(now, 83),
            "Location": location(now, 49.2, 15.2),
        })
        await self._wait_for(lambda: c.data["car"].values["speed"] == 83)
        last_applied = c.push_times["car"]
        delayed = {
            "Id": "car", "LastModified": missing_time.isoformat(), "Speed": speed(missing_time, 57),
            "Location": location(missing_time, 49.15, 15.15, 4),
        }
        await sockets[0].send_json(delayed)
        await self._wait_for(lambda: c.push_received["car"] > last_applied)
        self.assertEqual(c.push_times["car"], last_applied)
        self.assertEqual(c.push_telemetry["car"], last_applied)
        self.assertEqual(float(self._value("speed")), 83)

        self.assertEqual(c._handle_message(delayed), ("older_vehicle_snapshot", 0))
        self.assertEqual(c._handle_message({
            "Id": "car", "LastModified": older_time.isoformat(), "Speed": speed(older_time, 7),
            "Location": location(older_time, 48, 16, 2),
        }), ("older_vehicle_snapshot", 2))
        self.assertEqual(c._handle_message({
            "Id": "car", "LastModified": older_time.isoformat(), "Speed": speed(now, 10),
            "Location": location(now, 48, 16, 2),
        }), ("older_vehicle_snapshot", 2))
        self.assertEqual(c._handle_message({
            "Id": "car",
            "Speed": speed(missing_time + timedelta(seconds=1), 64),
            "Location": {"Timestamp": missing_time.isoformat(), "Lat": 49.16},
            "Battery": {"Value": 13},
        }), ("state_applied", 1))
        self.assertEqual(float(self._value("battery")), 13)
        self.assertEqual(float(self._value("speed")), 83)
        self.assertGreater(c.push_times["car"], c.push_telemetry["car"])
        await c.archive.flush()
        with c.archive.store.connect() as db:
            rows = db.execute(
                "SELECT time,speed,lat,lon,accuracy FROM samples WHERE car=? AND time>=? ORDER BY time",
                ("car", older_time.timestamp()),
            ).fetchall()
        self.assertEqual(rows, [
            (older_time.timestamp(), 40, 49.1, 15.1, None),
            (missing_time.timestamp(), 57, 49.15, 15.15, 4),
            (missing_time.timestamp() + 1, 64, None, None, None),
            (now.timestamp(), 83, 49.2, 15.2, None),
        ])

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
                "LastContactTime": when.isoformat(),
                "ParkedState": {"Value": False},
                "VehicleStatus": {"Value": "Driving"},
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
        self.assertEqual(coordinator.update_interval, timedelta(minutes=10))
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
        self.assertEqual(self._account_state("rest", "binary_sensor").state, "off")
        self.assertEqual(float(self._value("battery")), 13.5)
        self.assertEqual(states, [])

        MojioClient.account_id.side_effect = MojioError
        self.assertTrue(await hass.config_entries.async_reload(self.entry.entry_id))
        await hass.async_block_till_done()
        coordinator = self.entry.runtime_data
        self.assertFalse(coordinator.ready.is_set())
        self.assertEqual(float(self._value("battery")), 13.5)
        self.assertEqual(self._value("push_time"), push)
        self.assertEqual(self._account_state("websocket", "binary_sensor").state, "off")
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
        self.assertEqual(self._account_state("rest", "binary_sensor").state, "on")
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
        self.assertIn("car", self.entry.runtime_data.data)
        await self.entry.runtime_data.async_refresh()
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

    async def test_trip_book_actions_use_local_archive(self):
        hass = self.hass
        tracker = self._id("location", "device_tracker")
        archive = self.entry.runtime_data.archive
        anchor = datetime(2026, 12, 25, 12, tzinfo=UTC)
        records = [
            {
                "Id": f"leg-{i}",
                "Completed": True,
                "StartTimestamp": (anchor + timedelta(minutes=i)).isoformat(),
                "EndTimestamp": (anchor + timedelta(minutes=i, seconds=30)).isoformat(),
                "Distance": {"Unit": "Kilometers", "Value": 10},
            }
            for i in (1, 0)
        ]
        await archive.write(archive.store.save_page, "car", records)

        async def call(service, **data):
            response = await hass.services.async_call(
                DOMAIN, service, {"entity_id": tracker, **data}, blocking=True, return_response=True
            )
            return response[tracker]

        original = await call("get_trips", completed_only=True, period="2026-12-25")
        focused = await call(
            "get_trips", view="parts", period="2026-12-25", limit=1, focus_trip="leg-0"
        )
        self.assertEqual(focused["offset"], 1)
        self.assertEqual(focused["trips"][0]["trip_id"], "leg-0")
        by_date = await call("get_trips", completed_only=True, limit=1, focus_date="2026-12-24")
        self.assertGreaterEqual(by_date["offset"], 0)
        self.assertTrue(by_date["trips"])
        tag = await call("edit_trips", operation="save_tag", name="Rodina", color="#38e6c6")
        changes = await call(
            "edit_trips", operation="apply_tags", trips=["leg-0", "leg-1"], tags=[tag["id"]]
        )
        self.assertEqual(changes["count"], 2)
        tagged = await call("get_trips", period="2026-12-25", tag=tag["id"])
        self.assertEqual({row["trip_id"] for row in tagged["trips"]}, {"leg-0", "leg-1"})
        renamed = await call(
            "edit_trips", operation="save_tag", target=tag["id"], name="Výlet", color="#aabbcc"
        )
        self.assertEqual(renamed["tags"][0]["name"], "Výlet")
        removed = await call("edit_trips", operation="delete_tag", target=tag["id"])
        self.assertEqual(removed["tags"], [])
        self.assertEqual((await call("get_trips", period="2026-12-25", tag=tag["id"]))["trips"], [])
        hidden = await call("edit_trips", operation="hide", trips=["leg-0", "leg-1"])
        self.assertEqual(hidden["count"], 2)
        parts = await call("get_trips", view="parts", period="2026-12-25")
        self.assertEqual(parts["trips"], [])
        hidden = await call("get_trips", view="hidden", period="2026-12-25")
        self.assertEqual({row["trip_id"] for row in hidden["trips"]}, {"leg-0", "leg-1"})
        for trip in hidden["trips"]:
            await call("edit_trips", operation="restore", target=trip["trip_id"])
        joined = await call("edit_trips", operation="join", trips=["leg-0", "leg-1"], name="Výlet")
        page = await call(
            "get_trips", completed_only=True, period="2026-12-25", known_key=original["key"]
        )
        (trip,) = page["trips"]
        self.assertEqual((trip["trip_id"], trip["trip_distance"]), (joined["id"], 20))
        history = await call(
            "get_trip_history",
            trip_start=trip["trip_start"],
            trip_id=trip["trip_id"],
            include_chapters=True,
        )
        self.assertEqual(history["chapters"][0]["duration"], 30)
        await call("edit_trips", operation="hide", target=trip["trip_id"])
        self.assertEqual(
            (await call("get_trips", completed_only=True, period="2026-12-25"))["trips"], []
        )
        hidden = await call("get_trips", view="hidden")
        self.assertEqual(hidden["trips"][0]["trip_id"], trip["trip_id"])
        await call("edit_trips", operation="restore", target=trip["trip_id"])
        self.assertEqual(
            len((await call("get_trips", completed_only=True, period="2026-12-25"))["trips"]), 1
        )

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
            await hass.services.async_call(
                DOMAIN, "edit_trips", {**data, "operation": "hide", "target": "last"}, blocking=True
            )
            self.assertIs(archive._heat_tasks["car"], task)
            pending = (
                await hass.services.async_call(
                    DOMAIN, "get_heatmap", data, blocking=True, return_response=True
                )
            )[tracker]
            self.assertFalse(pending["running"])
            self.assertTrue(pending["pending"])
            self.assertEqual(pending["updated"], summary["updated"])
            self.assertEqual(pending["maxima"], summary["maxima"])

            await hass.services.async_call(DOMAIN, "update_heatmap", data, blocking=True)
            task = archive._heat_tasks["car"]
            await asyncio.wait_for(asyncio.shield(task), 10)
            latest = (
                await hass.services.async_call(
                    DOMAIN, "get_heatmap", data, blocking=True, return_response=True
                )
            )[tracker]
            self.assertEqual(latest["maxima"], {})
            self.assertFalse(latest["pending"])
            await hass.services.async_call(
                DOMAIN,
                "edit_trips",
                {**data, "operation": "restore", "target": "last"},
                blocking=True,
            )
            self.assertIs(archive._heat_tasks["car"], task)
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

    async def test_heatmap_does_not_repeat_a_stale_calculation(self):
        archive = self.entry.runtime_data.archive
        tracker = self._id("location", "device_tracker")
        with patch.object(archive.heatmap, "publish", side_effect=[False, True]) as publish:
            await self.hass.services.async_call(
                DOMAIN, "update_heatmap", {"entity_id": tracker}, blocking=True
            )
            await asyncio.wait_for(asyncio.shield(archive._heat_tasks["car"]), 10)
        publish.assert_called_once()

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
            Page([trip(n) for n in range(12, 65)], 54, 1),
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

    async def test_polling_intervals_start_finish_and_outage(self):
        c, sockets = await self._open_socket()
        self.assertEqual(c.update_interval, timedelta(minutes=10))
        self.assertTrue(c.connected)
        MojioClient.activities.reset_mock()
        MojioClient.devices.reset_mock()
        await sockets[0].send_json({"Id": "car"})
        await sockets[0].send_json({"Id": "car", "LastContactTime": "0001-01-01T00:00:00+01:00"})
        await sockets[0].send_json({"Id": "car", "Battery": {"Value": 13}})
        await self._wait_for(lambda: self._value("battery") == "13")
        self.assertTrue(c.connected)
        self.clock.return_value += 599
        await c.async_refresh()
        self.assertEqual(MojioClient.devices.await_count, 1)
        self.assertEqual(MojioClient.activities.await_count, 1)
        self.vehicle = self.vehicle.copy()
        self._drive()
        MojioClient.vehicles.return_value = [self.vehicle]
        before = MojioClient.vehicles.await_count
        await sockets[0].send_json(self.vehicle)
        await self._wait_for(lambda: MojioClient.vehicles.await_count > before)
        await self.hass.async_block_till_done()
        self.assertEqual(c.update_interval, timedelta(minutes=1))
        self.assertEqual(self._value("driving", "binary_sensor"), "on")
        self.vehicle = {
            **self.vehicle,
            "ParkedState": {"Value": True},
            "VehicleStatus": {"Value": "Stopped"},
            "IgnitionState": {"Value": False},
        }
        MojioClient.vehicles.return_value = [self.vehicle]
        MojioClient.trips.reset_mock()
        await c.async_refresh()
        MojioClient.trips.assert_awaited_once()
        self.assertIn("car", c._finishing)
        self.assertEqual(c.update_interval, timedelta(minutes=1))
        for seconds in (60, 120, 300):
            self.clock.return_value += seconds
            await c.async_refresh()
        self.assertNotIn("car", c._finishing)
        self.assertEqual(c.update_interval, timedelta(minutes=10))
        c._set_connected(False)
        self.assertEqual(c.update_interval, timedelta(minutes=1))
        MojioClient.vehicles.side_effect = MojioError
        with self.assertLogs("custom_components.chytre_auto.coordinator", level="WARNING"):
            for seconds in (60, 120, 240, 300):
                await c.async_refresh()
                self.assertEqual(c.update_interval, timedelta(seconds=seconds))
        MojioClient.vehicles.side_effect = None
        await c.async_refresh()
        self.assertTrue(c._retry_socket.is_set())
        self.assertEqual(c.update_interval, timedelta(minutes=1))

    async def test_silence_despite_empty_messages(self):
        c, sockets = await self._open_socket()
        self._drive()
        self.clock.return_value = 1029
        await c.async_refresh()
        await sockets[0].send_json({"Id": "car"})
        await sockets[0].send_json({"Id": "car", "LastModified": datetime.now(UTC).isoformat()})
        await asyncio.sleep(0.03)
        self.assertNotIn("car", c._last_live)
        self.clock.return_value = 1030
        await c.async_refresh()
        await self._wait_for(lambda: len(sockets) == 2)
        self.assertEqual(len(c.last_silence_reconnect), 1)

    async def test_disconnect_does_not_wait_for_rest(self):
        c, sockets = await self._open_socket()
        waiting = asyncio.Event()
        release = asyncio.Event()

        async def slow():
            waiting.set()
            await release.wait()
            return [self.vehicle]

        MojioClient.vehicles.side_effect = slow
        try:
            await sockets[0].close()
            await asyncio.wait_for(waiting.wait(), timeout=3)
            c._retry_socket.set()
            await self._wait_for(lambda: len(sockets) == 2 and c.connected)
        finally:
            release.set()
            await self.hass.async_block_till_done()

    async def test_live_requests_share_one_fetch_and_keep_route_private(self):
        c = self.entry.runtime_data
        self.vehicle = self.vehicle.copy()
        self._drive()
        self.vehicle["CurrentTrip"] = "active"
        MojioClient.vehicles.return_value = [self.vehicle]
        await c.async_refresh()
        tracker = self._id("location", "device_tracker")

        async def get(**kwargs):
            result = await self.hass.services.async_call(
                DOMAIN,
                "get_trips",
                {"entity_id": tracker, "limit": 3, **kwargs},
                blocking=True,
                return_response=True,
            )
            return result[tracker]

        c._invalidate_trips("car")
        MojioClient.trips.reset_mock()
        results = await asyncio.gather(*(get(include_polyline=i == 0) for i in range(5)))
        self.assertEqual(MojioClient.trips.await_count, 1)
        self.assertIn("polyline", results[0]["trips"][0])
        self.assertNotIn("polyline", results[1]["trips"][0])
        await get()
        self.assertEqual(MojioClient.trips.await_count, 1)
        c._invalidate_trips("car")
        MojioClient.trips.return_value = [
            {**MojioClient.trips.return_value[0], "VehicleId": "other", "Polyline": "other"}
        ]
        fallback = await get(include_polyline=True)
        self.assertTrue(fallback["live_error"])
        self.assertEqual(fallback["trips"][0]["polyline"], "test")
        c._trip_check["car"] = 0
        await c.async_refresh()
        self.assertTrue(c.rest_available)
        self.assertEqual(c.data["car"].trip["Id"], "last")
        self.assertTrue((await get(completed_only=True))["sync_error"])

    async def test_archive_revision_detail_and_corrected_event(self):
        c = self.entry.runtime_data
        tracker = self._id("location", "device_tracker")

        async def service(name, **kwargs):
            result = await self.hass.services.async_call(
                DOMAIN, name, {"entity_id": tracker, **kwargs}, blocking=True, return_response=True
            )
            return result[tracker]

        await c.archive.flush()
        book = await service("get_trips", completed_only=True)
        item = book["trips"][0]
        self.assertNotIn("polyline", item)
        self.assertEqual(item["trip_id"], "last")
        same = await service("get_trips", completed_only=True, known_key=book["key"])
        self.assertTrue(same["unchanged"])
        detail = await service(
            "get_trip_history",
            trip_start=item["trip_start"],
            trip_id=item["trip_id"],
            include_polyline=True,
        )
        self.assertEqual(detail["polyline"], "test")
        c._handle_message(
            {
                "Id": "car",
                "Speed": {
                    "Value": 15,
                    "Unit": "KilometersPerHour",
                    "Timestamp": "2026-01-01T10:00:15Z",
                },
            }
        )
        await c.archive.flush()
        changed = await service("get_trips", completed_only=True, known_key=book["key"])
        self.assertNotEqual(book["key"], changed["key"])
        self.assertNotEqual(item["history_key"], changed["trips"][0]["history_key"])
        c._next_details = 0
        MojioClient.activities.return_value = [
            {**MojioClient.activities.return_value[0], "NameMap": {"cs": "Opraveno"}}
        ]
        await c.async_refresh()
        self.assertEqual((await service("get_activities"))["activities"][0]["activity"], "Opraveno")

    async def test_detail_key_follows_only_relevant_samples_and_trip_changes(self):
        archive = self.entry.runtime_data.archive
        tracker = self._id("location", "device_tracker")

        async def keys():
            result = await self.hass.services.async_call(
                DOMAIN,
                "get_trips",
                {"entity_id": tracker, "completed_only": True},
                blocking=True,
                return_response=True,
            )
            return {t["trip_id"]: t["history_key"] for t in result[tracker]["trips"]}

        await archive.flush()
        trip = MojioClient.trips.return_value[0]
        older = {
            **trip,
            "Id": "older",
            "StartTimestamp": "2025-12-01T10:00:00Z",
            "EndTimestamp": "2025-12-01T10:02:00Z",
        }
        await archive.head("car", [trip, older])
        original = await keys()
        stamp = datetime(2026, 1, 1, 10, 1, tzinfo=UTC).timestamp()
        sample = (stamp, 20, None, None, None, None, None, None)
        await archive._commit({"car": [sample]})
        after = await keys()
        self.assertEqual(original["older"], after["older"])
        self.assertNotEqual(original["last"], after["last"])
        outside = (stamp + 3600, *sample[1:])
        await archive._commit({"car": [sample, outside]})
        self.assertEqual(after, await keys())
        await archive.head("car", [trip, {**older, "Polyline": "updated"}])
        corrected = await keys()
        self.assertEqual(after["last"], corrected["last"])
        self.assertNotEqual(after["older"], corrected["older"])

    async def test_concurrent_trip_correction_does_not_tag_stale_details(self):
        archive = self.entry.runtime_data.archive
        tracker = self._id("location", "device_tracker")
        read = archive.read

        async def page(**params):
            result = await self.hass.services.async_call(
                DOMAIN,
                "get_trips",
                {"entity_id": tracker, "completed_only": True, **params},
                blocking=True,
                return_response=True,
            )
            return result[tracker]

        async def read_then_correct(*args):
            result = await read(*args)
            trip = MojioClient.trips.return_value[0]
            await archive.head("car", [{**trip, "Polyline": "updated"}])
            return result

        await archive.flush()
        with patch.object(archive, "read", read_then_correct):
            first = await page()
        second = await page(known_key=first["key"])
        self.assertNotEqual(first["key"], second["key"])
        self.assertNotEqual(first["trips"][0].get("history_key"), second["trips"][0]["history_key"])

    async def test_missing_vehicle_recovers_then_explicit_deletion(self):
        c = self.entry.runtime_data
        MojioClient.vehicles.return_value = []
        await c.async_refresh()
        self.assertEqual(self._value("battery"), "unavailable")
        self.assertIn("car", c.data)
        MojioClient.vehicles.return_value = [self.vehicle]
        await c.async_refresh()
        self.assertEqual(float(self._value("battery")), 12)
        c.client.deleted_vehicles = {"car"}
        MojioClient.vehicles.return_value = []
        await c.async_refresh()
        self.assertFalse(c.data)

    async def test_resync_trips_respects_local_month_and_preserves_older_data(self):
        c = self.entry.runtime_data
        tracker = self._id("location", "device_tracker")

        async def resync(period):
            await self.hass.services.async_call(
                DOMAIN, "resync_trips", {"entity_id": tracker, "period": period}, blocking=True
            )

        with self.assertRaises(HomeAssistantError):
            await resync("2026-02-31")
        base = MojioClient.trips.return_value[0]
        march = {
            **base,
            "Id": "march",
            "StartTimestamp": "2026-03-29T02:00:00Z",
            "EndTimestamp": "2026-03-29T02:02:00Z",
        }
        MojioClient.trips.reset_mock()
        MojioClient.trips.return_value = Page([march, {**base, "Deleted": True}], 2, 0)
        await resync("2026-03")
        await c.archive._active["car"]
        MojioClient.trips.assert_awaited_once()
        self.assertEqual(
            MojioClient.trips.await_args.kwargs["before"], "2026-03-31T21:59:59.999999+00:00"
        )
        book = await c.archive.read(c.archive.store.trips, "car", 10, 0, False, False)
        self.assertEqual([x["trip_id"] for x in book["trips"]], ["march", "last"])
        self.assertTrue(book["complete"])

    async def test_missing_vehicle_stays_unavailable_until_verified_after_reload(self):
        MojioClient.vehicles.return_value = []
        await self.entry.runtime_data.async_refresh()
        MojioClient.vehicles.side_effect = MojioError
        self.assertTrue(await self.hass.config_entries.async_reload(self.entry.entry_id))
        await self.hass.async_block_till_done()
        self.assertEqual(self._value("battery"), "unavailable")
        self.assertIn("car", self.entry.runtime_data.missing)
        MojioClient.vehicles.side_effect = None
        MojioClient.vehicles.return_value = [self.vehicle]
        await self.entry.runtime_data.async_refresh()
        self.assertEqual(float(self._value("battery")), 12)

    async def test_parked_day_check_count(self):
        c, _ = await self._open_socket()
        for request in (
            MojioClient.vehicles,
            MojioClient.devices,
            MojioClient.activities,
            MojioClient.trips,
        ):
            request.reset_mock()
        for _ in range(144):
            self.assertEqual(c.update_interval, timedelta(minutes=10))
            self.clock.return_value += c.update_interval.total_seconds()
            c.data = await c._async_update_data()
        self.assertEqual(MojioClient.vehicles.await_count, 144)
        self.assertEqual(MojioClient.devices.await_count, 144)
        self.assertEqual(MojioClient.activities.await_count, 144)
        self.assertEqual(MojioClient.trips.await_count, 4)

    async def test_current_trip_id_prompts_check_once_and_older_details_do_not_replace_latest(self):
        c = self.entry.runtime_data
        with patch.object(c, "_request_refresh") as refresh:
            c._handle_message({"Id": "car", "CurrentTrip": {"Id": "new"}})
            c._handle_message({"Id": "car", "CurrentTrip": {"Id": "new", "Distance": 7}})
            c._handle_message({"Id": "car", "Battery": {"Value": 13}})
            refresh.assert_called_once()
        last = MojioClient.trips.return_value[0]
        self.vehicle["LastTripId"] = "new"
        MojioClient.trips.return_value = Page(
            [
                {
                    **last,
                    "Id": "earlier",
                    "StartTimestamp": "2025-12-30T10:00:00Z",
                    "EndTimestamp": "2025-12-30T10:02:00Z",
                }
            ],
            1,
            0,
        )
        await c.async_refresh()
        self.assertTrue(c.archive.status("car")["sync_error"])
        self.assertEqual(c.data["car"].trip["Id"], "last")
        self.vehicle["LastTripId"] = "last"
        MojioClient.trips.return_value = Page([last], 1, 0)
        await c.async_refresh()
        self.assertFalse(c.archive.status("car")["sync_error"])
