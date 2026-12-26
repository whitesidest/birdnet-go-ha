"""WebSocket commands and the subscription (architecture.md §10).

Stub laid down by B2 so ``__init__.py`` imports cleanly; B6 replaces the body
and keeps the signature (§2.4).
"""

from __future__ import annotations

from homeassistant.core import HomeAssistant, callback


@callback
def async_setup(hass: HomeAssistant) -> None:
    """Register the WebSocket commands. Implemented by B6."""
