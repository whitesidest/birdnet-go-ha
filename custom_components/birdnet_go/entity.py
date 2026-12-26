"""Base entities: one hub device per entry, one device per source (§9.1)."""

from __future__ import annotations

from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity import EntityDescription
from homeassistant.helpers.typing import UNDEFINED
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .api import Detection
from .const import DOMAIN, MANUFACTURER
from .coordinator import BirdNetGoCoordinator
from .sources import Source, source_device_identifier, source_model


class BirdNetGoEntity(CoordinatorEntity[BirdNetGoCoordinator]):
    """Shared base: named from translations, never hardcoded (§9)."""

    _attr_has_entity_name = True

    def __init__(
        self, coordinator: BirdNetGoCoordinator, description: EntityDescription
    ) -> None:
        super().__init__(coordinator)
        self.entity_description = description
        if description.translation_key is None and description.name is UNDEFINED:
            self._attr_translation_key = description.key

    @property
    def entry_id(self) -> str:
        return self.coordinator.config_entry.entry_id


class BirdNetGoHubEntity(BirdNetGoEntity):
    """An entity of the BirdNET-Go server itself."""

    def __init__(
        self, coordinator: BirdNetGoCoordinator, description: EntityDescription
    ) -> None:
        super().__init__(coordinator, description)
        self._attr_unique_id = f"{self.entry_id}_{description.key}"

    @property
    def device_info(self) -> DeviceInfo:
        entry = self.coordinator.config_entry
        data = self.coordinator.data
        return DeviceInfo(
            identifiers={(DOMAIN, self.entry_id)},
            manufacturer=MANUFACTURER,
            model=MANUFACTURER,
            name=entry.title,
            sw_version=data.health.version if data else None,
            configuration_url=self.coordinator.client.base_url,
        )


class BirdNetGoSourceEntity(BirdNetGoEntity):
    """An entity of one audio source."""

    def __init__(
        self,
        coordinator: BirdNetGoCoordinator,
        source_key: str,
        description: EntityDescription,
    ) -> None:
        super().__init__(coordinator, description)
        self.source_key = source_key
        self._attr_unique_id = f"{self.entry_id}_{source_key}_{description.key}"

    @property
    def source(self) -> Source | None:
        return self.coordinator.registry.get(self.source_key)

    @property
    def detection(self) -> Detection | None:
        return self.coordinator.last_by_source.get(self.source_key)

    @property
    def available(self) -> bool:
        return super().available and self.coordinator.registry.is_monitored(
            self.source_key
        )

    @property
    def device_info(self) -> DeviceInfo:
        source = self.source
        return DeviceInfo(
            identifiers={source_device_identifier(self.entry_id, self.source_key)},
            manufacturer=MANUFACTURER,
            model=source_model(source.type if source else "unknown"),
            name=source.name if source else self.source_key,
            via_device=(DOMAIN, self.entry_id),
        )
