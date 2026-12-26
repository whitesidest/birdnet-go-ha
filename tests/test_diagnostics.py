"""Diagnostics are useful and contain nothing private (§14)."""

from __future__ import annotations

import json
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.syrupy import HomeAssistantSnapshotExtension
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator
from syrupy.assertion import SnapshotAssertion

from custom_components.birdnet_go.const import CONF_EXCLUDED_SOURCES
from custom_components.birdnet_go.diagnostics import (
    async_get_config_entry_diagnostics,
)
from tests.mock_server.server import MockBirdNet

# Values that differ from run to run or with the time of day.
VOLATILE = {
    "uptime_seconds",
    "fast",
    "health",
    "slow",
    "backfill",
    "seconds_since_last_event",
    "last_seen",
    "species_today",
    "species_week",
    "species_total",
    "detections_today",
    "detections_week",
    "recent",
}


def _mask_volatile(*, data: Any, path: tuple[tuple[Any, type], ...]) -> Any:
    """Keep the key in the snapshot, so only the value is free to change."""
    if path and path[-1][0] in VOLATILE and data is not None:
        return "<volatile>"
    return data


TITLE = "Hidden Station"


@pytest.fixture
def snapshot(snapshot: SnapshotAssertion) -> SnapshotAssertion:
    """Read ``tests/snapshots/``, whichever plugin's fixture pytest picked up.

    syrupy and the Home Assistant harness both define ``snapshot``; which one
    wins depends on the order the plugins happen to load in.
    """
    return snapshot.use_extension(HomeAssistantSnapshotExtension)


async def _download(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    entry: MockConfigEntry,
) -> dict[str, Any]:
    """The diagnostics as the download button serves them."""
    assert await async_setup_component(hass, "diagnostics", {})
    await hass.async_block_till_done()
    client = await hass_client()
    response = await client.get(f"/api/diagnostics/config_entry/{entry.entry_id}")
    assert response.status == 200
    return (await response.json())["data"]


def _private_strings(mock: MockBirdNet, entry: MockConfigEntry) -> set[str]:
    """Everything about the server and station that must not leak."""
    state = mock.state
    private = {
        mock.url,
        mock.host,
        f"{mock.host}:{mock.port}",
        mock.password,
        TITLE,
        entry.entry_id,
        "rtsp://",
        "birdnet.example",
        "192.0.2.",
    }
    for source in state.sources:
        private |= {source.registry_id, source.name, source.url}
    for key in entry.runtime_data.sources.keys:
        private.add(key)
    for detection in state.detections:
        private |= {
            detection.common_name,
            detection.scientific_name,
            detection.clip_name,
        }
    return {value for value in private if value}


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_diagnostics(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    mock_config_entry: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    snapshot: SnapshotAssertion,
) -> None:
    entry = mock_config_entry
    entry.add_to_hass(hass)
    hass.config_entries.async_update_entry(
        entry, title=TITLE, options={CONF_EXCLUDED_SOURCES: ["guest_gate"]}
    )
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    await mock_birdnet.wait_for_clients("detections")

    result = await _download(hass, hass_client, entry)

    assert result == snapshot(matcher=_mask_volatile)
    dumped = json.dumps(result).lower()
    private = _private_strings(mock_birdnet, entry)
    assert len(private) > 15  # the mock really does hold names and URLs
    assert [value for value in private if value.lower() in dumped] == []


async def test_diagnostics_when_not_loaded(hass: HomeAssistant) -> None:
    """A failing entry can still be downloaded, redacted."""
    data: dict[str, Any] = {
        "host": "birdnet.example",
        "port": 8080,
        "token": "v1-token",
        "password": "hunter2",
    }
    entry = MockConfigEntry(
        domain="birdnet_go",
        title=TITLE,
        data=data,
        unique_id="birdnet.example:8080",
        version=2,
    )
    entry.add_to_hass(hass)

    result = await async_get_config_entry_diagnostics(hass, entry)

    assert set(result) == {"entry"}
    dumped = json.dumps(result)
    for value in ("birdnet.example", "v1-token", "hunter2", TITLE):
        assert value not in dumped
