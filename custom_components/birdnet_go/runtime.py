"""The per-entry runtime container (architecture.md §7.1)."""

from __future__ import annotations

from dataclasses import dataclass

from homeassistant.config_entries import ConfigEntry

from .api import BirdNetGoClient
from .coordinator import BirdNetGoCoordinator
from .sources import SourceRegistry


@dataclass(slots=True)
class BirdNetGoRuntime:
    """Everything one loaded entry owns; stored as ``entry.runtime_data``."""

    client: BirdNetGoClient
    coordinator: BirdNetGoCoordinator
    sources: SourceRegistry


type BirdNetGoConfigEntry = ConfigEntry[BirdNetGoRuntime]
