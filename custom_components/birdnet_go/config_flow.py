"""Config flow for the BirdNET-Go integration (architecture.md §8)."""

from __future__ import annotations

from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
import logging
from typing import Any

import aiohttp
from homeassistant.config_entries import (
    ConfigEntry,
    ConfigFlow,
    ConfigFlowResult,
    OptionsFlow,
)
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.aiohttp_client import async_create_clientsession
from homeassistant.helpers.selector import (
    BooleanSelector,
    NumberSelector,
    NumberSelectorConfig,
    NumberSelectorMode,
    SelectOptionDict,
    SelectSelector,
    SelectSelectorConfig,
    SelectSelectorMode,
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
)
import voluptuous as vol
from yarl import URL

from .api import (
    AppConfig,
    BirdNetGoAuthError,
    BirdNetGoAuthUnsupportedError,
    BirdNetGoClient,
    BirdNetGoConnectionError,
    BirdNetGoError,
    BirdNetGoNotFoundError,
    BirdNetGoParseError,
    BirdNetGoRateLimitError,
    BirdNetGoTimeoutError,
)
from .const import (
    CONF_AUDIO_LEVEL_INTERVAL,
    CONF_EXCLUDED_SOURCES,
    CONF_MIN_CONFIDENCE,
    CONF_PASSWORD,
    CONF_REGISTER_CARDS,
    CONF_URL,
    CONF_VERIFY_SSL,
    DEFAULT_AUDIO_LEVEL_INTERVAL,
    DEFAULT_MIN_CONFIDENCE,
    DEFAULT_PORT,
    DEFAULT_REGISTER_CARDS,
    DEFAULT_VERIFY_SSL,
    DOMAIN,
    MAX_AUDIO_LEVEL_INTERVAL,
    MIN_AUDIO_LEVEL_INTERVAL,
)
from .runtime import BirdNetGoRuntime

_LOGGER = logging.getLogger(__name__)

CONF_REMOVE_PASSWORD = "remove_password"  # reconfigure form only, never stored

TITLE = "BirdNET-Go"

_URL_SELECTOR = TextSelector(
    TextSelectorConfig(type=TextSelectorType.TEXT, autocomplete="url")
)
_PASSWORD_SELECTOR = TextSelector(
    TextSelectorConfig(type=TextSelectorType.PASSWORD, autocomplete="current-password")
)


class InvalidURL(ValueError):
    """The entered address cannot be a BirdNET-Go base URL."""


class FlowError(Exception):
    """A validation failure; ``key`` is the form error, or ``oauth_only``."""

    def __init__(self, key: str) -> None:
        super().__init__(key)
        self.key = key


# --- URLs ---------------------------------------------------------------------


def _netloc(host: str, port: int | None) -> str:
    host = host.lower()
    if ":" in host:  # IPv6 literal
        host = f"[{host}]"
    return host if port is None else f"{host}:{port}"


def normalize_url(value: str) -> str:
    """Return the canonical base URL for ``value`` (architecture.md §8.1).

    Raises ``InvalidURL`` for anything that is not a plain http(s) base URL.
    """
    text = value.strip()
    assume_port = "://" not in text
    if assume_port:
        text = f"http://{text}"
    if "?" in text or "#" in text:
        raise InvalidURL("query or fragment")
    if any(char.isspace() for char in text):
        raise InvalidURL("whitespace")
    try:
        url = URL(text)
        port = url.explicit_port
    except ValueError as err:
        raise InvalidURL(str(err)) from err
    if url.scheme not in ("http", "https") or not url.raw_host:
        raise InvalidURL("scheme or host")
    if url.raw_user is not None or url.raw_password is not None:
        raise InvalidURL("user info")
    if assume_port and port is None:
        port = DEFAULT_PORT
    path = url.raw_path.rstrip("/")
    if path.lower().endswith("/ui"):
        path = path[:-3].rstrip("/")
    return f"{url.scheme}://{_netloc(url.raw_host, port)}{path}"


def unique_id_from_url(url: str) -> str:
    """``<host>:<port><path>``, with the scheme's default port filled in."""
    parsed = URL(url)
    return f"{_netloc(parsed.raw_host or '', parsed.port)}{parsed.raw_path.rstrip('/')}"


def _host(url: str) -> str:
    return URL(url).host or url


