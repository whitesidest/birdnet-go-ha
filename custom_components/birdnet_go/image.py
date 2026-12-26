"""Image platform: species photo and spectrogram of the latest detection (§9.4).

The bytes come through the API client, so they also reach remote browsers and
notifications. Each entity keeps only its last image.
"""

from __future__ import annotations

import asyncio
import logging

from homeassistant.components.image import ImageEntity, ImageEntityDescription
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .api import BirdNetGoError, Detection, MediaKind
from .const import MEDIA_CACHE_ITEM_BYTES, SIGNAL_DETECTION, SIGNAL_SOURCES
from .coordinator import BirdNetGoCoordinator
from .entity import BirdNetGoEntity, BirdNetGoHubEntity, BirdNetGoSourceEntity
from .runtime import BirdNetGoConfigEntry

_LOGGER = logging.getLogger(__name__)

PARALLEL_UPDATES = 0

# No image/svg+xml: the bytes are served from Home Assistant's own origin.
IMAGE_TYPES = frozenset(
    {"image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"}
)

SPECIES_IMAGE = ImageEntityDescription(key="last_detection_image")
SPECTROGRAM = ImageEntityDescription(
    key="last_spectrogram", entity_registry_enabled_default=False
)
DESCRIPTIONS = (SPECIES_IMAGE, SPECTROGRAM)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BirdNetGoConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up the hub images and those of every monitored source."""
    coordinator = entry.runtime_data.coordinator
    registry = entry.runtime_data.sources
    known: set[str] = set()

    @callback
    def discover() -> None:
        monitored = {source.key for source in registry.monitored()}
        new = sorted(monitored - known)
        known.intersection_update(monitored)
        known.update(new)
        async_add_entities(
            BirdNetGoSourceImage(coordinator, key, description)
            for key in new
            for description in DESCRIPTIONS
        )

    async_add_entities(
        BirdNetGoHubImage(coordinator, description) for description in DESCRIPTIONS
    )
    discover()
    entry.async_on_unload(
        async_dispatcher_connect(hass, SIGNAL_SOURCES.format(entry.entry_id), discover)
    )


class BirdNetGoImage(BirdNetGoEntity, ImageEntity):
    """The species photo or spectrogram of one latest detection."""

    def __init__(
        self,
        coordinator: BirdNetGoCoordinator,
        description: ImageEntityDescription,
    ) -> None:
        super().__init__(coordinator, description)
        ImageEntity.__init__(self, coordinator.hass)
        self._spectrogram = description.key == SPECTROGRAM.key
        self._cache: tuple[str | int, bytes] | None = None
        self._fetch_lock = asyncio.Lock()

    @property
    def latest_detection(self) -> Detection | None:
        raise NotImplementedError

    @callback
    def _update_from_detection(self) -> bool:
        """Move ``image_last_updated`` on; True when it changed."""
        detection = self.latest_detection
        if detection is None or (self._spectrogram and not detection.has_clip):
            return False
        if detection.detected_at == self._attr_image_last_updated:
            return False
        self._attr_image_last_updated = detection.detected_at
        return True

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(
            async_dispatcher_connect(
                self.hass,
                SIGNAL_DETECTION.format(self.entry_id),
                self._on_detection,
            )
        )
        self._update_from_detection()

    @callback
    def _on_detection(self, *_: object) -> None:
        if self._update_from_detection():
            self.async_write_ha_state()

    @callback
    def _handle_coordinator_update(self) -> None:
        # Backfill moves the latest detection without sending a signal.
        self._update_from_detection()
        super()._handle_coordinator_update()

    async def async_image(self) -> bytes | None:
        """The image of the latest detection, else the one served before."""
        async with self._fetch_lock:
            detection = self.latest_detection
            if detection is not None and (detection.has_clip or not self._spectrogram):
                await self._async_fetch(detection)
            return self._cache[1] if self._cache else None

    async def _async_fetch(self, detection: Detection) -> None:
        kind = MediaKind.SPECTROGRAM if self._spectrogram else MediaKind.SPECIES_IMAGE
        ident = detection.id if self._spectrogram else detection.scientific_name
        if self._cache and self._cache[0] == ident:
            return
        body = bytearray()
        try:
            async with self.coordinator.client.media(kind, ident) as media:
                if media.content_type not in IMAGE_TYPES:
                    _LOGGER.debug("Refusing %s as an image", media.content_type)
                    return
                async for chunk in media.iter_chunks():
                    body += chunk
                    if len(body) > MEDIA_CACHE_ITEM_BYTES:
                        _LOGGER.debug("Image is too large")
                        return
                content_type = media.content_type
        except BirdNetGoError as err:
            _LOGGER.debug("Fetching an image failed: %s", err)
            return
        self._cache = (ident, bytes(body))
        self._attr_content_type = content_type


class BirdNetGoHubImage(BirdNetGoHubEntity, BirdNetGoImage):
    """Images of the server's latest detection."""

    @property
    def latest_detection(self) -> Detection | None:
        return self.coordinator.latest


class BirdNetGoSourceImage(BirdNetGoSourceEntity, BirdNetGoImage):
    """Images of one source's latest detection."""

    @property
    def latest_detection(self) -> Detection | None:
        return self.detection
