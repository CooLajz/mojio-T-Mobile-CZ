"""Chytré auto – T-Mobile CZ."""

from pathlib import Path

import voluptuous as vol
from homeassistant.components.http import StaticPathConfig
from homeassistant.const import (
    CONF_PASSWORD,
    CONF_USERNAME,
    EVENT_HOMEASSISTANT_STOP,
    Platform,
)
from homeassistant.core import HomeAssistant, SupportsResponse
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import service
from homeassistant.helpers.aiohttp_client import async_create_clientsession
from homeassistant.loader import async_get_integration
from homeassistant.setup import async_when_setup

from .api import MojioClient, restrict_socket_redirects
from .coordinator import DOMAIN, ChytreAutoCoordinator, ChytreAutoEntry
from .entity import LEGACY_CONNECTION_KEYS, account_device_id
from .heatmap import LAYER_NAMES
from .socket_trace import SocketTrace, SocketTraceDownload
from .state import state_store
from .trip_store import TripStore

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
    async_when_setup(hass, "http", _async_register_socket_trace)
    summaries = ("get_consumption", "get_distance")
    heatmap_actions = ("update_heatmap", "reset_heatmap")
    for action in (
        "get_trips",
        "edit_trips",
        "resync_trips",
        "get_activities",
        *summaries,
        "get_trip_history",
        "get_heatmap",
        *heatmap_actions,
    ):
        fields = {
            vol.Optional("limit", default=10): vol.All(vol.Coerce(int), vol.Range(min=1, max=50))
        }
        if action in ("get_trips", "get_activities", *summaries):
            fields[vol.Optional("offset", default=0)] = vol.All(
                vol.Coerce(int),
                vol.Range(min=0, max=12000 if action in summaries else 50000),
            )
        if action in summaries:
            fields[vol.Optional("period", default="day")] = vol.In(["day", "month"])
        if action in (*summaries, "get_trips"):
            fields[vol.Optional("tag")] = cv.string
        if action == "get_consumption":
            fields[vol.Optional("min_km", default=1.0)] = vol.All(
                vol.Coerce(float), vol.Range(min=0, max=10000)
            )
        if action == "get_trip_history":
            fields = {
                vol.Required("trip_start"): cv.string,
                vol.Optional("live", default=False): cv.boolean,
                vol.Optional("trip_id"): cv.string,
                vol.Optional("include_polyline", default=False): cv.boolean,
                vol.Optional("since"): cv.string,
                vol.Optional("include_chapters", default=False): cv.boolean,
            }
        if action == "resync_trips":
            fields = {vol.Required("period"): cv.string}
        if action == "get_trips":
            fields[vol.Optional("known_key")] = cv.string
            fields[vol.Optional("focus_trip")] = cv.string
            fields[vol.Optional("focus_date")] = cv.string
            fields[vol.Optional("view", default="visible")] = vol.In(["visible", "hidden", "parts"])
            fields[vol.Optional("period")] = cv.string
            for distance_filter in ("min_km", "consumption_min_km"):
                fields[vol.Optional(distance_filter)] = vol.All(
                    vol.Coerce(float), vol.Range(min=0, max=10000)
                )
            fields[vol.Optional("completed_only", default=False)] = cv.boolean
            fields[vol.Optional("include_route", default=False)] = cv.boolean
            fields[vol.Optional("include_polyline", default=False)] = cv.boolean
        if action == "get_heatmap":
            fields = {
                vol.Optional("days", default=30): vol.Any(
                    None, vol.All(vol.Coerce(int), vol.Range(min=1))
                ),
                vol.Optional("known_key", default=None): vol.Any(None, cv.string),
                vol.Optional("viewport", default=None): vol.Any(
                    None,
                    vol.All(
                        [vol.All(vol.Coerce(float), vol.Range(min=0, max=1))],
                        vol.Length(min=4, max=4),
                    ),
                ),
                vol.Optional("zoom", default=12): vol.All(
                    vol.Coerce(int), vol.Range(min=1, max=19)
                ),
                vol.Optional("layer", default="routes"): vol.In(LAYER_NAMES),
            }
        if action in heatmap_actions:
            fields = {}
        if action == "edit_trips":
            fields = {
                vol.Required("operation"): vol.In(
                    [
                        "join",
                        "edit_journey",
                        "unjoin",
                        "hide",
                        "restore",
                        "set_tags",
                        "apply_tags",
                        "save_tag",
                        "delete_tag",
                        "name_pause",
                    ]
                ),
                vol.Optional("target"): cv.string,
                vol.Optional("trips", default=list): vol.All([cv.string], vol.Length(max=100)),
                vol.Optional("name"): vol.All(cv.string, vol.Length(max=80)),
                vol.Optional("color"): cv.string,
                vol.Optional("tags", default=list): vol.All([cv.string], vol.Length(max=100)),
                vol.Optional("remove_tags", default=list): vol.All(
                    [cv.string], vol.Length(max=100)
                ),
                vol.Optional("after"): cv.string,
            }
        service.async_register_platform_entity_service(
            hass,
            DOMAIN,
            action,
            entity_domain=Platform.DEVICE_TRACKER,
            func="async_" + action,
            schema=fields,
            supports_response=SupportsResponse.NONE
            if action in (*heatmap_actions, "resync_trips")
            else SupportsResponse.OPTIONAL
            if action == "edit_trips"
            else SupportsResponse.ONLY,
            admin_only=action == "edit_trips",
        )
    return True


async def _async_register_socket_trace(hass: HomeAssistant, _component: str) -> None:
    hass.http.register_view(SocketTraceDownload)


async def async_migrate_entry(hass: HomeAssistant, entry: ChytreAutoEntry) -> bool:
    if entry.version != 1:
        return False
    if entry.minor_version == 1:  # Účty z verzí do 0.3.15 mají diagnostiku u každého vozu.
        registry = er.async_get(hass)
        account_prefix = f"{account_device_id(entry)}_"
        for record in er.async_entries_for_config_entry(registry, entry.entry_id):
            if (
                record.domain == "binary_sensor"
                and not record.unique_id.startswith(account_prefix)
                and record.unique_id.rsplit("_", 1)[-1] in LEGACY_CONNECTION_KEYS
                and record.hidden_by is None
            ):
                registry.async_update_entity(
                    record.entity_id, hidden_by=er.RegistryEntryHider.INTEGRATION
                )
        hass.config_entries.async_update_entry(entry, minor_version=2)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ChytreAutoEntry) -> bool:
    client = create_client(hass, entry.data)
    coordinator = ChytreAutoCoordinator(hass, entry, client)
    await coordinator.async_prepare()
    entry.runtime_data = coordinator
    entry.async_on_unload(entry.add_update_listener(coordinator.async_update_options))
    entry.async_on_unload(
        hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STOP, coordinator.archive.close)
    )
    entry.async_on_unload(
        hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STOP, coordinator.socket_trace.async_close)
    )
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_create_background_task(hass, coordinator.run_socket(), "Mojio WebSocket")
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ChytreAutoEntry) -> bool:
    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    await entry.runtime_data.async_close()
    return True


async def async_remove_entry(hass: HomeAssistant, entry: ChytreAutoEntry) -> None:
    await hass.async_add_executor_job(TripStore.for_entry(hass, entry).remove)
    await hass.async_add_executor_job(SocketTrace(hass, entry.entry_id).remove)
    await state_store(hass, entry).async_remove()
