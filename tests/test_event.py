"""Event entities and the bus events (§9.5, §9.6)."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from unittest.mock import patch

from homeassistant.core import HomeAssistant, State
from homeassistant.helpers import entity_registry as er
import pytest
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_capture_events,
)

from custom_components.birdnet_go.api import BirdNetGoConnectionError
from custom_components.birdnet_go.const import (
    CONF_EXCLUDED_SOURCES,
    CONF_MIN_CONFIDENCE,
    DOMAIN,
    EVENT_DETECTION,
    EVENT_NEW_SPECIES,
    EVENT_TYPES,
)
from tests.mock_server.server import MockBirdNet

HUB = "event.birdnet_go_detection"
ATTRIBUTES = {
    "detection_id",
    "common_name",
    "scientific_name",
    "species_code",
    "confidence",
    "source",
    "source_key",
    "detected_at",
    "is_new_species",
    "days_since_first_seen",
}


async def _wait_until(hass: HomeAssistant, predicate: Callable[[], bool]) -> None:
    async with asyncio.timeout(5):
        while not predicate():  # noqa: ASYNC110
            await asyncio.sleep(0.01)
    await hass.async_block_till_done()


async def _emit(
    hass: HomeAssistant, mock: MockBirdNet, entity_id: str = HUB, **kwargs: object
) -> State:
    """Push a detection and return the state of ``entity_id`` once it fired."""
    detection = mock.emit(**kwargs)

    def fired() -> bool:
        state = hass.states.get(entity_id)
        return bool(state) and state.attributes.get("detection_id") == detection.id

    await _wait_until(hass, fired)
    return hass.states.get(entity_id)


def _source_entity(hass: HomeAssistant, entry: MockConfigEntry, key: str) -> str | None:
    return er.async_get(hass).async_get_entity_id(
        "event", DOMAIN, f"{entry.entry_id}_{key}_detection"
    )


def _unheard_today(mock: MockBirdNet) -> list[str]:
    """Known species that today's list does not have yet."""
    today = {row["common_name"] for row in mock.state.daily}
    return [name for name in mock.state.species if name not in today]


async def test_entities(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    state = hass.states.get(HUB)
    assert state.attributes["event_types"] == EVENT_TYPES
    assert state.attributes["friendly_name"] == "BirdNET-Go Detection"
    for source in init_integration.runtime_data.sources.monitored():
        assert _source_entity(hass, init_integration, source.key)


async def test_detection_fires_hub_source_and_bus(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    source = mock_birdnet.state.sources[0]
    key = init_integration.runtime_data.sources.resolve_name(source.name).key
    entity_id = _source_entity(hass, init_integration, key)
    bus = async_capture_events(hass, EVENT_DETECTION)
    new_bus = async_capture_events(hass, EVENT_NEW_SPECIES)
    species = mock_birdnet.state.daily[0]["common_name"]

    state = await _emit(
        hass, mock_birdnet, species=species, source=source.registry_id, confidence=0.91
    )

    assert state.attributes["event_type"] == "detection"
    assert set(state.attributes) >= ATTRIBUTES
    assert state.attributes["common_name"] == species
    assert state.attributes["confidence"] == 0.91
    assert state.attributes["source"] == source.name
    assert state.attributes["source_key"] == key
    assert state.attributes["is_new_species"] is False
    assert state.attributes["days_since_first_seen"] == 163
    per_source = hass.states.get(entity_id)
    assert per_source.attributes["event_type"] == "detection"
    assert per_source.attributes["detection_id"] == state.attributes["detection_id"]
    assert [e.data["common_name"] for e in bus] == [species]
    assert not new_bus


async def test_new_species(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    new_bus = async_capture_events(hass, EVENT_NEW_SPECIES)

    state = await _emit(hass, mock_birdnet, new_species=True)
    assert state.attributes["event_type"] == "new_species"
    assert state.attributes["is_new_species"] is True
    assert state.attributes["days_since_first_seen"] is None
    assert len(new_bus) == 1

    again = await _emit(hass, mock_birdnet, species=state.attributes["common_name"])
    assert again.attributes["event_type"] == "detection"
    assert len(new_bus) == 1


@pytest.mark.parametrize(
    ("flags", "expected"),
    [
        ({"new_this_year": True, "new_this_season": True}, "new_this_year"),
        ({"new_this_season": True}, "new_this_season"),
    ],
)
async def test_new_this_year_and_season(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    flags: dict[str, bool],
    expected: str,
) -> None:
    species = _unheard_today(mock_birdnet)[0]

    state = await _emit(hass, mock_birdnet, species=species, **flags)
    assert state.attributes["event_type"] == expected

    # Announced once a day, although the server's flag stays set.
    again = await _emit(hass, mock_birdnet, species=species, **flags)
    assert again.attributes["event_type"] == "detection"


async def test_lookup_failure_fires_detection_and_keeps_order(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    client = init_integration.runtime_data.client
    release = asyncio.Event()

    async def fail(limit: int) -> None:
        await release.wait()
        raise BirdNetGoConnectionError("down")

    first, second = _unheard_today(mock_birdnet)[0], mock_birdnet.state.daily[0]
    fired: list[str] = []
    hass.bus.async_listen(
        "state_changed",
        lambda event: (
            fired.append(event.data["new_state"].attributes["common_name"])
            if event.data["entity_id"] == HUB
            and "common_name" in event.data["new_state"].attributes
            else None
        ),
    )
    with patch.object(client, "recent_detections", fail):
        mock_birdnet.emit(species=first)
        mock_birdnet.emit(species=second["common_name"])
        bus = init_integration.runtime_data.coordinator.recent
        await _wait_until(hass, lambda: bus[0].common_name == second["common_name"])
        assert not fired
        release.set()
        await _wait_until(hass, lambda: len(fired) == 2)

    assert fired == [first, second["common_name"]]
    assert hass.states.get(HUB).attributes["event_type"] == "detection"


@pytest.mark.parametrize("options", [{CONF_MIN_CONFIDENCE: 0.8}])
async def test_confidence_floor_and_excluded_source(
    hass: HomeAssistant,
    mock_config_entry: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    options: dict[str, float],
) -> None:
    source = mock_birdnet.state.sources[0]
    key = source.name.lower().replace(" ", "_")
    mock_config_entry.add_to_hass(hass)
    hass.config_entries.async_update_entry(
        mock_config_entry, options={**options, CONF_EXCLUDED_SOURCES: [key]}
    )
    assert await hass.config_entries.async_setup(mock_config_entry.entry_id)
    await mock_birdnet.wait_for_clients("detections")
    assert _source_entity(hass, mock_config_entry, key) is None

    mock_birdnet.emit(source=source.registry_id, confidence=0.5)
    state = await _emit(hass, mock_birdnet, source=source.registry_id, confidence=0.9)
    assert state.attributes["confidence"] == 0.9
    assert state.attributes["source_key"] == key


async def test_first_detection_of_a_new_source(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    source = mock_birdnet.state.sources[0]
    source.registry_id, source.name = "rtsp_0000beef", "Far Meadow"

    await _emit(hass, mock_birdnet, source=source.registry_id)

    entity_id = _source_entity(hass, init_integration, "far_meadow")
    assert hass.states.get(entity_id).attributes["source"] == "Far Meadow"
