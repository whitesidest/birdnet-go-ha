"""The BirdNET-Go integration (architecture.md §2.3)."""

from __future__ import annotations

from collections.abc import Callable, Coroutine
import logging
from typing import Any

import aiohttp
from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed, ConfigEntryNotReady
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.aiohttp_client import async_create_clientsession
from homeassistant.helpers.typing import ConfigType

from . import frontend, http, repairs, services, websocket_api
from .api import (
    BirdNetGoAuthError,
    BirdNetGoAuthUnsupportedError,
    BirdNetGoClient,
    BirdNetGoError,
)
from .const import (
    CONF_PASSWORD,
    CONF_URL,
    CONF_VERIFY_SSL,
    DEFAULT_VERIFY_SSL,
    DOMAIN,
)
from .coordinator import BirdNetGoCoordinator
from .migration import async_migrate_entry  # noqa: F401  (§8.2)
from .runtime import BirdNetGoConfigEntry, BirdNetGoRuntime
from .sources import SourceRegistry

_LOGGER = logging.getLogger(__name__)

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

PLATFORMS: list[Platform] = [
    Platform.BINARY_SENSOR,
    Platform.EVENT,
    Platform.IMAGE,
    Platform.SENSOR,
]


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register everything that is not tied to one entry."""
    websocket_api.async_setup(hass)  # §10
    http.async_setup(hass)  # §11
    services.async_setup(hass)  # §12
    return True


async def async_setup_entry(hass: HomeAssistant, entry: BirdNetGoConfigEntry) -> bool:
    """Set up one BirdNET-Go server."""
    verify_ssl = bool(entry.data.get(CONF_VERIFY_SSL, DEFAULT_VERIFY_SSL))
    # A dedicated session: the shared one's cookie jar is shared with other
    # integrations, and this one holds the server's session cookie.
    session = async_create_clientsession(
        hass, verify_ssl=verify_ssl, cookie_jar=aiohttp.CookieJar(unsafe=True)
    )
    client = BirdNetGoClient(
        session,
        entry.data[CONF_URL],
        password=entry.data.get(CONF_PASSWORD) or None,
        verify_ssl=verify_ssl,
    )

    try:
        await client.async_connect()
    except BirdNetGoAuthUnsupportedError as err:
        repairs.async_create_auth_unsupported_issue(hass, entry)
        raise ConfigEntryAuthFailed(str(err)) from err
    except BirdNetGoAuthError as err:
        raise ConfigEntryAuthFailed(str(err)) from err
    except BirdNetGoError as err:
        raise ConfigEntryNotReady(str(err)) from err

    registry = SourceRegistry(hass, entry)
    await registry.async_load()

    coordinator = BirdNetGoCoordinator(hass, entry, client, registry)
    try:
        await coordinator.async_config_entry_first_refresh()
    except Exception:
        await registry.async_flush()
        await client.async_close()
        raise

    entry.runtime_data = BirdNetGoRuntime(client, coordinator, registry)
    try:
        registry.async_sync_devices()
        await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    except Exception:
        await registry.async_flush()
        await client.async_close()
        raise

    coordinator.async_start_streams()

    # --- F1: card bundle registration (architecture.md §2.3 step 8, §15.4) ---
    await frontend.async_register(hass, entry)

    repairs.async_update_issues(hass, entry)
    entry.async_on_unload(entry.add_update_listener(_reload_on_change(entry)))
    return True


def _reload_on_change(
    entry: ConfigEntry,
) -> Callable[[HomeAssistant, ConfigEntry], Coroutine[Any, Any, None]]:
    """An update listener that reloads for new options or a new title.

    Changes of the connection data are left to the flows that make them
    (reauth, reconfigure): they reload themselves, so reloading here as well
    would set the entry up twice.
    """
    loaded_with = (dict(entry.options), entry.title)

    async def listener(hass: HomeAssistant, entry: ConfigEntry) -> None:
        if (dict(entry.options), entry.title) != loaded_with:
            await hass.config_entries.async_reload(entry.entry_id)

    return listener


async def async_unload_entry(hass: HomeAssistant, entry: BirdNetGoConfigEntry) -> bool:
    """Unload an entry. Background tasks are cancelled by Home Assistant."""
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if not unload_ok:
        return False
    # --- F1: card bundle registration (architecture.md §2.3, §15.4) ---
    frontend.async_unregister(hass, entry)
    runtime = entry.runtime_data
    await runtime.sources.async_flush()
    await runtime.client.async_close()
    return True


async def async_remove_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Delete the source store and the entry's repair issues."""
    await SourceRegistry.async_remove_store(hass, entry.entry_id)
    repairs.async_delete_issues(hass, entry.entry_id)


async def async_remove_config_entry_device(
    hass: HomeAssistant, entry: BirdNetGoConfigEntry, device: dr.DeviceEntry
) -> bool:
    """Allow removing the device of a source that is not present (§6.5)."""
    if entry.state is not ConfigEntryState.LOADED:
        # Without the running registry there is no telling what is present.
        return False
    prefix = f"{entry.entry_id}_"
    registry = entry.runtime_data.sources
    for domain, ident in device.identifiers:
        if domain != DOMAIN or not ident.startswith(prefix):
            continue
        key = ident.removeprefix(prefix)
        source = registry.get(key)
        if source is not None and source.present:
            return False
        registry.async_remove(key, remove_device=False)
        return True
    return False
