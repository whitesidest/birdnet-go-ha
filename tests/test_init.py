"""Setup, unload and reload under the Home Assistant harness (§2.3)."""

from __future__ import annotations

import asyncio
from unittest.mock import patch

from homeassistant.config_entries import SOURCE_REAUTH, ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.birdnet_go import async_remove_config_entry_device
from custom_components.birdnet_go.api import AccessMode, BirdNetGoClient
from custom_components.birdnet_go.const import (
    CONF_AUDIO_LEVEL_INTERVAL,
    CONF_EXCLUDED_SOURCES,
    CONF_PASSWORD,
    CONF_URL,
    DOMAIN,
)
from custom_components.birdnet_go.runtime import BirdNetGoRuntime
from custom_components.birdnet_go.sources import SourceRegistry
from tests.conftest import find_device
from tests.mock_server.server import MockBirdNet

SOURCE_KEYS = {"deck", "front_yard", "guest_gate"}


def _source_devices(hass: HomeAssistant, entry: MockConfigEntry) -> dict[str, str]:
    """Source key -> device name."""
    prefix = f"{entry.entry_id}_"
    found = {}
    for device in dr.async_entries_for_config_entry(dr.async_get(hass), entry.entry_id):
        for domain, ident in device.identifiers:
            if domain == DOMAIN and ident.startswith(prefix):
                found[ident.removeprefix(prefix)] = device.name
    return found


async def _wait_until(predicate) -> None:
    async with asyncio.timeout(5):
        while not predicate():  # noqa: ASYNC110
            await asyncio.sleep(0.01)


