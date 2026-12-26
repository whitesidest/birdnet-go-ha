"""Image platform (architecture.md §9.4).

Stub laid down by B2 so the platform can be forwarded; B5 replaces the body
and keeps the signature (§2.4).
"""

from __future__ import annotations

from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .runtime import BirdNetGoConfigEntry


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BirdNetGoConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up the image entities. Implemented by B5."""
