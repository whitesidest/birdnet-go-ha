"""Media proxy view and cache (architecture.md §11).

Stub laid down by B2 so ``__init__.py`` imports cleanly; B6 replaces the
bodies and keeps the signatures (§2.4).
"""

from __future__ import annotations

from typing import NamedTuple

from homeassistant.core import HomeAssistant, callback

from .api import Detection


class DetectionMediaPaths(NamedTuple):
    spectrogram: str | None
    audio: str | None


@callback
def async_setup(hass: HomeAssistant) -> None:
    """Register the media proxy view. Implemented by B6."""


def media_paths(entry_id: str, detection: Detection) -> DetectionMediaPaths:
    """Proxy paths of a detection's media. Implemented by B6."""
    raise NotImplementedError


def species_image_path(entry_id: str, scientific_name: str) -> str:
    """Proxy path of a species image. Implemented by B6."""
    raise NotImplementedError
