"""Sensor platform for BirdNET-Go (architecture.md §9.2, §9.3, §9.7).

Hub sensors describe the whole server, source sensors one audio source. Names
come from ``strings.json`` and icons from ``icons.json``; attributes stay small
and the lists are kept out of the recorder.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.const import PERCENTAGE, EntityCategory, UnitOfInformation
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.typing import StateType

from .api import Detection
from .const import SIGNAL_AUDIO_LEVEL, SIGNAL_DETECTION, SIGNAL_SOURCES
from .coordinator import BirdNetGoCoordinator
from .entity import BirdNetGoEntity, BirdNetGoHubEntity, BirdNetGoSourceEntity
from .runtime import BirdNetGoConfigEntry
from .sources import source_device_identifier

# State comes from the coordinator and the streams; nothing is polled per entity.
PARALLEL_UPDATES = 0

SPECIES_ROWS_MAX = 50

type SensorValue = StateType | datetime
type Attributes = dict[str, Any] | None


@dataclass(frozen=True, kw_only=True)
class BirdNetGoHubSensorDescription(SensorEntityDescription):
    """A server-wide sensor."""

    value_fn: Callable[[BirdNetGoCoordinator], SensorValue]
    attrs_fn: Callable[[BirdNetGoCoordinator], Attributes] | None = None
    # Also re-rendered by every pushed detection, not only by polls.
    pushed: bool = False


@dataclass(frozen=True, kw_only=True)
class BirdNetGoSourceSensorDescription(SensorEntityDescription):
    """A sensor of one audio source; the callables take the source key."""

    value_fn: Callable[[BirdNetGoCoordinator, str], SensorValue]
    attrs_fn: Callable[[BirdNetGoCoordinator, str], Attributes] | None = None
    pushed: bool = False
    # Fed by the audio-level stream: exists and is available only with it.
    audio: bool = False


def _round(value: float | None, digits: int) -> float | None:
    return round(value, digits) if value is not None else None


def _percent(confidence: float | None) -> int:
    return round((confidence or 0) * 100)


def _detection_attrs(
    detection: Detection | None, coordinator: BirdNetGoCoordinator
) -> Attributes:
    """§9.7 attributes of the last detection sensors."""
    if detection is None:
        return None
    source = coordinator.registry.resolve(detection.source)
    return {
        "scientific_name": detection.scientific_name,
        "species_code": detection.species_code,
        "confidence": round(detection.confidence * 100, 1),
        "source": source.name if source else None,
        "source_key": source.key if source else None,
        "detection_id": detection.id,
        "detected_at": detection.detected_at.isoformat(),
        "is_new_species": detection.is_new_species,
        "days_since_first_seen": detection.days_since_first_seen,
        "verified": detection.verified,
    }


def _today_attrs(coordinator: BirdNetGoCoordinator) -> Attributes:
    data = coordinator.data
    return {
        "detections": data.detections_today,
        "species": [
            {
                "species": s.common_name,
                "scientific_name": s.scientific_name,
                "count": s.count,
                "last": s.latest_heard.isoformat() if s.latest_heard else None,
                "conf": _percent(s.max_confidence),
                "new": s.first_seen_today,
            }
            for s in data.species_today[:SPECIES_ROWS_MAX]
        ],
    }


def _week_attrs(coordinator: BirdNetGoCoordinator) -> Attributes:
    rows = sorted(coordinator.data.species_week, key=lambda s: s.count, reverse=True)
    return {
        "species": [
            {
                "species": s.common_name,
                "scientific_name": s.scientific_name,
                "count": s.count,
                "last": s.last_heard.isoformat() if s.last_heard else None,
                "conf": _percent(s.max_confidence),
            }
            for s in rows[:SPECIES_ROWS_MAX]
        ]
    }


def _new_today_attrs(coordinator: BirdNetGoCoordinator) -> Attributes:
    return {"species": [s.common_name for s in coordinator.data.new_species_today]}


def _top_species_attrs(coordinator: BirdNetGoCoordinator) -> Attributes:
    if (top := coordinator.data.top_species_today) is None:
        return None
    return {"scientific_name": top.scientific_name, "count": top.count}


def _last_new_attrs(coordinator: BirdNetGoCoordinator) -> Attributes:
    if (species := coordinator.data.last_new_species) is None:
        return None
    first = species.first_heard
    return {
        "scientific_name": species.scientific_name,
        "first_seen": first.isoformat() if first else None,
    }


HUB_SENSORS: tuple[BirdNetGoHubSensorDescription, ...] = (
    BirdNetGoHubSensorDescription(
        key="species_today",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda c: c.data.species_today_count,
        attrs_fn=_today_attrs,
    ),
    BirdNetGoHubSensorDescription(
        key="species_week",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda c: c.data.species_week_count,
        attrs_fn=_week_attrs,
    ),
    BirdNetGoHubSensorDescription(
        key="species_total",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda c: c.data.species_total,
    ),
    BirdNetGoHubSensorDescription(
        key="detections_today",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda c: c.data.detections_today,
    ),
    BirdNetGoHubSensorDescription(
        key="new_species_today",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda c: len(c.data.new_species_today),
        attrs_fn=_new_today_attrs,
    ),
    BirdNetGoHubSensorDescription(
        key="last_detection",
        value_fn=lambda c: c.latest.common_name if c.latest else None,
        attrs_fn=lambda c: _detection_attrs(c.latest, c),
        pushed=True,
    ),
    BirdNetGoHubSensorDescription(
        key="top_species_today",
        value_fn=lambda c: (
            top.common_name if (top := c.data.top_species_today) else None
        ),
        attrs_fn=_top_species_attrs,
    ),
    BirdNetGoHubSensorDescription(
        key="last_new_species",
        value_fn=lambda c: (
            new.common_name if (new := c.data.last_new_species) else None
        ),
        attrs_fn=_last_new_attrs,
    ),
    BirdNetGoHubSensorDescription(
        key="cpu_usage",
        native_unit_of_measurement=PERCENTAGE,
        state_class=SensorStateClass.MEASUREMENT,
        suggested_display_precision=1,
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda c: _round(c.data.health.cpu_percent, 1),
    ),
    BirdNetGoHubSensorDescription(
        key="memory_usage",
        native_unit_of_measurement=PERCENTAGE,
        state_class=SensorStateClass.MEASUREMENT,
        suggested_display_precision=1,
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda c: _round(c.data.health.memory_used_percent, 1),
    ),
    BirdNetGoHubSensorDescription(
        key="disk_free",
        native_unit_of_measurement=UnitOfInformation.GIGABYTES,
        device_class=SensorDeviceClass.DATA_SIZE,
        state_class=SensorStateClass.MEASUREMENT,
        suggested_display_precision=2,
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda c: _round(c.data.health.disk_free_gb, 2),
    ),
    BirdNetGoHubSensorDescription(
        key="disk_used",
        native_unit_of_measurement=PERCENTAGE,
        state_class=SensorStateClass.MEASUREMENT,
        suggested_display_precision=1,
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda c: _round(c.data.health.disk_used_percent, 1),
    ),
    BirdNetGoHubSensorDescription(
        key="started",
        device_class=SensorDeviceClass.TIMESTAMP,
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda c: c.data.started_at,
    ),
    BirdNetGoHubSensorDescription(
        key="version",
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda c: c.data.health.version,
    ),
    BirdNetGoHubSensorDescription(
        key="database_status",
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda c: c.data.health.database_status,
    ),
)


def _last_species(coordinator: BirdNetGoCoordinator, key: str) -> str | None:
    detection = coordinator.last_by_source.get(key)
    return detection.common_name if detection else None


def _last_confidence(coordinator: BirdNetGoCoordinator, key: str) -> float | None:
    detection = coordinator.last_by_source.get(key)
    return round(detection.confidence * 100, 1) if detection else None


def _last_heard(coordinator: BirdNetGoCoordinator, key: str) -> datetime | None:
    detection = coordinator.last_by_source.get(key)
    return detection.detected_at if detection else None


def _sound_level(coordinator: BirdNetGoCoordinator, key: str) -> int | None:
    level = coordinator.audio_levels.get(key)
    return level.level if level else None


SOURCE_SENSORS: tuple[BirdNetGoSourceSensorDescription, ...] = (
    BirdNetGoSourceSensorDescription(
        key="last_species",
        value_fn=_last_species,
        attrs_fn=lambda c, key: _detection_attrs(c.last_by_source.get(key), c),
        pushed=True,
    ),
    BirdNetGoSourceSensorDescription(
        key="last_confidence",
        native_unit_of_measurement=PERCENTAGE,
        state_class=SensorStateClass.MEASUREMENT,
        suggested_display_precision=1,
        value_fn=_last_confidence,
        pushed=True,
    ),
    BirdNetGoSourceSensorDescription(
        key="last_heard",
        device_class=SensorDeviceClass.TIMESTAMP,
        value_fn=_last_heard,
        pushed=True,
    ),
    BirdNetGoSourceSensorDescription(
        key="detections_today",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda c, key: c.data.source_counts_today.get(key, 0),
    ),
    BirdNetGoSourceSensorDescription(
        key="sound_level",
        native_unit_of_measurement=PERCENTAGE,
        state_class=SensorStateClass.MEASUREMENT,
        suggested_display_precision=0,
        value_fn=_sound_level,
        audio=True,
    ),
)


@callback
def _remove_excluded_devices(hass: HomeAssistant, entry: BirdNetGoConfigEntry) -> None:
    """Drop the devices of sources the options now exclude (§8.5)."""
    excluded = {
        source_device_identifier(entry.entry_id, key)
        for key in entry.runtime_data.sources.excluded
    }
    registry = dr.async_get(hass)
    for device in dr.async_entries_for_config_entry(registry, entry.entry_id):
        if device.identifiers & excluded:
            registry.async_remove_device(device.id)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BirdNetGoConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up BirdNET-Go sensors."""
    coordinator = entry.runtime_data.coordinator
    audio_enabled = coordinator.audio_level_interval > 0
    _remove_excluded_devices(hass, entry)

    known: set[str] = set()

    def _source_entities() -> list[SensorEntity]:
        # Forget removed (stale or deleted) sources, so that one which comes
        # back gets its entities again.
        known.intersection_update(coordinator.registry.keys)
        built: list[SensorEntity] = []
        for source in coordinator.registry.monitored():
            if source.key in known:
                continue
            known.add(source.key)
            built.extend(
                BirdNetGoSourceSensor(coordinator, source.key, description)
                for description in SOURCE_SENSORS
                if audio_enabled or not description.audio
            )
        return built

    async_add_entities(
        [
            *(BirdNetGoHubSensor(coordinator, d) for d in HUB_SENSORS),
            *_source_entities(),
        ]
    )

    @callback
    def _discover() -> None:
        if new := _source_entities():
            async_add_entities(new)

    entry.async_on_unload(
        async_dispatcher_connect(hass, SIGNAL_SOURCES.format(entry.entry_id), _discover)
    )