def may_reuse_password(
    old_url: str, old_verify_ssl: bool, new_url: str, new_verify_ssl: bool
) -> bool:
    """Whether a reconfigure may keep sending the stored password.

    Only to the same scheme, host and port, and only if certificate checks are
    not being turned off: the password must not follow the entry to another
    server, or onto a connection that is easier to intercept.
    """
    old, new = URL(old_url), URL(new_url)
    return (
        old.scheme == new.scheme
        and (old.host or "").lower() == (new.host or "").lower()
        and old.port == new.port
        and (new_verify_ssl or not old_verify_ssl)
    )


# --- talking to the server ----------------------------------------------------


def _error_key(err: BirdNetGoError) -> str:
    """Map a client error to a form error key."""
    if isinstance(err, BirdNetGoAuthUnsupportedError):
        return "oauth_only"
    if isinstance(err, BirdNetGoAuthError):
        return "invalid_auth"
    if isinstance(err, BirdNetGoRateLimitError):
        return "rate_limited"
    if isinstance(err, BirdNetGoTimeoutError):
        return "timeout"
    if isinstance(err, BirdNetGoConnectionError) and isinstance(
        err.__cause__, aiohttp.ClientSSLError
    ):
        return "ssl_error"
    if isinstance(err, BirdNetGoNotFoundError | BirdNetGoParseError):
        return "not_birdnet_go"
    return "cannot_connect"


@asynccontextmanager
async def _client(
    hass: HomeAssistant, url: str, verify_ssl: bool, password: str | None = None
) -> AsyncIterator[BirdNetGoClient]:
    """A client on a throwaway session, translating every failure to ``FlowError``.

    The session is signed out and closed afterwards, so a flow leaves nothing
    behind on either side.
    """
    session = async_create_clientsession(
        hass,
        verify_ssl=verify_ssl,
        auto_cleanup=False,
        cookie_jar=aiohttp.CookieJar(unsafe=True),
    )
    client = BirdNetGoClient(session, url, password=password, verify_ssl=verify_ssl)
    try:
        yield client
    except BirdNetGoError as err:
        raise FlowError(_error_key(err)) from err
    except FlowError:
        raise
    except Exception as err:
        _LOGGER.exception("Unexpected error talking to BirdNET-Go")
        raise FlowError("unknown") from err
    finally:
        await client.async_close()
        session.detach()  # the connector is shared; HA forbids close()


async def async_probe(hass: HomeAssistant, url: str, verify_ssl: bool) -> AppConfig:
    """Anonymous ``app/config``. Raises ``FlowError``."""
    async with _client(hass, url, verify_ssl) as client:
        try:
            config = await client.async_probe()
        except BirdNetGoAuthError as err:
            # app/config is public on every build: whatever answered 401
            # (an authenticating proxy, say) is not BirdNET-Go.
            raise FlowError("not_birdnet_go") from err
    if not config.access_allowed and not config.security_enabled:
        # BirdNET-Go always allows access while its security is off.
        raise FlowError("not_birdnet_go")
    return config


async def async_validate(
    hass: HomeAssistant, url: str, verify_ssl: bool, password: str | None
) -> None:
    """Connect and read ``health`` with these values. Raises ``FlowError``."""
    async with _client(hass, url, verify_ssl, password) as client:
        await client.async_connect()
        await client.health()


def _entry_data(url: str, verify_ssl: bool, password: str | None) -> dict[str, Any]:
    data: dict[str, Any] = {CONF_URL: url, CONF_VERIFY_SSL: verify_ssl}
    if password:
        data[CONF_PASSWORD] = password
    return data


def _connection_schema(
    *, password: bool = False, removable: bool = False
) -> vol.Schema:
    fields: dict[vol.Marker, Any] = {
        vol.Required(CONF_URL): _URL_SELECTOR,
        vol.Optional(CONF_VERIFY_SSL, default=DEFAULT_VERIFY_SSL): BooleanSelector(),
    }
    if password:
        fields[vol.Optional(CONF_PASSWORD)] = _PASSWORD_SELECTOR
    if removable:
        fields[vol.Optional(CONF_REMOVE_PASSWORD, default=False)] = BooleanSelector()
    return vol.Schema(fields)


# --- config flow --------------------------------------------------------------


class BirdNetGoConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle a config flow for BirdNET-Go."""

    VERSION = 2
    MINOR_VERSION = 1

    def __init__(self) -> None:
        """Start with nothing entered."""
        self._url = ""
        self._verify_ssl = DEFAULT_VERIFY_SSL
        self._private_mode = False

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> BirdNetGoOptionsFlow:
        """Return the options flow."""
        return BirdNetGoOptionsFlow()

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Ask for the server's address, probe it and pick the next step."""
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                url = normalize_url(user_input[CONF_URL])
            except InvalidURL:
                errors[CONF_URL] = "invalid_url"
            else:
                await self.async_set_unique_id(unique_id_from_url(url))
                self._abort_if_unique_id_configured()
                self._url = url
                self._verify_ssl = user_input.get(CONF_VERIFY_SSL, DEFAULT_VERIFY_SSL)
                try:
                    config = await async_probe(self.hass, url, self._verify_ssl)
                    if not config.access_allowed and config.basic_auth_enabled:
                        self._private_mode = config.private_mode
                        return await self.async_step_credentials()
                    if not config.access_allowed and config.private_mode:
                        return self.async_abort(reason="oauth_only")
                    # open, or guest on a server without basic auth
                    return await self._async_create_entry(None)
                except FlowError as err:
                    if err.key == "oauth_only":
                        return self.async_abort(reason="oauth_only")
                    errors["base"] = err.key

        return self.async_show_form(
            step_id="user",
            data_schema=self.add_suggested_values_to_schema(
                _connection_schema(), user_input or {}
            ),
            errors=errors,
        )

    async def async_step_credentials(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Ask for the password; optional unless the server is private."""
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                return await self._async_create_entry(
                    user_input.get(CONF_PASSWORD) or None
                )
            except FlowError as err:
                if err.key == "oauth_only":
                    return self.async_abort(reason="oauth_only")
                errors["base"] = err.key

        marker = vol.Required if self._private_mode else vol.Optional
        return self.async_show_form(
            step_id="credentials",
            data_schema=vol.Schema({marker(CONF_PASSWORD): _PASSWORD_SELECTOR}),
            errors=errors,
            description_placeholders={"host": _host(self._url)},
        )

    async def _async_create_entry(self, password: str | None) -> ConfigFlowResult:
        """Validate the collected values, then create the entry."""
        await async_validate(self.hass, self._url, self._verify_ssl, password)
        title = TITLE
        if self._async_current_entries(include_ignore=False):
            title = f"{TITLE} ({_host(self._url)})"
        return self.async_create_entry(
            title=title, data=_entry_data(self._url, self._verify_ssl, password)
        )

    async def async_step_reauth(
        self, entry_data: Mapping[str, Any]
    ) -> ConfigFlowResult:
        """Start reauthentication."""
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Ask for the password again."""
        entry = self._get_reauth_entry()
        errors: dict[str, str] = {}
        if user_input is not None:
            password = user_input[CONF_PASSWORD]
            try:
                await async_validate(
                    self.hass,
                    entry.data[CONF_URL],
                    entry.data.get(CONF_VERIFY_SSL, DEFAULT_VERIFY_SSL),
                    password,
                )
            except FlowError as err:
                if err.key == "oauth_only":
                    return self.async_abort(reason="oauth_only")
                errors["base"] = err.key
            else:
                return self.async_update_reload_and_abort(
                    entry, data_updates={CONF_PASSWORD: password}
                )

        return self.async_show_form(
            step_id="reauth_confirm",
            data_schema=vol.Schema({vol.Required(CONF_PASSWORD): _PASSWORD_SELECTOR}),
            errors=errors,
            description_placeholders={"host": _host(entry.data[CONF_URL])},
        )

    async def async_step_reconfigure(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Change the address, the certificate check or the password."""
        entry = self._get_reconfigure_entry()
        errors: dict[str, str] = {}
        stored: str | None = entry.data.get(CONF_PASSWORD) or None
        if user_input is not None:
            verify_ssl = user_input.get(CONF_VERIFY_SSL, DEFAULT_VERIFY_SSL)
            # The stored password is never sent to the browser, so an empty
            # field keeps it; removing it takes the checkbox.
            password = user_input.get(CONF_PASSWORD) or (
                None if user_input.get(CONF_REMOVE_PASSWORD) else stored
            )
            try:
                url = normalize_url(user_input[CONF_URL])
            except InvalidURL:
                errors[CONF_URL] = "invalid_url"
            else:
                if (
                    password is not None  # the stored one, kept by a blank field
                    and not user_input.get(CONF_PASSWORD)
                    and not may_reuse_password(
                        entry.data[CONF_URL],
                        entry.data.get(CONF_VERIFY_SSL, DEFAULT_VERIFY_SSL),
                        url,
                        verify_ssl,
                    )
                ):
                    errors[CONF_PASSWORD] = "password_required"
            if not errors:
                unique_id = unique_id_from_url(url)
                other = self.hass.config_entries.async_entry_for_domain_unique_id(
                    DOMAIN, unique_id
                )
                if other is not None and other.entry_id != entry.entry_id:
                    return self.async_abort(reason="already_configured")
                try:
                    await async_validate(self.hass, url, verify_ssl, password)
                except FlowError as err:
                    if err.key == "oauth_only":
                        return self.async_abort(reason="oauth_only")
                    errors["base"] = err.key
                else:
                    return self.async_update_reload_and_abort(
                        entry,
                        unique_id=unique_id,
                        data=_entry_data(url, verify_ssl, password),
                    )

        return self.async_show_form(
            step_id="reconfigure",
            data_schema=self.add_suggested_values_to_schema(
                _connection_schema(password=True, removable=stored is not None),
                {
                    key: value
                    for key, value in (
                        user_input if user_input is not None else entry.data
                    ).items()
                    if key != CONF_PASSWORD
                },
            ),
            errors=errors,
            description_placeholders={"host": _host(entry.data[CONF_URL])},
        )


# --- options flow -------------------------------------------------------------


def _known_sources(entry: ConfigEntry) -> dict[str, str]:
    """Source key -> display name; empty in guest mode or while not loaded.

    Reads the ``SourceRegistry`` of the running entry (architecture.md §6, §7.1).
    """
    runtime: BirdNetGoRuntime | None = getattr(entry, "runtime_data", None)
    if runtime is None or runtime.sources.guest:
        return {}
    return {source.key: source.name for source in runtime.sources}


class BirdNetGoOptionsFlow(OptionsFlow):
    """Options (architecture.md §8.5)."""

    async def async_step_init(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """The one options step."""
        options = self.config_entry.options
        excluded: list[str] = list(options.get(CONF_EXCLUDED_SOURCES, []))
        known = _known_sources(self.config_entry)

        if user_input is not None:
            if known:
                monitored = set(user_input.get(CONF_EXCLUDED_SOURCES, []))
                # Keys the registry does not know right now stay excluded.
                excluded = [key for key in excluded if key not in known]
                excluded += [key for key in known if key not in monitored]
            return self.async_create_entry(
                data={
                    CONF_EXCLUDED_SOURCES: excluded,
                    CONF_MIN_CONFIDENCE: round(
                        float(user_input[CONF_MIN_CONFIDENCE]) / 100, 2
                    ),
                    CONF_AUDIO_LEVEL_INTERVAL: int(
                        user_input[CONF_AUDIO_LEVEL_INTERVAL]
                    ),
                    CONF_REGISTER_CARDS: bool(user_input[CONF_REGISTER_CARDS]),
                }
            )

        fields: dict[vol.Marker, Any] = {}
        if known:
            # The form lists the sources to monitor; the option stores the rest.
            fields[
                vol.Optional(
                    CONF_EXCLUDED_SOURCES,
                    default=[key for key in known if key not in excluded],
                )
            ] = SelectSelector(
                SelectSelectorConfig(
                    options=[
                        SelectOptionDict(value=key, label=name)
                        for key, name in sorted(
                            known.items(), key=lambda item: item[1].casefold()
                        )
                    ],
                    multiple=True,
                    mode=SelectSelectorMode.LIST,
                )
            )
        min_confidence = float(options.get(CONF_MIN_CONFIDENCE, DEFAULT_MIN_CONFIDENCE))
        fields[
            vol.Required(CONF_MIN_CONFIDENCE, default=round(min_confidence * 100))
        ] = NumberSelector(
            NumberSelectorConfig(
                min=0,
                max=100,
                step=1,
                unit_of_measurement="%",
                mode=NumberSelectorMode.SLIDER,
            )
        )
        interval = int(
            options.get(CONF_AUDIO_LEVEL_INTERVAL, DEFAULT_AUDIO_LEVEL_INTERVAL)
        )
        fields[vol.Required(CONF_AUDIO_LEVEL_INTERVAL, default=interval)] = (
            NumberSelector(
                NumberSelectorConfig(
                    min=MIN_AUDIO_LEVEL_INTERVAL,
                    max=MAX_AUDIO_LEVEL_INTERVAL,
                    step=1,
                    unit_of_measurement="s",
                    mode=NumberSelectorMode.BOX,
                )
            )
        )
        register = bool(options.get(CONF_REGISTER_CARDS, DEFAULT_REGISTER_CARDS))
        fields[vol.Required(CONF_REGISTER_CARDS, default=register)] = BooleanSelector()
        return self.async_show_form(step_id="init", data_schema=vol.Schema(fields))
