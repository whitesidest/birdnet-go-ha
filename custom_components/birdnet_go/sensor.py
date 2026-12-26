"""Sensor platform for BirdNET-Go.

B2 port of the v0.2.0 sensors onto the new coordinator: same keys and unique
ids. B4 rewrites this module to the full §9.2/§9.3 entity set.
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
from homeassistant.const import (
    PERCENTAGE,
    EntityCategory,
    UnitOfInformation,
    UnitOfTime,
)
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .api import Detection
from .const import SIGNAL_AUDIO_LEVEL, SIGNAL_DETECTION, SIGNAL_SOURCES
from .coordinator import BirdNetGoCoordinator, CoordinatorData
from .entity import BirdNetGoEntity, BirdNetGoHubEntity, BirdNetGoSourceEntity
from .runtime import BirdNetGoConfigEntry

SPECIES_ROWS_MAX = 50


def _round(value: float | None, digits: int) -> float | None:
    return round(value, digits) if value is not None else None


@dataclass(frozen=True, kw_only=True)
class HubSensorDescription(SensorEntityDescription):
    value_fn: Callable[[CoordinatorData], Any]
    attrs_fn: Callable[[CoordinatorData], dict[str, Any]] | None = None


def _today_rows(data: CoordinatorData) -> list[dict[str, Any]]:
    return [
        {
            "species": s.common_name,
            "scientific_name": s.scientific_name,
            "count": s.count,
            "last": s.latest_heard.isoformat() if s.latest_heard else None,
            "conf": round((s.max_confidence or 0) * 100),
            "new": s.first_seen_today,
        }
        for s in data.species_today[:SPECIES_ROWS_MAX]
    ]


def _week_rows(data: CoordinatorData) -> list[dict[str, Any]]:
    rows = sorted(data.species_week, key=lambda s: s.count, reverse=True)
    return [
        {
            "species": s.common_name,
            "scientific_name": s.scientific_name,
            "count": s.count,
            "last": s.last_heard.isoformat() if s.last_heard else None,
            "conf": round((s.max_confidence or 0) * 100),
        }
        for s in rows[:SPECIES_ROWS_MAX]
    ]


HUB_SENSORS: tuple[HubSensorDescription, ...] = (
    HubSensorDescription(
        key="species_today",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda d: d.species_today_count,
        attrs_fn=lambda d: {
            "species": _today_rows(d),
            "detections": d.detections_today,
        },
    ),
    HubSensorDescription(
        key="species_week",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda d: d.species_week_count,
        attrs_fn=lambda d: {"species": _week_rows(d)},
    ),
    HubSensorDescription(
        key="species_total",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda d: d.species_total,
    ),
    HubSensorDescription(
        key="detections_today",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda d: d.detections_today,
    ),
    HubSensorDescription(
        key="new_species_today",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda d: len(d.new_species_today),
        attrs_fn=lambda d: {"species": [s.common_name for s in d.new_species_today]},
    ),
    HubSensorDescription(
        key="cpu_usage",
        native_unit_of_measurement=PERCENTAGE,
        state_class=SensorStateClass.MEASUREMENT,
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda d: _round(d.health.cpu_percent, 1),
    ),
    HubSensorDescription(
        key="memory_usage",
        native_unit_of_measurement=PERCENTAGE,
        state_class=SensorStateClass.MEASUREMENT,
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda d: _round(d.health.memory_used_percent, 1),
    ),
    HubSensorDescription(
        key="disk_free",
        native_unit_of_measurement=UnitOfInformation.GIGABYTES,
        device_class=SensorDeviceClass.DATA_SIZE,
        state_class=SensorStateClass.MEASUREMENT,
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda d: _round(d.health.disk_free_gb, 2),
    ),
    # Legacy, remove with B4: `started` replaces it and B3's migration
    # removes the registry entry (§8.2).
    HubSensorDescription(
        key="uptime",
        name="Uptime",
        native_unit_of_measurement=UnitOfTime.SECONDS,
        device_class=SensorDeviceClass.DURATION,
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda d: (
            round(d.health.uptime_seconds) if d.health.uptime_seconds else None
        ),
    ),
    HubSensorDescription(
        key="version",
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda d: d.health.version,
    ),
    HubSensorDescription(
        key="database_status",
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda d: d.health.database_status,
    ),
)

LAST_DETECTION = SensorEntityDescription(key="last_detection")
LAST_SPECIES = SensorEntityDescription(key="last_species")
LAST_CONFIDENCE = SensorEntityDescription(
    key="last_confidence",
    native_unit_of_measurement=PERCENTAGE,
    state_class=SensorStateClass.MEASUREMENT,
)
LAST_HEARD = SensorEntityDescription(
    key="last_heard", device_class=SensorDeviceClass.TIMESTAMP
)
SOUND_LEVEL = SensorEntityDescription(
    key="sound_level",
    native_unit_of_measurement=PERCENTAGE,
    state_class=SensorStateClass.MEASUREMENT,
    suggested_display_precision=0,
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BirdNetGoConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up BirdNET-Go sensors."""
    coordinator = entry.runtime_data.coordinator
    audio_enabled = coordinator.audio_level_interval > 0

    entities: list[SensorEntity] = [
        BirdNetGoHubSensor(coordinator, description) for description in HUB_SENSORS
    ]
    entities.append(BirdNetGoLastDetectionSensor(coordinator, LAST_DETECTION))

    known: set[str] = set()

    def _source_entities() -> list[SensorEntity]:
        built: list[SensorEntity] = []
        for source in coordinator.registry.monitored():
            if source.key in known:
                continue
            known.add(source.key)
            built.append(
                BirdNetGoLastSpeciesSensor(coordinator, source.key, LAST_SPECIES)
            )
            built.append(
                BirdNetGoLastConfidenceSensor(coordinator, source.key, LAST_CONFIDENCE)
            )
            built.append(BirdNetGoLastHeardSensor(coordinator, source.key, LAST_HEARD))
            if audio_enabled:
                built.append(
                    BirdNetGoSoundLevelSensor(coordinator, source.key, SOUND_LEVEL)
                )
        return built

    entities.extend(_source_entities())
    async_add_entities(entities)

    @callback
    def _discover() -> None:
        if new := _source_entities():
            async_add_entities(new)

    entry.async_on_unload(
        async_dispatcher_connect(hass, SIGNAL_SOURCES.format(entry.entry_id), _discover)
    )


