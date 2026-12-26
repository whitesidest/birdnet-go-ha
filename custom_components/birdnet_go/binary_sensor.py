"""Binary sensor platform for BirdNET-Go.

B2 port of the v0.2.0 binary sensors onto the new coordinator: same keys and
unique ids. B4 rewrites this module (§9.2, §9.3).
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass,
    BinarySensorEntity,
    BinarySensorEntityDescription,
)
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.util import dt as dt_util

from .api import Detection
from .const import (
    SIGNAL_AUDIO_LEVEL,
    SIGNAL_DETECTION,
    SIGNAL_SOURCES,
    SIGNAL_STREAM_STATE,
    SOURCE_ACTIVE_WINDOW,
)
from .entity import BirdNetGoHubEntity, BirdNetGoSourceEntity
from .runtime import BirdNetGoConfigEntry

ONLINE = BinarySensorEntityDescription(
    key="online", device_class=BinarySensorDeviceClass.CONNECTIVITY
)
STREAM_CONNECTED = BinarySensorEntityDescription(
    key="stream_connected",
    device_class=BinarySensorDeviceClass.CONNECTIVITY,
    entity_category=EntityCategory.DIAGNOSTIC,
)
RECENTLY_ACTIVE = BinarySensorEntityDescription(
    key="recently_active", device_class=BinarySensorDeviceClass.SOUND
)
AUDIO_CLIPPING = BinarySensorEntityDescription(
    key="audio_clipping",
    device_class=BinarySensorDeviceClass.PROBLEM,
    entity_category=EntityCategory.DIAGNOSTIC,
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BirdNetGoConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up BirdNET-Go binary sensors."""
    coordinator = entry.runtime_data.coordinator
    audio_enabled = coordinator.audio_level_interval > 0

    entities: list[BinarySensorEntity] = [
        BirdNetGoOnlineSensor(coordinator, ONLINE),
        BirdNetGoStreamSensor(coordinator, STREAM_CONNECTED),
    ]
    known: set[str] = set()

    def _source_entities() -> list[BinarySensorEntity]:
        built: list[BinarySensorEntity] = []
        for source in coordinator.registry.monitored():
            if source.key in known:
                continue
            known.add(source.key)
            built.append(
                BirdNetGoRecentlyActiveSensor(coordinator, source.key, RECENTLY_ACTIVE)
            )
            if audio_enabled:
                built.append(
                    BirdNetGoClippingSensor(coordinator, source.key, AUDIO_CLIPPING)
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


class BirdNetGoOnlineSensor(BirdNetGoHubEntity, BinarySensorEntity):
    """On when the last refresh succeeded and the server reports healthy."""

    @property
    def available(self) -> bool:
        return True

    @property
    def is_on(self) -> bool:
        data = self.coordinator.data
        return bool(
            self.coordinator.last_update_success
            and data is not None
            and data.health.status == "healthy"
        )

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        data = self.coordinator.data
        return {"status": data.health.status if data else None}


class BirdNetGoStreamSensor(BirdNetGoHubEntity, BinarySensorEntity):
    """Whether the live detection stream is connected."""

    @property
    def available(self) -> bool:
        return True

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(
            async_dispatcher_connect(
                self.hass,
                SIGNAL_STREAM_STATE.format(self.entry_id),
                self.async_write_ha_state,
            )
        )

    @property
    def is_on(self) -> bool:
        return self.coordinator.stream_connected


class BirdNetGoRecentlyActiveSensor(BirdNetGoSourceEntity, BinarySensorEntity):
    """Whether this source produced a detection in the last 30 minutes."""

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
        if source_key == self.source_key:
            self.async_write_ha_state()

    @property
    def is_on(self) -> bool:
        det = self.detection
        if det is None:
            return False
        return dt_util.utcnow() - det.detected_at < SOURCE_ACTIVE_WINDOW

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        source = self.source
        return {"source_type": source.type if source else None}


class BirdNetGoClippingSensor(BirdNetGoSourceEntity, BinarySensorEntity):
    """Whether this source's audio clipped during the last window."""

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
    def is_on(self) -> bool:
        level = self.coordinator.audio_levels.get(self.source_key)
        return bool(level and level.clipping)
