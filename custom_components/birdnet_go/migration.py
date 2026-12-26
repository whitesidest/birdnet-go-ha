"""Config entry migration from version 1 (v0.2.0) to 2 (architecture.md §8.2)."""

from __future__ import annotations

import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er

from .config_flow import TITLE, InvalidURL, normalize_url, unique_id_from_url
from .const import (
    CONF_MIN_CONFIDENCE,
    CONF_URL,
    CONF_VERIFY_SSL,
    DEFAULT_PORT,
    DEFAULT_VERIFY_SSL,
    DOMAIN,
)

_LOGGER = logging.getLogger(__name__)

# The v1 entry keys. Only this module still reads them.
_V1_HOST = "host"
_V1_PORT = "port"
_V1_SSL = "ssl"


def _v1_url(data: dict[str, Any]) -> str:
    host = str(data.get(_V1_HOST, "")).strip()
    if ":" in host and not host.startswith("["):  # bare IPv6 literal
        host = f"[{host}]"
    scheme = "https" if data.get(_V1_SSL) else "http"
    url = f"{scheme}://{host}:{data.get(_V1_PORT) or DEFAULT_PORT}"
    try:
        return normalize_url(url)
    except InvalidURL:
        # Keep what v0.2.0 used; setup will fail and the user can reconfigure.
        return url


async def async_migrate_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Migrate an old entry. Returns ``False`` for entries from the future."""
    if entry.version > 2:
        return False
    if entry.version == 2:
        return True

    _LOGGER.debug("Migrating entry %s from version %s", entry.entry_id, entry.version)
    old = dict(entry.data)
    url = _v1_url(old)
    data = {
        CONF_URL: url,
        CONF_VERIFY_SSL: bool(old.get(CONF_VERIFY_SSL, DEFAULT_VERIFY_SSL)),
    }  # the token is dropped: it is never sent again
    options = dict(entry.options)
    if CONF_MIN_CONFIDENCE in old:
        options.setdefault(CONF_MIN_CONFIDENCE, old[CONF_MIN_CONFIDENCE])

    title = entry.title
    if len(hass.config_entries.async_entries(DOMAIN, include_ignore=False)) == 1:
        title = TITLE

    # v0.x stored "host:port" as typed, so a mixed-case host would not be
    # recognised as the same server by the new flow. Use today's form, unless
    # another entry already has it.
    unique_id = entry.unique_id
    try:
        wanted = unique_id_from_url(normalize_url(url))
    except InvalidURL:
        pass
    else:
        other = hass.config_entries.async_entry_for_domain_unique_id(DOMAIN, wanted)
        if other is None:
            unique_id = wanted

    hass.config_entries.async_update_entry(
        entry,
        data=data,
        options=options,
        title=title,
        unique_id=unique_id,
        version=2,
        minor_version=1,
    )

    # "started" replaces the v0.2.0 uptime sensor (architecture.md §9.2).
    registry = er.async_get(hass)
    if entity_id := registry.async_get_entity_id(
        Platform.SENSOR, DOMAIN, f"{entry.entry_id}_uptime"
    ):
        registry.async_remove(entity_id)

    _LOGGER.info("Migrated BirdNET-Go entry %s to version 2", entry.entry_id)
    return True
