"""Repair issues (architecture.md §13).

Stub laid down by B2 so ``__init__.py`` imports cleanly; B7 replaces the
bodies and keeps the signatures (§2.4).
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback

if TYPE_CHECKING:
    from .runtime import BirdNetGoConfigEntry


@callback
def async_update_issues(hass: HomeAssistant, entry: BirdNetGoConfigEntry) -> None:
    """Create or clear the entry's issues from its current state."""


@callback
def async_delete_issues(hass: HomeAssistant, entry_id: str) -> None:
    """Delete every issue of an entry."""


@callback
def async_create_auth_unsupported_issue(
    hass: HomeAssistant, entry: ConfigEntry
) -> None:
    """Setup's error path for ``BirdNetGoAuthUnsupportedError``; no runtime exists.

    Added by B2 beyond the §2.4 list so B7 needs no edit to ``__init__.py``.
    """
