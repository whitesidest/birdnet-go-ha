"""SourceRegistry: aliases, keys, storage and stale sources (§6)."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.dispatcher import async_dispatcher_connect
import pytest
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_fire_time_changed,
)

from custom_components.birdnet_go.api import (
    AudioLevelSample,
    AudioSource,
    SourceCount,
    SourceInfo,
)
from custom_components.birdnet_go.const import (
    CONF_EXCLUDED_SOURCES,
    DOMAIN,
    SIGNAL_SOURCES,
)
from custom_components.birdnet_go.sources import (
    SourceRegistry,
    slugify_source,
    source_model,
)

DECK = AudioSource("rtsp_e0f5dcab", "Deck", "rtsp")
FRONT = AudioSource("rtsp_24de803e", "Front Yard", "rtsp")
CARD = AudioSource("audio_card_5f1c9a2e", "Garden Mic", "audio_card")
DECK_URL = "rtsp://192.0.2.10:8554/deck"


@pytest.fixture
def entry(hass: HomeAssistant) -> MockConfigEntry:
    entry = MockConfigEntry(domain=DOMAIN, title="BirdNET-Go", version=2)
    entry.add_to_hass(hass)
    return entry


async def _registry(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    listing: list[AudioSource] | None = None,
) -> SourceRegistry:
    registry = SourceRegistry(hass, entry)
    await registry.async_load()
    if listing is not None:
        registry.observe_listing(listing)
    return registry


def _info(**kwargs: Any) -> SourceInfo:
    values = {"registry_id": None, "url": None, "display_name": None, "type": None}
    values.update(kwargs)
    return SourceInfo(**values)


def test_slugify_is_the_v020_function() -> None:
    assert slugify_source("Front Yard") == "front_yard"
    assert slugify_source("  Deck #2 ") == "deck_2"
    assert slugify_source("!!!") == "unknown"
    assert source_model("audio_card") == "Sound card"
    assert source_model("something") == "Audio source"


async def test_every_alias_resolves_to_one_key(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    registry = await _registry(hass, entry, [DECK, FRONT])
    assert registry.keys == ["deck", "front_yard"]

    # A REST detection carries the URL and name; both get bound.
    assert (
        registry.observe_detection(_info(url=DECK_URL, display_name="Deck")).key
        == "deck"
    )
    assert registry.resolve(_info(url=DECK_URL)).key == "deck"
    assert registry.resolve(_info(registry_id="rtsp_e0f5dcab")).key == "deck"
    assert registry.resolve(_info(display_name="front yard")).key == "front_yard"
    assert registry.resolve(_info(registry_id="rtsp_unknown")) is None
    assert registry.resolve(None) is None

    rows = [
        SourceCount("1", "Deck", 10),
        SourceCount("5", "Deck", 5),
        SourceCount("7", "Front Yard", 3),
        SourceCount("2", "Alley", 1),
    ]
    assert registry.sum_counts(rows) == {"deck": 15, "front_yard": 3}
    assert "alley" not in registry


async def test_sources_are_created_only_with_a_name(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    registry = await _registry(hass, entry)
    assert registry.observe_detection(_info(registry_id="rtsp_e0f5dcab")) is None
    assert len(registry) == 0
    registry.observe_levels([AudioLevelSample(CARD.registry_id, CARD.name, 10, False)])
    assert registry.get("garden_mic").present


async def test_rename_keeps_the_key_and_updates_the_device(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    registry = await _registry(hass, entry, [DECK])
    registry.async_sync_devices()
    events: list[None] = []
    async_dispatcher_connect(
        hass, SIGNAL_SOURCES.format(entry.entry_id), lambda: events.append(None)
    )
    registry.observe_listing([AudioSource(DECK.registry_id, "Back Deck", "rtsp")])
    assert registry.keys == ["deck"]
    assert registry.get("deck").name == "Back Deck"
    device = dr.async_get(hass).async_get_device(
        identifiers={(DOMAIN, f"{entry.entry_id}_deck")}
    )
    assert device.name == "Back Deck"
    assert events


async def test_readdressed_source_keeps_its_key(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    registry = await _registry(hass, entry, [DECK])
    registry.observe_listing([AudioSource("rtsp_newhash1", "Deck", "rtsp")])
    assert registry.keys == ["deck"]
    assert registry.get("deck").registry_ids == {"rtsp_e0f5dcab", "rtsp_newhash1"}


async def test_second_source_with_the_same_name(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    registry = await _registry(hass, entry, [DECK])
    registry.observe_listing([DECK, AudioSource("rtsp_other001", "Deck", "rtsp")])
    assert registry.keys == ["deck", "deck_2"]
    assert registry.resolve(_info(registry_id="rtsp_other001")).key == "deck_2"


async def test_guest_mode_is_inert(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    registry = await _registry(hass, entry, [DECK])
    registry.set_guest(True)
    registry.observe_listing([FRONT])
    assert registry.keys == ["deck"]
    assert registry.resolve(_info(registry_id=DECK.registry_id)) is None
    assert registry.observe_detection(_info(display_name="Front Yard")) is None
    assert registry.sum_counts([SourceCount("1", "Deck", 3)]) == {}
    assert registry.monitored() == []


async def test_excluded_sources_resolve_but_get_no_device(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    hass.config_entries.async_update_entry(
        entry, options={CONF_EXCLUDED_SOURCES: ["deck"]}
    )
    registry = await _registry(hass, entry, [DECK, CARD])
    registry.async_sync_devices()
    assert registry.resolve(_info(registry_id=DECK.registry_id)).key == "deck"
    assert [s.key for s in registry.monitored()] == ["garden_mic"]
    devices = dr.async_get(hass)
    assert (
        devices.async_get_device(identifiers={(DOMAIN, f"{entry.entry_id}_deck")})
        is None
    )
    card = devices.async_get_device(
        identifiers={(DOMAIN, f"{entry.entry_id}_garden_mic")}
    )
    assert card.model == "Sound card"


async def test_storage_round_trip_without_urls(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    registry = await _registry(hass, entry, [DECK, FRONT])
    registry.observe_detection(_info(url=DECK_URL, display_name="Deck"))
    freezer.tick(timedelta(seconds=11))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    stored = hass_storage[f"{DOMAIN}.{entry.entry_id}"]["data"]
    assert stored["sources"]["deck"] == {
        "name": "Deck",
        "type": "rtsp",
        "registry_ids": ["rtsp_e0f5dcab"],
        "last_seen": date.today().isoformat(),
    }
    assert DECK_URL not in str(stored)

    again = await _registry(hass, entry)
    assert again.keys == ["deck", "front_yard"]
    assert again.resolve(_info(registry_id="rtsp_24de803e")).key == "front_yard"
    assert again.resolve(_info(url=DECK_URL)) is None  # URLs are memory-only


async def test_seeded_from_v020_devices(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    devices = dr.async_get(hass)
    devices.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={(DOMAIN, entry.entry_id)}
    )
    devices.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(DOMAIN, f"{entry.entry_id}_front_yard")},
        name="Front Yard",
    )
    registry = await _registry(hass, entry)
    assert registry.keys == ["front_yard"]
    assert registry.get("front_yard").registry_ids == set()
    registry.observe_listing([FRONT])
    assert registry.keys == ["front_yard"]
    assert registry.get("front_yard").registry_ids == {FRONT.registry_id}


async def test_stale_sources_are_removed(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    registry = await _registry(hass, entry, [DECK, FRONT])
    registry.async_sync_devices()
    registry.observe_listing([DECK])
    assert not registry.get("front_yard").present
    assert "front_yard" in registry  # seen today: kept

    registry.get("front_yard").last_seen = date.today() - timedelta(days=8)
    registry.observe_listing([DECK])
    assert "front_yard" not in registry
    assert (
        dr.async_get(hass).async_get_device(
            identifiers={(DOMAIN, f"{entry.entry_id}_front_yard")}
        )
        is None
    )
    await registry.async_flush()