class BirdNetGoHubSensor(BirdNetGoHubEntity, SensorEntity):
    """A server-level sensor."""

    entity_description: HubSensorDescription

    @property
    def native_value(self) -> Any:
        return self.entity_description.value_fn(self.coordinator.data)

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        if (fn := self.entity_description.attrs_fn) is None:
            return None
        return fn(self.coordinator.data)


def _detection_attrs(
    detection: Detection, coordinator: BirdNetGoCoordinator
) -> dict[str, Any]:
    """§9.7 attributes of the detection sensors."""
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


class _PushedMixin(BirdNetGoEntity):
    """Re-render when a detection arrives (for this source, if any)."""

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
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


class BirdNetGoLastDetectionSensor(BirdNetGoHubEntity, _PushedMixin, SensorEntity):
    """Most recent detection across every source."""

    @property
    def native_value(self) -> str | None:
        latest = self.coordinator.latest
        return latest.common_name if latest else None

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        latest = self.coordinator.latest
        return _detection_attrs(latest, self.coordinator) if latest else None


class BirdNetGoLastSpeciesSensor(BirdNetGoSourceEntity, _PushedMixin, SensorEntity):
    """Last species heard on this source; a detection elsewhere never blanks it."""

    @property
    def native_value(self) -> str | None:
        det = self.detection
        return det.common_name if det else None

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        det = self.detection
        return _detection_attrs(det, self.coordinator) if det else None


class BirdNetGoLastConfidenceSensor(BirdNetGoSourceEntity, _PushedMixin, SensorEntity):
    """Confidence of this source's most recent detection."""

    @property
    def native_value(self) -> float | None:
        det = self.detection
        return round(det.confidence * 100, 1) if det else None


class BirdNetGoLastHeardSensor(BirdNetGoSourceEntity, _PushedMixin, SensorEntity):
    """When this source last detected something."""

    @property
    def native_value(self) -> datetime | None:
        det = self.detection
        return det.detected_at if det else None


class BirdNetGoSoundLevelSensor(BirdNetGoSourceEntity, SensorEntity):
    """Peak audio level on this source over the last window."""

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(
            async_dispatcher_connect(
                self.hass,
                SIGNAL_AUDIO_LEVEL.format(self.entry_id),
                self._on_levels,
            )
        )

    @callback
    def _on_levels(self, changed: frozenset[str]) -> None:
        if self.source_key in changed:
            self.async_write_ha_state()

    @property
    def available(self) -> bool:
        return super().available and bool(self.coordinator.audio_stream_connected)

    @property
    def native_value(self) -> int | None:
        level = self.coordinator.audio_levels.get(self.source_key)
        return level.level if level else None
