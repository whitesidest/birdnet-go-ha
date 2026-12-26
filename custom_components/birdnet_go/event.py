"""Event platform: one detection event entity per hub and source (§9.5).

The detection stream carries ``isNewSpecies`` but not the year and season
flags, which only REST rows have. So the first detection of each species on a
server date is looked up in ``detections/recent`` before its event is fired.
"""

from __future__ import annotations

import asyncio
from datetime import date
import logging
from typing import Any

from homeassistant.components.event import EventEntity, EventEntityDescription
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .api import BirdNetGoError, Detection
from .const import (
    EVENT_TYPE_DETECTION,
    EVENT_TYPE_NEW_SPECIES,
    EVENT_TYPE_NEW_THIS_SEASON,
    EVENT_TYPE_NEW_THIS_YEAR,
    EVENT_TYPES,
    SIGNAL_DETECTION,
    SIGNAL_SOURCES,
    TRACKING_LOOKUP_LIMIT,
)
from .coordinator import BirdNetGoCoordinator
from .entity import BirdNetGoEntity, BirdNetGoHubEntity, BirdNetGoSourceEntity
from .runtime import BirdNetGoConfigEntry

_LOGGER = logging.getLogger(__name__)

PARALLEL_UPDATES = 0

DETECTION_EVENT = EventEntityDescription(key="detection")


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BirdNetGoConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up the hub event entity and one per monitored source."""
    coordinator = entry.runtime_data.coordinator
    registry = entry.runtime_data.sources
    hub = BirdNetGoHubEvent(coordinator, DETECTION_EVENT)
    sources: dict[str, BirdNetGoSourceEvent] = {}

    @callback
    def discover() -> None:
        monitored = {source.key for source in registry.monitored()}
        for key in sources.keys() - monitored:
            del sources[key]
        new = [
            BirdNetGoSourceEvent(coordinator, key, DETECTION_EVENT)
            for key in sorted(monitored - sources.keys())
        ]
        sources.update({entity.source_key: entity for entity in new})
        async_add_entities(new)

    classifier = _Classifier(coordinator)
    order = asyncio.Lock()

    @callback
    def fire(detection: Detection, source_key: str | None, event_type: str) -> None:
        source = registry.get(source_key)
        data: dict[str, Any] = {
            "detection_id": detection.id,
            "common_name": detection.common_name,
            "scientific_name": detection.scientific_name,
            "species_code": detection.species_code,
            "confidence": detection.confidence,
            "source": source.name if source else None,
            "source_key": source_key,
            "detected_at": detection.detected_at.isoformat(),
            "is_new_species": detection.is_new_species,
            "days_since_first_seen": detection.days_since_first_seen or None,
        }
        hub.async_fire_detection(event_type, data)
        if source_key is not None and (entity := sources.get(source_key)):
            entity.async_fire_detection(event_type, data)

    async def look_up_and_fire(
        detection: Detection, source_key: str | None, is_new: bool
    ) -> None:
        # The lock is first come, first served: events keep their order.
        async with order:
            fire(detection, source_key, await classifier.async_type(detection, is_new))

    @callback
    def on_detection(
        detection: Detection, source_key: str | None, is_new: bool
    ) -> None:
        if not order.locked() and not classifier.needs_lookup(detection, is_new):
            fire(detection, source_key, classifier.type_of(detection, is_new))
            return
        entry.async_create_task(
            hass,
            look_up_and_fire(detection, source_key, is_new),
            "birdnet_go detection event",
        )

    async_add_entities([hub])
    discover()
    entry.async_on_unload(
        async_dispatcher_connect(hass, SIGNAL_SOURCES.format(entry.entry_id), discover)
    )
    entry.async_on_unload(
        async_dispatcher_connect(
            hass, SIGNAL_DETECTION.format(entry.entry_id), on_detection
        )
    )


class _Classifier:
    """Which event type a pushed detection is; new-year and new-season once a day."""

    def __init__(self, coordinator: BirdNetGoCoordinator) -> None:
        self.coordinator = coordinator
        self._date: date = coordinator.current_server_date()
        # A restart must never re-announce a species already heard today.
        self._seen = {s.scientific_name for s in coordinator.data.species_today}

    def _seen_today(self, detection: Detection) -> bool:
        today = self.coordinator.current_server_date()
        if today != self._date:
            self._date = today
            self._seen.clear()
        return detection.scientific_name in self._seen

    def needs_lookup(self, detection: Detection, is_new: bool) -> bool:
        return not (
            is_new
            or self._seen_today(detection)
            or detection.is_new_this_year is not None
            or detection.is_new_this_season is not None
        )

    async def async_type(self, detection: Detection, is_new: bool) -> str:
        if not self.needs_lookup(detection, is_new):
            return self.type_of(detection, is_new)
        try:
            rows = await self.coordinator.client.recent_detections(
                TRACKING_LOOKUP_LIMIT
            )
        except BirdNetGoError as err:
            # Not marked as seen: the next detection of the species asks again.
            _LOGGER.debug("Looking up species tracking failed: %s", err)
            return EVENT_TYPE_DETECTION
        row = next((r for r in rows if r.id == detection.id), None)
        if row is None:
            return EVENT_TYPE_DETECTION
        return self.type_of(row, is_new)

    def type_of(self, tracked: Detection, is_new: bool) -> str:
        """The type for ``tracked``, which carries the flags, and mark it seen."""
        seen = self._seen_today(tracked)
        self._seen.add(tracked.scientific_name)
        if is_new:
            return EVENT_TYPE_NEW_SPECIES
        if seen:
            return EVENT_TYPE_DETECTION
        # The flags stay true for the server's whole window; only a first day
        # counts. Upstream omits a zero day count.
        if tracked.is_new_this_year and not tracked.days_this_year:
            return EVENT_TYPE_NEW_THIS_YEAR
        if tracked.is_new_this_season and not tracked.days_this_season:
            return EVENT_TYPE_NEW_THIS_SEASON
        return EVENT_TYPE_DETECTION


class BirdNetGoEvent(BirdNetGoEntity, EventEntity):
    """The detection event entity."""

    _attr_event_types = EVENT_TYPES
    _waiting: tuple[str, dict[str, Any]] | None = None

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if self._waiting is not None:
            self._trigger_event(*self._waiting)
            self._waiting = None

    @callback
    def async_fire_detection(self, event_type: str, data: dict[str, Any]) -> None:
        # A source's first detection arrives before its new entity is added.
        if self.hass is None:
            self._waiting = (event_type, data)
            return
        self._trigger_event(event_type, data)
        self.async_write_ha_state()


class BirdNetGoHubEvent(BirdNetGoHubEntity, BirdNetGoEvent):
    """Every detection of the server."""


class BirdNetGoSourceEvent(BirdNetGoSourceEntity, BirdNetGoEvent):
    """The detections of one source."""