class _BirdNetGoSensor(BirdNetGoEntity, SensorEntity):
    """Listens to the signals its description says change it."""

    entity_description: BirdNetGoHubSensorDescription | BirdNetGoSourceSensorDescription
    # The species lists are for templates; recording them would bloat the database.
    _unrecorded_attributes = frozenset({"species"})

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if self.entity_description.pushed:
            self.async_on_remove(
                async_dispatcher_connect(
                    self.hass,
                    SIGNAL_DETECTION.format(self.entry_id),
                    self._on_detection,
                )
            )

    @callback
    def _on_detection(
        self, _detection: Detection, source_key: str | None, _is_new: bool
    ) -> None:
        own: str | None = getattr(self, "source_key", None)
        if own is None or source_key == own:
            self.async_write_ha_state()


class BirdNetGoHubSensor(BirdNetGoHubEntity, _BirdNetGoSensor):
    """A server-level sensor."""

    entity_description: BirdNetGoHubSensorDescription

    @property
    def native_value(self) -> SensorValue:
        return self.entity_description.value_fn(self.coordinator)

    @property
    def extra_state_attributes(self) -> Attributes:
        if (attrs_fn := self.entity_description.attrs_fn) is None:
            return None
        return attrs_fn(self.coordinator)


class BirdNetGoSourceSensor(BirdNetGoSourceEntity, _BirdNetGoSensor):
    """A sensor of one audio source; a detection elsewhere never blanks it."""

    entity_description: BirdNetGoSourceSensorDescription
    _written_available = False

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if self.entity_description.audio:
            self.async_on_remove(
                async_dispatcher_connect(
                    self.hass,
                    SIGNAL_AUDIO_LEVEL.format(self.entry_id),
                    self._on_levels,
                )
            )

    @callback
    def _on_levels(self, changed: frozenset[str]) -> None:
        # The stream connecting or dropping changes availability without
        # necessarily naming this source.
        if self.source_key in changed or self.available != self._written_available:
            self.async_write_ha_state()

    @callback
    def async_write_ha_state(self) -> None:
        self._written_available = self.available
        super().async_write_ha_state()

    @property
    def available(self) -> bool:
        if not super().available:
            return False
        if self.entity_description.audio:
            return bool(self.coordinator.audio_stream_connected)
        return True

    @property
    def native_value(self) -> SensorValue:
        return self.entity_description.value_fn(self.coordinator, self.source_key)

    @property
    def extra_state_attributes(self) -> Attributes:
        if (attrs_fn := self.entity_description.attrs_fn) is None:
            return None
        return attrs_fn(self.coordinator, self.source_key)