async def test_setup_unload(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    entry = init_integration
    assert entry.state is ConfigEntryState.LOADED
    runtime = entry.runtime_data
    assert isinstance(runtime, BirdNetGoRuntime)
    assert runtime.client.access.mode is AccessMode.OPEN
    assert DOMAIN not in hass.data or entry.entry_id not in hass.data[DOMAIN]
    assert set(_source_devices(hass, entry)) == SOURCE_KEYS
    await _wait_until(lambda: runtime.coordinator.stream_connected)
    assert hass.states.get("binary_sensor.birdnet_go_detection_stream").state == "on"

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.NOT_LOADED
    # Both stream readers were entry background tasks and are gone.
    tasks = runtime.coordinator._stream_tasks
    assert len(tasks) == 2
    assert all(task.done() for task in tasks)


async def test_reload(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    entry = init_integration
    first = entry.runtime_data.coordinator
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    assert entry.runtime_data.coordinator is not first
    assert all(task.done() for task in first._stream_tasks)
    await _wait_until(lambda: entry.runtime_data.coordinator.stream_connected)
    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()


async def test_options_change_reloads(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    entry = init_integration
    first = entry.runtime_data.coordinator
    hass.config_entries.async_update_entry(
        entry, options={CONF_AUDIO_LEVEL_INTERVAL: 0}
    )
    await hass.async_block_till_done()
    assert entry.runtime_data.coordinator is not first
    assert entry.runtime_data.coordinator.audio_stream_connected is None
    state = hass.states.get("sensor.deck_sound_level")
    assert state is None or state.attributes.get("restored")


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_password_mode(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    runtime = init_integration.runtime_data
    assert runtime.client.access.mode is AccessMode.PASSWORD
    assert set(_source_devices(hass, init_integration)) == SOURCE_KEYS
    assert mock_birdnet.state.sessions
    assert await hass.config_entries.async_unload(init_integration.entry_id)
    await hass.async_block_till_done()
    # Unload signs out.
    assert not mock_birdnet.state.sessions


@pytest.mark.parametrize("mock_birdnet", ["guest"], indirect=True)
async def test_guest_mode_has_no_source_devices(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    runtime = init_integration.runtime_data
    assert runtime.client.access.mode is AccessMode.GUEST
    assert _source_devices(hass, init_integration) == {}
    assert runtime.coordinator.audio_stream_connected is None
    assert mock_birdnet.state.subscriber_count("audio") == 0
    assert hass.states.get("sensor.birdnet_go_species_today") is not None


@pytest.mark.parametrize("mock_birdnet", [{"sound_card": True}], indirect=True)
async def test_sound_card_gets_a_device(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    device = find_device(
        hass, init_integration.entry_id, f"{init_integration.entry_id}_garden_mic"
    )
    assert device is not None
    assert device.name == "Garden Mic"
    assert device.model == "Sound card"
    hub = find_device(hass, init_integration.entry_id, init_integration.entry_id)
    assert device.via_device_id == hub.id
    assert hass.states.get("sensor.garden_mic_last_species") is not None


async def test_excluded_source_has_no_device(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    mock_config_entry.add_to_hass(hass)
    hass.config_entries.async_update_entry(
        mock_config_entry, options={CONF_EXCLUDED_SOURCES: ["guest_gate"]}
    )
    assert await hass.config_entries.async_setup(mock_config_entry.entry_id)
    await hass.async_block_till_done()
    assert set(_source_devices(hass, mock_config_entry)) == {"deck", "front_yard"}
    ids = {
        e.unique_id
        for e in er.async_entries_for_config_entry(
            er.async_get(hass), mock_config_entry.entry_id
        )
    }
    assert f"{mock_config_entry.entry_id}_guest_gate_last_species" not in ids
    assert await hass.config_entries.async_unload(mock_config_entry.entry_id)


def _assert_reauth_started(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    flows = hass.config_entries.flow.async_progress_by_handler(DOMAIN)
    assert len(flows) == 1
    (flow,) = flows
    assert flow["context"]["source"] == SOURCE_REAUTH
    assert flow["context"]["entry_id"] == entry.entry_id
    assert flow["step_id"] == "reauth_confirm"


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_private_without_password_needs_reauth(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry
) -> None:
    mock_config_entry.add_to_hass(hass)
    hass.config_entries.async_update_entry(
        mock_config_entry, data={"url": mock_config_entry.data["url"]}
    )
    assert not await hass.config_entries.async_setup(mock_config_entry.entry_id)
    await hass.async_block_till_done()
    assert mock_config_entry.state is ConfigEntryState.SETUP_ERROR
    assert mock_config_entry.reason
    assert "password" in mock_config_entry.reason
    _assert_reauth_started(hass, mock_config_entry)


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_wrong_password_needs_reauth(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry
) -> None:
    mock_config_entry.add_to_hass(hass)
    hass.config_entries.async_update_entry(
        mock_config_entry, data={**mock_config_entry.data, "password": "wrong"}
    )
    assert not await hass.config_entries.async_setup(mock_config_entry.entry_id)
    await hass.async_block_till_done()
    assert mock_config_entry.state is ConfigEntryState.SETUP_ERROR
    _assert_reauth_started(hass, mock_config_entry)


async def test_server_down_is_not_ready(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    await mock_birdnet.stop()
    mock_config_entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(mock_config_entry.entry_id)
    assert mock_config_entry.state is ConfigEntryState.SETUP_RETRY


async def test_remove_entry_deletes_store(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    hass_storage: dict,
) -> None:
    entry = init_integration
    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert f"{DOMAIN}.{entry.entry_id}" in hass_storage
    assert await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()
    assert f"{DOMAIN}.{entry.entry_id}" not in hass_storage


async def test_remove_device_only_when_absent(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client
) -> None:
    from custom_components.birdnet_go import async_remove_config_entry_device

    entry = init_integration
    deck = find_device(hass, entry.entry_id, f"{entry.entry_id}_deck")
    hub = find_device(hass, entry.entry_id, entry.entry_id)
    assert not await async_remove_config_entry_device(hass, entry, hub)
    assert not await async_remove_config_entry_device(hass, entry, deck)
    entry.runtime_data.sources.get("deck").present = False
    assert await async_remove_config_entry_device(hass, entry, deck)
    assert "deck" not in entry.runtime_data.sources


async def test_remove_device_while_not_loaded_is_refused(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    device = next(
        d
        for d in dr.async_entries_for_config_entry(
            dr.async_get(hass), init_integration.entry_id
        )
    )
    assert await hass.config_entries.async_unload(init_integration.entry_id)
    assert not await async_remove_config_entry_device(hass, init_integration, device)


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
@pytest.mark.parametrize("step", ["reauth", "reconfigure"])
async def test_flows_on_a_loaded_entry_set_up_once(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    step: str,
) -> None:
    entry = init_integration
    mock_birdnet.config.password = "rotated"
    with patch("custom_components.birdnet_go.frontend.async_register") as set_up:
        if step == "reauth":
            result = await entry.start_reauth_flow(hass)
            user_input = {CONF_PASSWORD: "rotated"}
        else:
            result = await entry.start_reconfigure_flow(hass)
            user_input = {CONF_URL: mock_birdnet.url, CONF_PASSWORD: "rotated"}
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], user_input
        )
        await hass.async_block_till_done()
    assert result["type"] is FlowResultType.ABORT
    assert entry.data[CONF_PASSWORD] == "rotated"
    assert entry.state is ConfigEntryState.LOADED
    assert set_up.call_count == 1


async def test_renaming_the_entry_reloads(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    before = init_integration.runtime_data
    hass.config_entries.async_update_entry(init_integration, title="Cabin")
    await hass.async_block_till_done()
    assert init_integration.runtime_data is not before


async def test_failure_after_first_refresh_signs_out(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry
) -> None:
    mock_config_entry.add_to_hass(hass)
    with (
        patch.object(SourceRegistry, "async_sync_devices", side_effect=ValueError),
        patch.object(BirdNetGoClient, "async_close") as close,
    ):
        assert not await hass.config_entries.async_setup(mock_config_entry.entry_id)
    close.assert_awaited()
