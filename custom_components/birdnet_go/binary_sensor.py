"""Binary sensor platform for BirdNET-Go (architecture.md §9.2, §9.3, §9.7)."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass,
    BinarySensorEntity,
    BinarySensorEntityDescription,
)
from homeassistant.const import EntityCategory
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.event import async_track_point_in_utc_time
from homeassistant.util import dt as dt_util

from .api import Detection
from .const import (
    SIGNAL_AUDIO_LEVEL,
    SIGNAL_DETECTION,
    SIGNAL_SOURCES,
    SIGNAL_STREAM_STATE,
    SOURCE_ACTIVE_WINDOW,
)
from .coordinator import BirdNetGoCoordinator
from .entity import BirdNetGoHubEntity, BirdNetGoSourceEntity
from .runtime import BirdNetGoConfigEntry

# State comes from the coordinator and the streams; nothing is polled per entity.
PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class BirdNetGoHubBinarySensorDescription(BinarySensorEntityDescription):
    """A server-wide binary sensor. It stays available so it can report off."""

    value_fn: Callable[[BirdNetGoCoordinator], bool]
    attrs_fn: Callable[[BirdNetGoCoordinator], dict[str, Any]] | None = None
    signal: str | None = None  # a dispatcher signal that also changes it


@dataclass(frozen=True, kw_only=True)
class BirdNetGoSourceBinarySensorDescription(BinarySensorEntityDescription):
    """A binary sensor of one audio source; the callables take the source key."""

    value_fn: Callable[[BirdNetGoCoordinator, str], bool]
    attrs_fn: Callable[[BirdNetGoCoordinator, str], dict[str, Any]] | None = None


def _online(coordinator: BirdNetGoCoordinator) -> bool:
    return bool(
        coordinator.last_update_success
        and coordinator.data is not None
        and coordinator.data.health.status == "healthy"
    )


def _recently_active(coordinator: BirdNetGoCoordinator, key: str) -> bool:
    detection = coordinator.last_by_source.get(key)
    if detection is None:
        return False
    return dt_util.utcnow() - detection.detected_at < SOURCE_ACTIVE_WINDOW


def _source_type(coordinator: BirdNetGoCoordinator, key: str) -> dict[str, Any]:
    source = coordinator.registry.get(key)
    return {"source_type": source.type if source else None}


def _clipping(coordinator: BirdNetGoCoordinator, key: str) -> bool:
    level = coordinator.audio_levels.get(key)
    return bool(level and level.clipping)


ONLINE = BirdNetGoHubBinarySensorDescription(
    key="online",
    device_class=BinarySensorDeviceClass.CONNECTIVITY,
    value_fn=_online,
    attrs_fn=lambda c: {"status": c.data.health.status if c.data else None},
)
STREAM_CONNECTED = BirdNetGoHubBinarySensorDescription(
    key="stream_connected",
    device_class=BinarySensorDeviceClass.CONNECTIVITY,
    entity_category=EntityCategory.DIAGNOSTIC,
    value_fn=lambda c: c.stream_connected,
    signal=SIGNAL_STREAM_STATE,
)
RECENTLY_ACTIVE = BirdNetGoSourceBinarySensorDescription(
    key="recently_active",
    device_class=BinarySensorDeviceClass.SOUND,
    value_fn=_recently_active,
    attrs_fn=_source_type,
)
AUDIO_CLIPPING = BirdNetGoSourceBinarySensorDescription(
    key="audio_clipping",
    device_class=BinarySensorDeviceClass.PROBLEM,
    entity_category=EntityCategory.DIAGNOSTIC,
    value_fn=_clipping,
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BirdNetGoConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up BirdNET-Go binary sensors."""
    coordinator = entry.runtime_data.coordinator
    audio_enabled = coordinator.audio_level_interval > 0

    known: set[str] = set()

    def _source_entities() -> list[BinarySensorEntity]:
        # Forget removed (stale or deleted) sources, so that one which comes
        # back gets its entities again.
        known.intersection_update(coordinator.registry.keys)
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

    async_add_entities(
        [
            *(
                BirdNetGoHubBinarySensor(coordinator, d)
                for d in (ONLINE, STREAM_CONNECTED)
            ),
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


class BirdNetGoHubBinarySensor(BirdNetGoHubEntity, BinarySensorEntity):
    """A server-level binary sensor."""

    entity_description: BirdNetGoHubBinarySensorDescription

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if signal := self.entity_description.signal:
            self.async_on_remove(
                async_dispatcher_connect(
                    self.hass,
                    signal.format(self.entry_id),
                    self.async_write_ha_state,
                )
            )

    @property
    def available(self) -> bool:
        return True

    @property
    def is_on(self) -> bool:
        return self.entity_description.value_fn(self.coordinator)

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        if (attrs_fn := self.entity_description.attrs_fn) is None:
            return None
        return attrs_fn(self.coordinator)


class BirdNetGoSourceBinarySensor(BirdNetGoSourceEntity, BinarySensorEntity):
    """A binary sensor of one audio source."""

    entity_description: BirdNetGoSourceBinarySensorDescription

    @property
    def is_on(self) -> bool:
        return self.entity_description.value_fn(self.coordinator, self.source_key)

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        if (attrs_fn := self.entity_description.attrs_fn) is None:
            return None
        return attrs_fn(self.coordinator, self.source_key)


class BirdNetGoRecentlyActiveSensor(BirdNetGoSourceBinarySensor):
    """On for 30 minutes after a detection, switching off on time."""

    _unsub_expiry: CALLBACK_TYPE | None = None

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(
            async_dispatcher_connect(
                self.hass,
                SIGNAL_DETECTION.format(self.entry_id),
                self._on_detection,
            )
        )
        self.async_on_remove(self._cancel_expiry)
        self._schedule_expiry()

    @callback
    def _cancel_expiry(self) -> None:
        if self._unsub_expiry is not None:
            self._unsub_expiry()
            self._unsub_expiry = None

    @callback
    def _schedule_expiry(self) -> None:
        """Write the state again when the active window ends."""
        self._cancel_expiry()
        if (detection := self.detection) is None:
            return
        expires = detection.detected_at + SOURCE_ACTIVE_WINDOW
        if expires > dt_util.utcnow():
            self._unsub_expiry = async_track_point_in_utc_time(
                self.hass, self._on_expiry, expires
            )

    @callback
    def _on_expiry(self, _now: datetime) -> None:
        self._unsub_expiry = None
        self.async_write_ha_state()

    @callback
    def _on_detection(
        self, _detection: Detection, source_key: str | None, _is_new: bool
    ) -> None:
        if source_key == self.source_key:
            self._schedule_expiry()
            self.async_write_ha_state()

    @callback
    def _handle_coordinator_update(self) -> None:
        # A backfill can move the latest detection without a signal.
        self._schedule_expiry()
        super()._handle_coordinator_update()


class BirdNetGoClippingSensor(BirdNetGoSourceBinarySensor):
    """Whether this source's audio clipped during the last window."""

    _written_available = False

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
        return super().available and bool(self.coordinator.audio_stream_connected)
