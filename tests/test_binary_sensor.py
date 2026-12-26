"""The binary sensors of architecture.md §9.2 and §9.3."""

from __future__ import annotations

from datetime import timedelta

from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_fire_time_changed,
)
from syrupy.assertion import SnapshotAssertion

from tests.mock_server.server import MockBirdNet
from tests.test_sensor import (  # noqa: F401  (fixtures)
    _push,
    _send_levels,
    _wait_until,
    describe,
    freezer,
    snapshot,
    unload_entries,
)


def _state(hass: HomeAssistant, entity_id: str) -> str:
    state = hass.states.get(entity_id)
    assert state is not None, entity_id
    return state.state


async def test_snapshot(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    snapshot: SnapshotAssertion,  # noqa: F811
) -> None:
    await _send_levels(
        hass,
        init_integration,
        mock_birdnet,
        {"Deck": 12, "Front Yard": 47, "Guest Gate": 100},
    )

    assert describe(hass, init_integration, "binary_sensor") == snapshot


async def test_recently_active_switches_off_on_time(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    freezer: FrozenDateTimeFactory,  # noqa: F811
) -> None:
    await _push(hass, init_integration, mock_birdnet, source="Deck")
    assert _state(hass, "binary_sensor.deck_recently_active") == "on"

    # Timers are all fired; Home Assistant re-arms any that is not yet due on
    # the (frozen) wall clock.
    # A second detection moves the end of the window.
    freezer.tick(timedelta(minutes=20))
    await _push(hass, init_integration, mock_birdnet, source="Deck")
    freezer.tick(timedelta(minutes=20))
    async_fire_time_changed(hass, fire_all=True)
    await hass.async_block_till_done()
    assert _state(hass, "binary_sensor.deck_recently_active") == "on"

    freezer.tick(timedelta(minutes=10, seconds=1))
    async_fire_time_changed(hass, fire_all=True)
    await hass.async_block_till_done()
    assert _state(hass, "binary_sensor.deck_recently_active") == "off"


async def test_clipping_follows_the_audio_stream(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    await _send_levels(hass, init_integration, mock_birdnet, {"Deck": 100})
    assert _state(hass, "binary_sensor.deck_audio_clipping") == "on"

    await _send_levels(hass, init_integration, mock_birdnet, {"Deck": 10})
    assert _state(hass, "binary_sensor.deck_audio_clipping") == "off"

    init_integration.runtime_data.coordinator._on_audio_state(False, None)
    await hass.async_block_till_done()
    assert _state(hass, "binary_sensor.deck_audio_clipping") == "unavailable"


async def test_hub_sensors_report_off_when_the_server_goes(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    assert _state(hass, "binary_sensor.birdnet_go_online") == "on"
    assert _state(hass, "binary_sensor.birdnet_go_detection_stream") == "on"

    await mock_birdnet.stop()
    coordinator = init_integration.runtime_data.coordinator
    await _wait_until(lambda: not coordinator.stream_connected)
    await coordinator.async_refresh()
    await hass.async_block_till_done()

    assert _state(hass, "binary_sensor.birdnet_go_online") == "off"
    assert _state(hass, "binary_sensor.birdnet_go_detection_stream") == "off"
    assert _state(hass, "sensor.birdnet_go_species_today") == "unavailable"
