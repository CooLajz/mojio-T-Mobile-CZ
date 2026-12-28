"""Přihlášení a nastavení českého účtu Chytré auto."""

from datetime import timedelta

import voluptuous as vol
from homeassistant.components.http import current_request
from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.const import CONF_PASSWORD, CONF_USERNAME, UnitOfTime
from homeassistant.core import callback
from homeassistant.helpers.network import NoURLAvailableError, get_url
from homeassistant.helpers.selector import (
    NumberSelector,
    NumberSelectorConfig,
    NumberSelectorMode,
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
)

from . import create_client
from .api import InvalidAuth, MojioError
from .coordinator import (
    CONF_REST_ACTIVE_SECONDS,
    CONF_REST_PARKED_SECONDS,
    CONF_SOCKET_IDLE_MINUTES,
    DEFAULT_REST_ACTIVE_SECONDS,
    DEFAULT_REST_PARKED_SECONDS,
    DEFAULT_SOCKET_IDLE_MINUTES,
    DOMAIN,
)
from .socket_trace import CONF_SOCKET_TRACE, download_path

SCHEMA = vol.Schema(
    {
        vol.Required(CONF_USERNAME): TextSelector(),
        vol.Required(CONF_PASSWORD): TextSelector(
            TextSelectorConfig(type=TextSelectorType.PASSWORD)
        ),
    }
)


class ChytreAutoFlow(ConfigFlow, domain=DOMAIN):
    """Ověřit účet podle identifikátoru Mojio i při změně přihlašovacího jména."""

    VERSION = 1
    MINOR_VERSION = 2

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return ChytreAutoOptions()

    async def async_step_user(self, user_input=None) -> ConfigFlowResult:
        return await self._credentials("user", user_input)

    async def async_step_reauth(self, entry_data) -> ConfigFlowResult:
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(self, user_input=None) -> ConfigFlowResult:
        return await self._credentials("reauth_confirm", user_input)

    async def _credentials(self, step, user_input) -> ConfigFlowResult:
        errors = {}
        if user_input is not None:
            data = dict(user_input)
            data[CONF_USERNAME] = data[CONF_USERNAME].strip()
            client = create_client(self.hass, data, auto_cleanup=False)
            try:
                uid = await client.account_id()
                vehicles = await client.vehicles()
            except InvalidAuth:
                errors["base"] = "invalid_auth"
            except MojioError:
                errors["base"] = "cannot_connect"
            else:
                await self.async_set_unique_id(uid)
                if step == "reauth_confirm":
                    self._abort_if_unique_id_mismatch()
                    return self.async_update_reload_and_abort(self._get_reauth_entry(), data=data)
                self._abort_if_unique_id_configured()
                if vehicles:
                    return self.async_create_entry(title="Chytré auto", data=data)
                errors["base"] = "no_vehicles"
            finally:
                client.session.detach()
        return self.async_show_form(step_id=step, data_schema=SCHEMA, errors=errors)


class ChytreAutoOptions(OptionsFlow):
    """Intervaly a záznam zpráv pro celý připojený účet."""

    async def async_step_init(self, user_input=None) -> ConfigFlowResult:
        return self.async_show_menu(step_id="init", menu_options=["connection", "download"])

    async def async_step_download(self, user_input=None) -> ConfigFlowResult:
        if (request := current_request.get()) is not None:
            origin = str(request.url.origin())
        else:
            try:
                origin = get_url(self.hass)
            except NoURLAvailableError:
                return self.async_abort(reason="download_url_unavailable")
        path = download_path(self.hass, self.config_entry.entry_id)
        return self.async_external_step(step_id="download", url=f"{origin}{path}")

    async def async_step_connection(self, user_input=None) -> ConfigFlowResult:
        options = self.config_entry.options
        errors = {}
        if user_input is not None:
            for key, unit in (
                (CONF_SOCKET_IDLE_MINUTES, "minutes"),
                (CONF_REST_PARKED_SECONDS, "seconds"),
                (CONF_REST_ACTIVE_SECONDS, "seconds"),
            ):
                try:
                    timedelta(**{unit: user_input[key]})
                except (OverflowError, ValueError):
                    errors[key] = "invalid_interval"
            if not errors:
                return self.async_create_entry(data={**options, **user_input})

        rest_selector = NumberSelector(
            NumberSelectorConfig(
                min=30, mode=NumberSelectorMode.BOX, unit_of_measurement=UnitOfTime.SECONDS
            )
        )
        return self.async_show_form(
            step_id="connection",
            data_schema=vol.Schema(
                {
                    vol.Required(
                        CONF_SOCKET_IDLE_MINUTES,
                        default=options.get(CONF_SOCKET_IDLE_MINUTES, DEFAULT_SOCKET_IDLE_MINUTES),
                    ): NumberSelector(
                        NumberSelectorConfig(
                            min=5, mode=NumberSelectorMode.BOX, unit_of_measurement=UnitOfTime.MINUTES
                        )
                    ),
                    vol.Required(
                        CONF_REST_PARKED_SECONDS,
                        default=options.get(CONF_REST_PARKED_SECONDS, DEFAULT_REST_PARKED_SECONDS),
                    ): rest_selector,
                    vol.Required(
                        CONF_REST_ACTIVE_SECONDS,
                        default=options.get(CONF_REST_ACTIVE_SECONDS, DEFAULT_REST_ACTIVE_SECONDS),
                    ): rest_selector,
                    vol.Required(
                        CONF_SOCKET_TRACE,
                        default=options.get(CONF_SOCKET_TRACE, False),
                    ): bool,
                }
            ),
            errors=errors,
        )
