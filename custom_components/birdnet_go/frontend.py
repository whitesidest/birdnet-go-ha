"""Serve the Lovelace card bundle and register it with the frontend.

architecture.md §15.4. The bundle is built from ``frontend/`` into
``www/birdnet-go-cards.js`` (not committed; release zips contain it). It is
served at ``/birdnet_go/static`` and added to every frontend page with
``add_extra_js_url`` while at least one entry has ``register_cards`` on. The
URL carries ``?v=<hash>`` so a new build always gets a new URL.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import logging
from pathlib import Path
from typing import TYPE_CHECKING

from homeassistant.components.frontend import add_extra_js_url, remove_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant, callback
from homeassistant.util.hass_dict import HassKey

from .const import (
    CONF_REGISTER_CARDS,
    DEFAULT_REGISTER_CARDS,
    DOMAIN,
    FRONTEND_BUNDLE,
    FRONTEND_URL_BASE,
)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry

_LOGGER = logging.getLogger(__name__)

WWW_DIR = Path(__file__).parent / "www"


@dataclass
class _FrontendData:
    """Per-run state, kept in ``hass.data`` across entry reloads."""

    entries: set[str] = field(default_factory=set)
    static_registered: bool = False
    warned_missing: bool = False
    url: str | None = None


DATA_FRONTEND: HassKey[_FrontendData] = HassKey(f"{DOMAIN}_frontend")


def _bundle_hash(path: Path) -> str | None:
    """First 8 hex digits of the bundle's SHA-256, or None if it is missing."""
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()[:8]
    except FileNotFoundError:
        return None


async def async_register(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Add the card bundle to the frontend for this entry, if enabled."""
    if "frontend" not in hass.config.components:
        return
    if not entry.options.get(CONF_REGISTER_CARDS, DEFAULT_REGISTER_CARDS):
        return

    data = hass.data.setdefault(DATA_FRONTEND, _FrontendData())
    if entry.entry_id in data.entries:
        return
    if data.entries:
        data.entries.add(entry.entry_id)
        return

    bundle = WWW_DIR / FRONTEND_BUNDLE
    digest = await hass.async_add_executor_job(_bundle_hash, bundle)
    if digest is None:
        if not data.warned_missing:
            data.warned_missing = True
            _LOGGER.warning(
                "The BirdNET-Go card bundle was not found at %s; the dashboard "
                "cards are unavailable. Reinstall the integration from a release, "
                "or build it with `npm run build` in frontend/",
                bundle,
            )
        return

    if not data.static_registered:
        await hass.http.async_register_static_paths(
            [StaticPathConfig(FRONTEND_URL_BASE, str(WWW_DIR), cache_headers=True)]
        )
        data.static_registered = True

    data.url = f"{FRONTEND_URL_BASE}/{FRONTEND_BUNDLE}?v={digest}"
    add_extra_js_url(hass, data.url)
    data.entries.add(entry.entry_id)
    _LOGGER.debug("Registered card bundle %s", data.url)


@callback
def async_unregister(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Remove the card bundle once no entry wants it any more."""
    data = hass.data.get(DATA_FRONTEND)
    if data is None or entry.entry_id not in data.entries:
        return
    data.entries.discard(entry.entry_id)
    if data.entries or data.url is None:
        return

    remove_extra_js_url(hass, data.url)
    data.url = None
