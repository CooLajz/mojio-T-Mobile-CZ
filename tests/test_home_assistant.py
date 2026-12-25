"""Zavedení integrace do Home Assistantu bez připojení k účtu Mojio."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from homeassistant import bootstrap, loader
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import EVENT_STATE_CHANGED
from homeassistant.core import HomeAssistant, callback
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
        trip = {"Id": "last", "Completed": True, "Polyline": "test", "Duration": "00:02:00"}
        self.enterContext(
            patch.multiple(
                MojioClient,
                account_id=AsyncMock(return_value="account"),
                vehicles=AsyncMock(return_value=[self.vehicle]),
                devices=AsyncMock(return_value=[]),
                activities=AsyncMock(return_value=[]),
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

    async def test_config_flow_entities_and_history(self):
        """Prověří nastavení, entity a historii při nedostupném WebSocketu."""
        tracker = self._id("location", "device_tracker")
        self.assertEqual(self.hass.states.get(tracker).attributes["latitude"], 49)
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
