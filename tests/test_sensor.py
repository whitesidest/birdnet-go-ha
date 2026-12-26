"""The sensors of architecture.md §9.2, §9.3 and §9.7.

The clock and the time zone are frozen so that the mock's shifted history, and
with it every state and attribute in the snapshots, is the same on every run.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from datetime import timedelta
import json
import time
from typing import Any

from freezegun import api as freezegun_api
from freezegun import freeze_time
from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.syrupy import HomeAssistantSnapshotExtension
from syrupy.assertion import SnapshotAssertion

from custom_components.birdnet_go.const import (
    CONF_AUDIO_LEVEL_INTERVAL,
    CONF_EXCLUDED_SOURCES,
)
from tests.conftest import find_device
from tests.mock_server.server import MockBirdNet

SOURCE_KEYS = ("deck", "front_yard", "guest_gate")


@pytest.fixture(autouse=True)
async def freezer(
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[FrozenDateTimeFactory]:
    """Noon UTC, in UTC, before the mock server loads its history.

    Only the wall clock stops. The test harness routes the event loop's clock
    through ``time.monotonic``, which freezegun fakes, so give the loop the real
    one back or no sleep or timeout would ever end.
    """
    monkeypatch.setenv("TZ", "UTC")
    time.tzset()
    with freeze_time("2026-06-15 12:00:00+00:00") as frozen:
        # Read it off the module here: a name imported above would be faked too.
        loop = asyncio.get_running_loop()
        monkeypatch.setattr(loop, "time", freezegun_api.real_monotonic)
        yield frozen
    monkeypatch.undo()
    time.tzset()


@pytest.fixture(autouse=True)
async def unload_entries(hass: HomeAssistant) -> AsyncIterator[None]:
    """Leave no stream task or timer behind."""
    yield
    for entry in hass.config_entries.async_entries("birdnet_go"):
        await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()


@pytest.fixture
def snapshot(snapshot: SnapshotAssertion) -> SnapshotAssertion:
    """Always read ``tests/snapshots/``.

    Whether syrupy's own ``snapshot`` fixture or the Home Assistant harness's
    wins depends on plugin load order, and they look in different directories.
    """
    return snapshot.use_extension(HomeAssistantSnapshotExtension)


async def _wait_until(predicate: Callable[[], bool]) -> None:
    async with asyncio.timeout(5):
        while not predicate():  # noqa: ASYNC110
            await asyncio.sleep(0.01)


async def _setup(hass: HomeAssistant, entry: MockConfigEntry, **options: Any) -> None:
    entry.add_to_hass(hass)
    if options:
        hass.config_entries.async_update_entry(entry, options=options)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()


async def _send_levels(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    mock: MockBirdNet,
    levels: dict[str, int],
) -> None:
    """One audio-level frame, flushed into the entity window."""
    coordinator = entry.runtime_data.coordinator
    await mock.wait_for_clients("audio")
    await _wait_until(lambda: bool(coordinator.audio_stream_connected))
    coordinator.audio_stream.last_event = None
    mock.emit_levels(levels)
    await _wait_until(lambda: coordinator.audio_stream.last_event is not None)
    coordinator._flush_entity_window()
    await hass.async_block_till_done()


async def _push(
    hass: HomeAssistant, entry: MockConfigEntry, mock: MockBirdNet, **kwargs: Any
) -> None:
    coordinator = entry.runtime_data.coordinator
    detection = mock.emit(**kwargs)
    await _wait_until(
        lambda: coordinator.latest is not None and coordinator.latest.id == detection.id
    )
    await hass.async_block_till_done()


def describe(
    hass: HomeAssistant, entry: MockConfigEntry, platform: str
) -> dict[str, Any]:
    """Registry facts, state and attributes of every entity of ``platform``.

    Plain data, so the snapshot is the same on every Home Assistant release.
    """
    devices = dr.async_get(hass)
    found: dict[str, Any] = {}
    for item in er.async_entries_for_config_entry(er.async_get(hass), entry.entry_id):
        if item.domain != platform:
            continue
        state = hass.states.get(item.entity_id)
        assert state is not None, item.entity_id
        assert item.device_id is not None
        device = devices.async_get(item.device_id)
        assert device is not None
        found[item.entity_id] = {
            "unique_id": item.unique_id,
            "translation_key": item.translation_key,
            "device": device.name,
            "category": item.entity_category,
            "precision": item.options.get("sensor", {}).get(
                "suggested_display_precision"
            ),
            "state": state.state,
            "attributes": dict(state.attributes),
            "unrecorded": sorted(
                (state.state_info or {}).get("unrecorded_attributes", frozenset())
                & state.attributes.keys()
            ),
        }
    text = json.dumps(found, default=str, sort_keys=True)
    return json.loads(text.replace(entry.entry_id, "<entry>"))


async def test_snapshot(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    snapshot: SnapshotAssertion,
) -> None:
    await _send_levels(
        hass,
        init_integration,
        mock_birdnet,
        {"Deck": 12, "Front Yard": 47, "Guest Gate": 100},
    )
    await _push(
        hass,
        init_integration,
        mock_birdnet,
        species="Cedar Waxwing",
        source="Front Yard",
        confidence=0.91,
        new_species=True,
    )
    await init_integration.runtime_data.coordinator.async_refresh()
    await hass.async_block_till_done()

    assert describe(hass, init_integration, "sensor") == snapshot


async def test_detection_updates_only_its_source(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    deck = hass.states.get("sensor.deck_last_species")
    assert deck is not None

    await _push(
        hass,
        init_integration,
        mock_birdnet,
        species="American Crow",
        source="Front Yard",
        confidence=0.734,
    )

    hub = hass.states.get("sensor.birdnet_go_last_detection")
    assert hub is not None
    assert hub.state == "American Crow"
    assert hub.attributes["source_key"] == "front_yard"
    assert hass.states.get("sensor.front_yard_last_species").state == "American Crow"  # type: ignore[union-attr]
    assert hass.states.get("sensor.front_yard_last_confidence").state == "73.4"  # type: ignore[union-attr]
    assert hass.states.get("sensor.deck_last_species") == deck


async def test_detections_today_counts_per_source(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    rows = {row["name"]: row for row in mock_birdnet.state.analytics_sources_week}
    before = rows["Deck"]["count"]
    assert hass.states.get("sensor.deck_detections_today").state == str(before)  # type: ignore[union-attr]

    rows["Deck"]["count"] += 4
    await init_integration.runtime_data.coordinator.async_refresh()
    await hass.async_block_till_done()

    assert hass.states.get("sensor.deck_detections_today").state == str(before + 4)  # type: ignore[union-attr]
    assert hass.states.get("sensor.front_yard_detections_today").state == str(  # type: ignore[union-attr]
        rows["Front Yard"]["count"]
    )


async def test_started_does_not_move_between_polls(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
) -> None:
    started = hass.states.get("sensor.birdnet_go_started").state  # type: ignore[union-attr]
    freezer.tick(timedelta(minutes=5))
    await init_integration.runtime_data.coordinator.async_refresh()
    await hass.async_block_till_done()
    assert hass.states.get("sensor.birdnet_go_started").state == started  # type: ignore[union-attr]
    assert hass.states.get("sensor.birdnet_go_uptime") is None


async def test_sound_level_follows_the_audio_stream(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    await _send_levels(hass, init_integration, mock_birdnet, {"Deck": 33})
    assert hass.states.get("sensor.deck_sound_level").state == "33"  # type: ignore[union-attr]

    coordinator = init_integration.runtime_data.coordinator
    coordinator._on_audio_state(False, None)
    await hass.async_block_till_done()
    assert hass.states.get("sensor.deck_sound_level").state == "unavailable"  # type: ignore[union-attr]

    coordinator._on_audio_state(True, None)
    await hass.async_block_till_done()
    assert hass.states.get("sensor.deck_sound_level").state == "33"  # type: ignore[union-attr]


async def test_no_audio_entities_when_levels_are_off(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    await _setup(hass, mock_config_entry, **{CONF_AUDIO_LEVEL_INTERVAL: 0})

    assert hass.states.get("sensor.deck_last_species") is not None
    assert hass.states.get("sensor.deck_sound_level") is None
    assert hass.states.get("binary_sensor.deck_audio_clipping") is None


@pytest.mark.parametrize("mock_birdnet", ["guest"], indirect=True)
async def test_guest_mode_has_no_source_entities(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    ids = {
        item.unique_id.removeprefix(f"{init_integration.entry_id}_")
        for item in er.async_entries_for_config_entry(
            er.async_get(hass), init_integration.entry_id
        )
        if item.domain == "sensor"
    }
    assert "species_today" in ids
    assert not any(key in ident for key in SOURCE_KEYS for ident in ids)


async def test_removed_source_gets_entities_again(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    sources = init_integration.runtime_data.sources
    sources.async_remove("deck")
    await hass.async_block_till_done()
    assert hass.states.get("sensor.deck_last_species") is None
    assert hass.states.get("binary_sensor.deck_recently_active") is None

    await init_integration.runtime_data.coordinator._async_slow_tier(
        init_integration.runtime_data.coordinator.data.server_date
    )
    await hass.async_block_till_done()

    assert hass.states.get("sensor.deck_last_species") is not None
    assert hass.states.get("binary_sensor.deck_recently_active") is not None


async def test_excluding_a_source_removes_its_device(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    entry_id = init_integration.entry_id
    assert find_device(hass, entry_id, f"{entry_id}_deck") is not None

    hass.config_entries.async_update_entry(
        init_integration, options={CONF_EXCLUDED_SOURCES: ["deck"]}
    )
    await hass.async_block_till_done()

    assert find_device(hass, entry_id, f"{entry_id}_deck") is None
    assert find_device(hass, entry_id, f"{entry_id}_front_yard") is not None
    assert hass.states.get("sensor.deck_last_species") is None
