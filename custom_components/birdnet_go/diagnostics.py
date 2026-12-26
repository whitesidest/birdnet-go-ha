"""Diagnostics (architecture.md §14).

Stub laid down by B2; B7 replaces the body and keeps the signature.
"""

from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant

from .runtime import BirdNetGoConfigEntry


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: BirdNetGoConfigEntry
) -> dict[str, Any]:
    """Diagnostics for one entry. Implemented by B7."""
    return {"access": {"mode": entry.runtime_data.client.access.mode}}
