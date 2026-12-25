"""Chytré auto – T-Mobile CZ."""

from pathlib import Path

import voluptuous as vol
from homeassistant.components.http import StaticPathConfig
from homeassistant.const import CONF_PASSWORD, CONF_USERNAME, Platform
from homeassistant.core import HomeAssistant, SupportsResponse
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import service
from homeassistant.helpers.aiohttp_client import async_create_clientsession
from homeassistant.loader import async_get_integration
from homeassistant.setup import async_when_setup

from .api import MojioClient, restrict_socket_redirects
from .coordinator import DOMAIN, ChytreAutoCoordinator, ChytreAutoEntry
from .state import state_store

PLATFORMS = (Platform.DEVICE_TRACKER, Platform.BINARY_SENSOR, Platform.SENSOR)
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


def create_client(hass: HomeAssistant, data, *, auto_cleanup=True) -> MojioClient:
    session = async_create_clientsession(
        hass, auto_cleanup=auto_cleanup, middlewares=(restrict_socket_redirects,)
    )
    return MojioClient(session, data[CONF_USERNAME], data[CONF_PASSWORD])


async def _async_register_cards(hass: HomeAssistant, _component: str) -> None:
    """Jedna verze modulu pro všechny účty. Bez frontendu zůstane integrace funkční."""
    from homeassistant.components.frontend import add_extra_js_url

    version = (await async_get_integration(hass, DOMAIN)).version
    url = f"/chytre_auto/cards/{version}"
    await hass.http.async_register_static_paths(
        [StaticPathConfig(url, str(Path(__file__).parent / "cards"), cache_headers=True)]
    )
    add_extra_js_url(hass, f"{url}/cards.js")


async def async_setup(hass: HomeAssistant, config) -> bool:
    async_when_setup(hass, "frontend", _async_register_cards)
    for action in ("get_trips", "get_activities"):
        fields = {
            vol.Optional("limit", default=10): vol.All(vol.Coerce(int), vol.Range(min=1, max=50))
        }
        if action == "get_trips":
            fields[vol.Optional("include_route", default=False)] = cv.boolean
            fields[vol.Optional("include_polyline", default=False)] = cv.boolean
        service.async_register_platform_entity_service(
            hass,
            DOMAIN,
            action,
            entity_domain=Platform.DEVICE_TRACKER,
            func="async_" + action,
            schema=fields,
            supports_response=SupportsResponse.ONLY,
        )
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ChytreAutoEntry) -> bool:
    client = create_client(hass, entry.data)
    coordinator = ChytreAutoCoordinator(hass, entry, client)
    await coordinator.async_prepare()
    entry.runtime_data = coordinator
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_create_background_task(hass, coordinator.run_socket(), "Mojio WebSocket")
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ChytreAutoEntry) -> bool:
    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    await entry.runtime_data.async_close()
    return True


async def async_remove_entry(hass: HomeAssistant, entry: ChytreAutoEntry) -> None:
    await state_store(hass, entry).async_remove()
