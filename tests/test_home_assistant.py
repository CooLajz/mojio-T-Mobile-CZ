"""Zavedení integrace do Home Assistantu bez připojení k účtu Mojio."""

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from homeassistant import bootstrap, loader
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er

from custom_components.chytre_auto import DOMAIN
from custom_components.chytre_auto.api import MojioClient, MojioError


class HomeAssistantTest(IsolatedAsyncioTestCase):
    async def test_config_flow_entities_and_history(self):
        """Prověří nastavení, entity a historii při nedostupném WebSocketu."""
        with TemporaryDirectory() as config:
            components = Path(__file__).resolve().parents[1] / "custom_components"
            Path(config, "custom_components").symlink_to(components)
            hass = HomeAssistant(config)
            loader.async_setup(hass)
            hass.config.skip_pip = True
            try:
                await self._check_integration(hass)
            finally:
                await hass.async_stop(force=True)

    async def _check_integration(self, hass):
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
        vehicle = {
            "Id": "car",
            "Name": "Testovací vůz",
            "Location": {"Lat": 49, "Lng": 15},
            "ParkedState": {"Value": True},
            "LastTripId": "last",
        }
        trip = {"Id": "last", "Completed": True, "Polyline": "test"}
        with patch.multiple(
            MojioClient,
            account_id=AsyncMock(return_value="account"),
            vehicles=AsyncMock(return_value=[vehicle]),
            devices=AsyncMock(return_value=[]),
            activities=AsyncMock(return_value=[]),
            trips=AsyncMock(return_value=[trip]),
            connect=AsyncMock(side_effect=MojioError),
        ):
            result = await hass.config_entries.flow.async_init(
                DOMAIN, context={"source": "user"}, data={"username": "demo", "password": "test"}
            )
            await hass.async_block_till_done()
            entry = result["result"]
            self.assertEqual(entry.state, ConfigEntryState.LOADED)
            registry = er.async_get(hass)
            tracker = registry.async_get_entity_id("device_tracker", DOMAIN, "car_location")
            parked = registry.async_get_entity_id("binary_sensor", DOMAIN, "car_parked")
            self.assertEqual(hass.states.get(tracker).attributes["latitude"], 49)
            self.assertTrue(hass.states.is_state(parked, "on"))
            for include_route in (False, True):
                response = await hass.services.async_call(
                    DOMAIN,
                    "get_trips",
                    {"entity_id": tracker, "include_route": include_route},
                    blocking=True,
                    return_response=True,
                )
                self.assertEqual("polyline" in response[tracker]["trips"][0], include_route)
            self.assertTrue(await hass.config_entries.async_unload(entry.entry_id))
            self.assertEqual(entry.state, ConfigEntryState.NOT_LOADED)
